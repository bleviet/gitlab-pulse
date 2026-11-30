/**
 * Cross-target parity: the Python and the TypeScript server sync from the same
 * mock GitLab and must serve equal data. Payloads are compared after the
 * golden normalization (keys sorted, timestamps as UTC ISO 8601, NaN as null,
 * float tolerance); `generated_at`, `version` and sync wall-clock timestamps
 * are excluded.
 *
 * The tests share two servers and run in order: read-only comparisons first,
 * then rule edits, then the second-sync scenario.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SECRETS, USER_TOKEN } from "../src/dataset.js";
import { ApiClient } from "../src/http.js";
import type { Reply } from "../src/http.js";
import { MockGitLab } from "../src/mockGitLab.js";
import { firstDifference, normalize, normalizeDashboard } from "../src/normalize.js";
import { ServerHandle, startPython, startTs, unavailableReason } from "../src/servers.js";

type Json = Record<string, unknown>;

const missing = unavailableReason("python") ?? unavailableReason("ts");
const TOKEN = "X-GitLab-Token";

interface Pair {
  mock: MockGitLab;
  python: ServerHandle;
  ts: ServerHandle;
}

function expectEqual(python: unknown, ts: unknown, what: string): void {
  const diff = firstDifference(normalize(python), normalize(ts));
  expect(diff, `${what}: python vs ts differ at ${diff ?? ""}`).toBeNull();
}

/** Both servers must answer alike: same status and the same normalized JSON body. */
async function both(pair: Pair, request: (client: ApiClient) => Promise<Reply>): Promise<[Reply, Reply]> {
  return [await request(pair.python.client), await request(pair.ts.client)];
}

function expectSameReply(python: Reply, ts: Reply, what: string): void {
  expect(ts.status, `${what}: status (python ${python.status}: ${python.text.slice(0, 200)})`).toBe(python.status);
  expectEqual(python.json, ts.json, what);
}

const dashboardOf = async (handle: ServerHandle, options: { ignoreIssueCount?: boolean } = {}): Promise<unknown> =>
  normalizeDashboard((await handle.client.get("/api/dashboard")).json, options);

const issue = (payload: unknown, projectId: number, iid: number): Json => {
  const found = ((payload as Json).issues as Json[]).find((i) => i.project_id === projectId && i.iid === iid);
  if (!found) throw new Error(`issue ${projectId}#${iid} missing`);
  return found;
};

async function syncBoth(pair: Pair): Promise<void> {
  await pair.python.syncFromGitLab();
  await pair.ts.syncFromGitLab();
}

describe("python and ts servers agree", () => {
  if (missing !== null) {
    it.skip(`SKIPPED: ${missing}`, () => undefined);
    return;
  }

  let pair: Pair | undefined;
  const get = (): Pair => {
    if (!pair) throw new Error("servers did not start");
    return pair;
  };

  beforeAll(async () => {
    const mock = await MockGitLab.start();
    let python: ServerHandle | undefined;
    try {
      python = await startPython({ gitlabUrl: mock.url });
      const ts = await startTs({ gitlabUrl: mock.url });
      pair = { mock, python, ts };
      await syncBoth(pair);
    } catch (error) {
      await python?.stop();
      await mock.stop();
      throw error;
    }
  });

  afterAll(async () => {
    await pair?.python.stop();
    await pair?.ts.stop();
    await pair?.mock.stop();
  });

  describe("after the first sync", () => {
    it("GET /api/dashboard payloads are equal", async () => {
      const [python, ts] = await Promise.all([dashboardOf(get().python), dashboardOf(get().ts)]);
      expectEqual(python, ts, "dashboard");
    });

    it("label colours resolve the same when projects define one label twice", async () => {
      const [python, ts] = await both(get(), (c) => c.get("/api/dashboard"));
      const styles = (reply: Reply): unknown => (reply.json as Json).label_styles;
      expectEqual(styles(python), styles(ts), "label_styles (project 99 and 101 both define type::bug)");
    });

    it("GET /api/rules and rule text are equal, revisions included", async () => {
      const [python, ts] = await both(get(), (c) => c.get("/api/rules"));
      expectSameReply(python, ts, "/api/rules");
      const [pyText, tsText] = await both(get(), (c) => c.get("/api/rules/default/text"));
      expect((tsText.json as Json).text).toBe((pyText.json as Json).text);
    });

    it("GET /api/sync/status and /api/health agree on the shared fields", async () => {
      const [pyStatus, tsStatus] = await both(get(), (c) => c.get("/api/sync/status"));
      const shared = Object.keys(pyStatus.json as Json);
      const pick = (reply: Reply): Json =>
        Object.fromEntries(shared.map((key) => [key, (reply.json as Json)[key]]));
      expect(pick(tsStatus)).toEqual(pick(pyStatus));
    });

    it.each([
      [99, 1],
      [99, 2],
      [99, 3],
      [99, 9],
      [99, 12],
      [101, 5],
      [103, 1],
    ])("issue detail %i#%i with a user token is equal", async (projectId, iid) => {
      const [python, ts] = await both(get(), (c) =>
        c.get(`/api/gitlab/projects/${projectId}/issues/${iid}`, { headers: { [TOKEN]: USER_TOKEN } }),
      );
      expect(python.status).toBe(200);
      expectSameReply(python, ts, `detail ${projectId}#${iid}`);
    });

    it.each([
      [99, 2],
      [99, 9],
      [101, 5],
      [103, 1],
      [99, 999],
    ])("issue detail %i#%i with the server token (or its refusal) is equal", async (projectId, iid) => {
      const [python, ts] = await both(get(), (c) => c.get(`/api/gitlab/projects/${projectId}/issues/${iid}`));
      expectSameReply(python, ts, `server-token detail ${projectId}#${iid}`);
    });

    it("project labels are equal", async () => {
      for (const id of [99, 101]) {
        const [python, ts] = await both(get(), (c) => c.get(`/api/gitlab/projects/${id}/labels`));
        expect(python.status).toBe(200);
        expectSameReply(python, ts, `labels of ${id}`);
      }
    });

    it("upload proxy responses are equal, bytes and headers included", async () => {
      const files: [string, string][] = [
        [SECRETS.png, "screen.png"],
        [SECRETS.png, "my%20pic.png"],
        [SECRETS.svg, "diagram.svg"],
        [SECRETS.jpeg, "photo.jpg"],
        [SECRETS.spoof, "actually-png.svg"],
        [SECRETS.spoof, "script.svg"],
        [SECRETS.spoof, "notes.png"],
        [SECRETS.png, "missing.png"],
      ];
      for (const [secret, file] of files) {
        const [python, ts] = await both(get(), (c) => c.get(`/api/gitlab/projects/99/uploads/${secret}/${file}`));
        expect(ts.status, file).toBe(python.status);
        for (const header of ["content-type", "content-disposition", "content-security-policy", "x-content-type-options", "cache-control"]) {
          expect(ts.headers.get(header), `${file}: ${header}`).toBe(python.headers.get(header));
        }
        expect(ts.bytes.equals(python.bytes), `${file}: body`).toBe(true);
      }
    });

    it("error envelopes are equal for a table of failing requests", async () => {
      const user = { [TOKEN]: USER_TOKEN };
      const cases: [string, string, unknown?, Record<string, string>?][] = [
        ["GET", "/api/rules/nope/text"],
        ["GET", "/api/rules/Bad.Name/text"],
        ["GET", "/api/nothing"],
        ["GET", "/api/gitlab/user"],
        ["GET", "/api/gitlab/user", undefined, { [TOKEN]: "bad" }],
        ["GET", "/api/gitlab/projects/103/labels"],
        ["GET", "/api/gitlab/projects/104/labels", undefined, user],
        ["GET", "/api/gitlab/projects/105/labels", undefined, user],
        ["GET", "/api/gitlab/projects/998/labels", undefined, user],
        ["POST", "/api/gitlab/projects/99/issues/2/notes", { body: "x" }],
        ["POST", "/api/gitlab/projects/99/sync"],
        ["POST", "/api/gitlab/projects/103/sync", undefined, user],
        ["POST", "/api/admin/login", { password: "wrong" }],
        ["POST", "/api/admin/clear-cache"],
        ["GET", "/api/admin/rules/default/versions"],
      ];
      for (const [method, path, body, headers] of cases) {
        const [python, ts] = await both(get(), (c) =>
          c.request(method, path, { json: body, headers, cookies: false }),
        );
        expectSameReply(python, ts, `${method} ${path}`);
      }
    });

    it("validation errors carry the same locations and messages", async () => {
      const user = { [TOKEN]: USER_TOKEN };
      const cases: [string, string, unknown][] = [
        ["POST", "/api/gitlab/projects/99/issues/2/notes", { body: " " }],
        ["PUT", "/api/gitlab/projects/99/issues/2/labels", { add: [], remove: [] }],
        ["GET", "/api/gitlab/projects/abc/issues/1", undefined],
        ["GET", `/api/gitlab/projects/99/uploads/zz/a.png`, undefined],
        ["POST", "/api/admin/login", {}],
      ];
      for (const [method, path, body] of cases) {
        const [python, ts] = await both(get(), (c) => c.request(method, path, { json: body, headers: user, cookies: false }));
        expect(python.status).toBe(422);
        expect(ts.status, path).toBe(422);
        const summary = (reply: Reply): unknown =>
          ((reply.json as Json).detail as Json[]).map((d) => [d.loc, d.msg]);
        expect(summary(ts), path).toEqual(summary(python));
      }
    });
  });

  describe("rule edits", () => {
    const body = async (handle: ServerHandle): Promise<Json> => {
      const listing = (await handle.client.get("/api/rules")).json as Json;
      return (listing.rule_sets as { rule: Json }[])[0]?.rule ?? {};
    };

    it("previews of the same drafts produce equal ImpactSummary", async () => {
      const base = await body(get().python);
      const drafts: Json[] = [
        { ...structuredClone(base), team: "Ops Team", project_ids: [101] },
        {
          ...structuredClone(base),
          team: "Frontend",
          project_ids: [99],
          contexts: { rules: [{ name: "UI", labels: ["exact:frontend"], title: ["contains:css"] }], require_assignment: true },
        },
        {
          ...structuredClone(base),
          validation: { required_labels: { Bug: ["impact::*"] }, required_fields: {}, stale_threshold_days: 7, max_cycle_time_days: 20 },
        },
        {
          ...structuredClone(base),
          classification: [
            { name: "type", values: [{ name: "Quality", labels: ["type::bug", "regex:^impact::(high|critical)$"], title: ["regex:(?i)crash"] }] },
          ],
        },
      ];
      for (const [index, rule] of drafts.entries()) {
        const [pyReply, tsReply] = await both(get(), (c) => c.post("/api/admin/rules/default/preview", { rule }));
        expect(pyReply.status, `python preview draft ${index}`).toBe(200);
        expectSameReply(pyReply, tsReply, `preview draft ${index}`);
      }
    });

    it("creating the same rule set gives equal rule bodies and dashboards", async () => {
      const base = await body(get().python);
      const rule = { ...structuredClone(base), team: "Ops Team", project_ids: [101] };
      const [py, ts] = await both(get(), (c) => c.post("/api/admin/rules", { rule }));
      expect(py.status).toBe(200);
      expect(ts.status, ts.text.slice(0, 300)).toBe(200);
      expect((ts.json as Json).rule_set).toMatchObject({ name: ((py.json as Json).rule_set as Json).name });
      const bodyOf = (reply: Reply): unknown => ((reply.json as Json).rule_set as Json).rule;
      expectEqual(bodyOf(py), bodyOf(ts), "created rule body");
      const [pyList, tsList] = await both(get(), (c) => c.get("/api/rules"));
      const withoutRevision = (reply: Reply): unknown =>
        ((reply.json as Json).rule_sets as Json[]).map(({ revision: _revision, ...rest }) => rest);
      expectEqual(withoutRevision(pyList), withoutRevision(tsList), "rule listing");
      expectEqual(await dashboardOf(get().python), await dashboardOf(get().ts), "dashboard after rule create");
    });

    it("the saved YAML text and revision are byte-identical (rule files are portable)", async () => {
      const [pyText, tsText] = await both(get(), (c) => c.get("/api/rules/ops-team/text"));
      expect((tsText.json as Json).text).toBe((pyText.json as Json).text);
      const [pyList, tsList] = await both(get(), (c) => c.get("/api/rules"));
      const revisions = (reply: Reply): unknown =>
        ((reply.json as Json).rule_sets as Json[]).map((s) => [s.name, s.revision]);
      expect(revisions(tsList)).toEqual(revisions(pyList));
    });

    it("updating, versioning and previewing again stay equal", async () => {
      const revisionOf = async (handle: ServerHandle): Promise<string> => {
        const sets = ((await handle.client.get("/api/rules")).json as Json).rule_sets as { name: string; revision: string }[];
        return sets.find((s) => s.name === "ops-team")?.revision ?? "";
      };
      const base = await body(get().python);
      const rule = {
        ...structuredClone(base),
        team: "Ops Team",
        project_ids: [101],
        validation: { ...(base.validation as Json), stale_threshold_days: 3 },
      };
      const py = await get().python.client.put("/api/admin/rules/ops-team", { revision: await revisionOf(get().python), rule });
      const ts = await get().ts.client.put("/api/admin/rules/ops-team", { revision: await revisionOf(get().ts), rule });
      expect(py.status).toBe(200);
      expect(ts.status, ts.text.slice(0, 300)).toBe(200);
      expectEqual(await dashboardOf(get().python), await dashboardOf(get().ts), "dashboard after rule update");
      const [pyVersions, tsVersions] = await both(get(), (c) => c.get("/api/admin/rules/ops-team/versions"));
      const kinds = (reply: Reply): unknown => ((reply.json as Json).versions as Json[]).map((v) => v.kind);
      expect(kinds(tsVersions)).toEqual(kinds(pyVersions));
      const [pyPreview, tsPreview] = await both(get(), (c) => c.post("/api/admin/rules/ops-team/preview", { rule }));
      expectSameReply(pyPreview, tsPreview, "preview after update");
    });

    it("deleting the rule set restores the same dashboard on both", async () => {
      const del = async (handle: ServerHandle): Promise<Reply> => {
        const sets = ((await handle.client.get("/api/rules")).json as Json).rule_sets as { name: string; revision: string }[];
        const revision = sets.find((s) => s.name === "ops-team")?.revision ?? "";
        return handle.client.delete(`/api/admin/rules/ops-team?revision=${revision}`);
      };
      expect((await del(get().python)).status).toBe(200);
      expect((await del(get().ts)).status).toBe(200);
      expectEqual(await dashboardOf(get().python), await dashboardOf(get().ts), "dashboard after delete");
    });
  });

  describe("second sync after changes in GitLab", () => {
    const DELTA = { ignoreIssueCount: true };

    it("both dashboards reflect the changes and still match", async () => {
      const { mock, python, ts } = get();
      const before = await dashboardOf(python, DELTA);
      expectEqual(before, await dashboardOf(ts, DELTA), "baseline");

      mock.updateIssue(99, 3, {
        title: "Add dark mode (v2)",
        labels: ["type::feature", "impact::medium", "priority::2", "workflow::test", "project::A", "frontend"],
      });
      mock.updateIssue(101, 9, { state: "closed" });
      mock.updateIssue(99, 10, { milestoneId: 5001, assigneeUsername: "bob" });
      const newestInProject99 = Date.parse(mock.issue(99, 10).updatedAt);

      await syncBoth(get());

      const [pyAfter, tsAfter] = await Promise.all([dashboardOf(python, DELTA), dashboardOf(ts, DELTA)]);
      expectEqual(pyAfter, tsAfter, "dashboard after the second sync");

      for (const [name, payload] of [["python", pyAfter], ["ts", tsAfter]] as const) {
        expect(issue(payload, 99, 3), `${name} 99#3`).toMatchObject({
          title: "Add dark mode (v2)",
          stage: "Testing",
          is_stale: false,
        });
        expect(issue(payload, 101, 9), `${name} 101#9`).toMatchObject({ state: "closed", stage: "Done" });
        expect(issue(payload, 99, 10), `${name} 99#10`).toMatchObject({ assignee: "bob", milestone: "v1.0", milestone_id: 5001 });
        expect(((payload as Json).issues as Json[]).length, `${name} issue count`).toBe(26);
        const projects = ((payload as Json).sync_status as Json).projects as Json[];
        const cursor99 = projects.find((p) => p.project_id === 99)?.last_updated_at;
        expect(Date.parse(String(cursor99)), `${name} cursor of project 99`).toBe(newestInProject99);
      }
      expect(JSON.stringify(pyAfter)).not.toBe(JSON.stringify(before));
    });

    it("hierarchy survives the delta sync on both servers", async () => {
      const { python, ts } = get();
      for (const handle of [python, ts]) {
        const payload = (await handle.client.get("/api/dashboard")).json;
        expect(issue(payload, 99, 1), handle.target).toMatchObject({ child_ids: [2, 3, 4] });
        expect(issue(payload, 99, 3), handle.target).toMatchObject({ parent_id: 1 });
      }
    });

    it("a sync without changes leaves the dashboards unchanged and equal", async () => {
      const { python, ts } = get();
      const before = await dashboardOf(python, DELTA);
      await syncBoth(get());
      expectEqual(await dashboardOf(python, DELTA), before, "python after a no-op sync");
      expectEqual(await dashboardOf(ts, DELTA), before, "ts after a no-op sync");
    });

    // KNOWN DIFFERENCE: after a delta sync Python reports `issue_count` as the number of
    // issues fetched in that run (collector `update_project(issue_count=len(issues))`),
    // while the TypeScript server reports the issues stored for the project. The sync
    // popover shows this number per project. `it.fails` keeps the suite green while the
    // difference exists and turns red once it is resolved, so this marker gets removed.
    it.fails("sync_status.projects[].issue_count is equal after a delta sync", async () => {
      const [python, ts] = await both(get(), (c) => c.get("/api/dashboard"));
      const counts = (reply: Reply): unknown =>
        (((reply.json as Json).sync_status as Json).projects as Json[]).map((p) => [p.project_id, p.issue_count]);
      expect(counts(ts)).toEqual(counts(python));
    });

    it("issue detail reflects the change on both servers", async () => {
      const [python, ts] = await both(get(), (c) =>
        c.get("/api/gitlab/projects/99/issues/3", { headers: { [TOKEN]: USER_TOKEN } }),
      );
      expect((python.json as Json).title).toBe("Add dark mode (v2)");
      expectSameReply(python, ts, "detail after change");
    });
  });
});
