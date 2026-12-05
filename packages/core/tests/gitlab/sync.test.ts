import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HttpFetcher } from "../../src/adapters.js";
import { NodeSqliteDriver } from "../../src/drivers/nodeSqlite.js";
import { InsightsStore, migrate } from "../../src/index.js";
import { GitLabClient, parseRestIssue } from "../../src/gitlab/client.js";
import { SmartSyncEngine } from "../../src/gitlab/sync.js";
import type { SyncProgress } from "../../src/gitlab/sync.js";
import { BASE_URL, MockGitLab, restIssue, restMergeRequest } from "./mockGitLab.js";

const NOW = new Date("2025-02-01T12:00:00.000Z");

async function setup(options: { concurrency?: number; wrapFetch?: (fetch: HttpFetcher) => HttpFetcher } = {}) {
  const driver = new NodeSqliteDriver(":memory:");
  await migrate(driver);
  const store = new InsightsStore(driver);
  const gitlab = new MockGitLab();
  const sleep = vi.fn(async () => {});
  const fetch = options.wrapFetch ? options.wrapFetch(gitlab.fetch) : gitlab.fetch;
  const client = new GitLabClient({ baseUrl: BASE_URL, token: "tok", fetch, sleep });
  const engine = new SmartSyncEngine({ client, store, now: () => NOW, concurrency: options.concurrency });
  return { driver, store, gitlab, client, engine, sleep };
}

/** Issues updated at one-minute steps so each has a distinct `updated_at`. */
function issuesFor(projectId: number, count: number) {
  return Array.from({ length: count }, (_, i) =>
    restIssue(projectId, i + 1, `2025-01-01T10:${String(i).padStart(2, "0")}:00.000Z`),
  );
}

const added = (id: number, label: string, created_at: string) => ({
  id,
  action: "add",
  label: { name: label },
  created_at,
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("preflightCheck (Tier 0)", () => {
  it("skips unchanged projects without any issue request", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 2));
    await store.upsertProject(1, { path_with_namespace: "g/p1", last_issue_updated_at: "2025-01-01T10:01:00.000Z" });
    await store.upsertProject(2, { path_with_namespace: "g/p2", last_issue_updated_at: "2025-01-01T10:01:00.000Z" });

    const changed = await engine.preflightCheck([{ id: 1 }, { id: 2 }]);

    expect(changed).toEqual([]);
    expect(gitlab.issueListRequests()).toHaveLength(0);
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(1);
  });

  it("reports projects that are newer than their cursor or have no cursor", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 2));
    gitlab.addProject(3, issuesFor(3, 2));
    await store.upsertProject(1, { path_with_namespace: "g/p1", last_issue_updated_at: "2025-01-01T10:00:00.000Z" });
    await store.upsertProject(2, { path_with_namespace: "g/p2", last_issue_updated_at: "2025-01-01T10:01:00.000Z" });

    const changed = await engine.preflightCheck([{ id: 1 }, { id: 2 }, { id: 3 }]);

    expect(changed.map((p) => p.id)).toEqual([1, 3]);
    expect(changed[0]?.fullPath).toBe("g/p1");
  });

  it("resolves and stores a missing project path over REST", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1));

    await engine.preflightCheck([{ id: 1 }]);

    expect(await store.getProject(1)).toMatchObject({ path_with_namespace: "g/p1", name: "Project 1" });
  });

  it("chunks more than 20 projects into several requests", async () => {
    const { store, gitlab, engine } = await setup();
    const projects = [];
    for (let id = 1; id <= 45; id++) {
      gitlab.addProject(id, issuesFor(id, 1));
      await store.upsertProject(id, { path_with_namespace: `g/p${id}`, last_issue_updated_at: "2025-01-01T10:00:00.000Z" });
      projects.push({ id });
    }

    const changed = await engine.preflightCheck(projects);

    expect(changed).toEqual([]);
    const sizes = gitlab.graphqlRequests("Preflight").map((r) => Object.keys(r.body?.variables ?? {}).length);
    expect(sizes).toEqual([20, 20, 5]);
  });

  it("treats every project of a failed chunk as changed", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1));
    await store.upsertProject(1, { path_with_namespace: "g/p1", last_issue_updated_at: "2025-01-01T10:00:00.000Z" });
    gitlab.override = (r) => (r.body?.query?.includes("Preflight") ? new Response("", { status: 500 }) : undefined);

    expect((await engine.preflightCheck([{ id: 1 }])).map((p) => p.id)).toEqual([1]);
  });
});

describe("syncDelta (Tier 1)", () => {
  it("imports issues with hierarchy keyed by IID and sets project status", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 3));
    project.hierarchy.set(2, { type: "Task", parentIid: 1, childIids: [] });
    project.hierarchy.set(1, { type: "Issue", parentIid: null, childIids: [2] });

    const [result] = await engine.syncDelta([{ id: 1 }]);

    expect(result).toEqual({ project_id: 1, updated_issues: 3, error: null });
    const issues = await store.listIssues(1);
    expect(issues.map((i) => [i.id, i.iid, i.parent_id, i.work_item_type])).toEqual([
      [1001, 1, null, "Issue"],
      [1002, 2, 1, "Task"],
      [1003, 3, null, "ISSUE"],
    ]);
    expect(await store.getProject(1)).toMatchObject({
      path_with_namespace: "g/p1",
      last_issue_updated_at: "2025-01-01T10:02:00.000Z",
      last_sync_at: NOW.toISOString(),
      last_delta_count: 3,
      issue_count: 3,
      last_error: null,
    });
  });

  it("sends the stored cursor unchanged and stores an issue updated in the cursor's second", async () => {
    const { store, gitlab, engine } = await setup();
    const sameSecond = "2025-01-01T10:00:00.000Z";
    gitlab.addProject(1, [restIssue(1, 1, sameSecond)]);
    await engine.syncDelta([{ id: 1 }]);
    expect(await store.getProject(1)).toMatchObject({ last_issue_updated_at: sameSecond });

    gitlab.projects.get(1)?.issues.push(restIssue(1, 2, sameSecond));
    gitlab.requests.length = 0;
    await engine.syncDelta([{ id: 1 }]);

    expect(gitlab.issueListRequests(1)[0]?.params.get("updated_after")).toBe(sameSecond);
    expect((await store.listIssues(1)).map((i) => i.iid)).toEqual([1, 2]);
  });

  it("requests hierarchy only for the IIDs of the delta", async () => {
    const { gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 3));
    await engine.syncDelta([{ id: 1 }]);
    gitlab.requests.length = 0;
    project.issues[2] = restIssue(1, 3, "2025-01-01T11:00:00.000Z", { title: "changed" });

    await engine.syncDelta([{ id: 1 }]);

    const calls = gitlab.graphqlRequests("GetWorkItems");
    expect(calls.map((c) => c.body?.variables?.iids)).toEqual([["3"]]);
  });

  it("leaves labels and milestones alone on 304 and replaces them when the ETag changes", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 1), {
      labels: [{ id: 1, name: "bug", color: "#f00", description: null }],
      labelsEtag: 'W/"l1"',
      milestones: [
        { id: 9, iid: 1, title: "v1", description: null, state: "active", due_date: null, start_date: null, created_at: "2025-01-01T00:00:00Z", updated_at: "2025-01-01T00:00:00Z", web_url: null },
      ],
      milestonesEtag: 'W/"m1"',
    });
    await engine.syncDelta([{ id: 1 }]);
    expect(await store.getProject(1)).toMatchObject({ labels_etag: 'W/"l1"', milestones_etag: 'W/"m1"' });
    expect((await store.listLabels(1)).map((l) => l.name)).toEqual(["bug"]);

    const replaceLabels = vi.spyOn(store, "replaceLabels");
    const replaceMilestones = vi.spyOn(store, "replaceMilestones");
    gitlab.requests.length = 0;
    project.labels = [{ id: 1, name: "SHOULD-NOT-APPEAR", color: "#000", description: null }];
    await engine.syncDelta([{ id: 1 }]);

    expect(gitlab.requestsTo(/labels$/)[0]?.headers["If-None-Match"]).toBe('W/"l1"');
    expect(replaceLabels).not.toHaveBeenCalled();
    expect(replaceMilestones).not.toHaveBeenCalled();
    expect((await store.listLabels(1)).map((l) => l.name)).toEqual(["bug"]);
    expect(await store.getProject(1)).toMatchObject({ labels_etag: 'W/"l1"' });

    project.labelsEtag = 'W/"l2"';
    await engine.syncDelta([{ id: 1 }]);

    expect(replaceLabels).toHaveBeenCalledTimes(1);
    expect((await store.listLabels(1)).map((l) => l.name)).toEqual(["SHOULD-NOT-APPEAR"]);
    expect(await store.getProject(1)).toMatchObject({ labels_etag: 'W/"l2"' });
  });

  it("aborts after page 1 of 3, keeps page and cursor, and resumes from the cursor", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 5), { pageSize: 2 });
    const controller = new AbortController();

    const results = await engine.syncDelta([{ id: 1 }], {
      signal: controller.signal,
      onProgress: (p) => {
        if (p.updated_issues > 0) controller.abort();
      },
    });

    expect(results).toEqual([{ project_id: 1, updated_issues: 2, error: null }]);
    expect(gitlab.issueListRequests(1)).toHaveLength(1);
    expect((await store.listIssues(1)).map((i) => i.iid)).toEqual([1, 2]);
    const afterAbort = await store.getProject(1);
    expect(afterAbort).toMatchObject({ last_issue_updated_at: "2025-01-01T10:01:00.000Z", last_sync_at: null });
    expect(gitlab.requestsTo(/labels$/)).toHaveLength(0);

    gitlab.requests.length = 0;
    await engine.syncDelta([{ id: 1 }]);

    const resumed = gitlab.issueListRequests(1);
    expect(resumed.map((r) => r.params.get("updated_after"))).toEqual([
      "2025-01-01T10:01:00.000Z",
      "2025-01-01T10:01:00.000Z",
    ]);
    expect(resumed.map((r) => r.params.get("page"))).toEqual(["1", "2"]);
    expect((await store.listIssues(1)).map((i) => i.iid)).toEqual([1, 2, 3, 4, 5]);
    expect(await store.getProject(1)).toMatchObject({
      last_issue_updated_at: "2025-01-01T10:04:00.000Z",
      last_sync_at: NOW.toISOString(),
    });
  });

  it("does not start any project when already aborted", async () => {
    const { gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1));
    const controller = new AbortController();
    controller.abort();

    expect(await engine.syncDelta([{ id: 1 }], { signal: controller.signal })).toEqual([]);
    expect(gitlab.requests).toHaveLength(0);
  });

  it("records a failing project in last_error while the others sync", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1), { failStatus: 403 });
    gitlab.addProject(2, issuesFor(2, 2));
    await store.upsertProject(1, { path_with_namespace: "g/p1" });

    const results = await engine.syncDelta([{ id: 1 }, { id: 2 }]);

    expect(results[0]?.error).toContain("403");
    expect(results[1]).toEqual({ project_id: 2, updated_issues: 2, error: null });
    expect((await store.getProject(1))?.last_error).toContain("403");
    expect((await store.listIssues(2)).length).toBe(2);

    gitlab.projects.get(1)!.failStatus = null;
    await engine.syncDelta([{ id: 1 }]);
    expect((await store.getProject(1))?.last_error).toBeNull();
  });

  it("retries 429 with Retry-After and then succeeds", async () => {
    const { store, gitlab, engine, sleep } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.rateLimit = { count: 2, retryAfter: "5" };

    const [result] = await engine.syncDelta([{ id: 1 }]);

    expect(result?.error).toBeNull();
    expect(sleep.mock.calls.slice(0, 2)).toEqual([[5000], [5000]]);
    expect((await store.listIssues(1)).length).toBe(2);
  });

  it("reports progress and never runs more than `concurrency` projects at once", async () => {
    let active = 0;
    let peak = 0;
    const { gitlab, engine } = await setup({
      concurrency: 3,
      wrapFetch: (base) => async (url, init) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        try {
          return await base(url, init);
        } finally {
          active--;
        }
      },
    });
    for (let id = 1; id <= 5; id++) gitlab.addProject(id, issuesFor(id, 2));
    const events: SyncProgress[] = [];

    await engine.syncDelta([1, 2, 3, 4, 5].map((id) => ({ id })), { onProgress: (p) => events.push({ ...p }) });

    expect(peak).toBe(3);
    expect(events[0]).toMatchObject({ done_projects: 0, total_projects: 5, updated_issues: 0 });
    expect(events.at(-1)).toMatchObject({ done_projects: 5, total_projects: 5, updated_issues: 10 });
  });
});

describe("syncDelta project handling", () => {
  it("refreshes a renamed project path and fetches hierarchy with the new path", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 2));
    await store.upsertProject(1, { path_with_namespace: "g/old-name" });
    project.path = "g/new-name";
    project.hierarchy.set(1, { type: "Task", parentIid: null, childIids: [] });

    await engine.syncDelta([{ id: 1 }]);

    expect(gitlab.graphqlRequests("GetWorkItems").map((r) => r.body?.variables?.fullPath)).toEqual(["g/new-name"]);
    expect(await store.getProject(1)).toMatchObject({ path_with_namespace: "g/new-name", name: "Project 1" });
    expect((await store.listIssues(1))[0]?.work_item_type).toBe("Task");
  });

  it("stores issues without hierarchy when GraphQL answers with errors (no work items support)", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.override = (r) =>
      r.body?.query?.includes("GetWorkItems") ? Response.json({ errors: [{ message: "nope" }] }) : undefined;

    const [result] = await engine.syncDelta([{ id: 1 }]);

    expect(result).toEqual({ project_id: 1, updated_issues: 2, error: null });
    expect((await store.listIssues(1)).map((i) => [i.work_item_type, i.parent_id])).toEqual([["ISSUE", null], ["ISSUE", null]]);
  });

  it("does not commit a page when the hierarchy request fails, and retries next run", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.override = (r) => (r.body?.query?.includes("GetWorkItems") ? new Response("", { status: 500 }) : undefined);

    const [failed] = await engine.syncDelta([{ id: 1 }]);

    expect(failed?.error).toContain("500");
    expect(await store.listIssues(1)).toEqual([]);
    expect(await store.getProject(1)).toMatchObject({ last_issue_updated_at: null, last_sync_at: null });
    expect((await store.getProject(1))?.last_error).toContain("500");

    gitlab.override = null;
    const [retried] = await engine.syncDelta([{ id: 1 }]);

    expect(retried?.error).toBeNull();
    expect((await store.listIssues(1)).length).toBe(2);
    expect((await store.getProject(1))?.last_error).toBeNull();
  });

  it("treats a GitLab 404 for a project with local issues as seeded data and skips it quietly", async () => {
    const { store, engine } = await setup();
    await store.upsertIssues([parseRestIssue(restIssue(1, 1, "2025-01-01T10:00:00.000Z"))]);

    const [result] = await engine.syncDelta([{ id: 1 }]);

    expect(result).toEqual({ project_id: 1, updated_issues: 0, error: null, skipped: true });
    expect((await store.getProject(1))?.last_error).toBeNull();
    expect((await store.listIssues(1)).length).toBe(1);
  });

  it("records a 404 as an error when the project has no local issues", async () => {
    const { store, engine } = await setup();

    const [result] = await engine.syncDelta([{ id: 5 }]);

    expect(result?.error).toContain("404");
    expect((await store.getProject(5))?.last_error).toContain("404");
  });

  it("stores no ETag when labels span several pages", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1), {
      labels: Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `l${i}`, color: "#000", description: null })),
      labelsEtag: 'W/"big"',
    });

    await engine.syncDelta([{ id: 1 }]);
    gitlab.requests.length = 0;
    await engine.syncDelta([{ id: 1 }]);

    expect((await store.listLabels(1)).length).toBe(150);
    expect((await store.getProject(1))?.labels_etag).toBeNull();
    expect(gitlab.requestsTo(/labels$/)[0]?.headers["If-None-Match"]).toBeUndefined();
  });

  it("returns a result for every project even when recording the failure fails", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 1), { failStatus: 403 });
    gitlab.addProject(2, issuesFor(2, 1));
    vi.spyOn(store, "upsertProject").mockImplementation(async (id, patch) => {
      if (patch.last_error) throw new Error("db locked");
      return InsightsStore.prototype.upsertProject.call(store, id, patch);
    });

    const results = await engine.syncDelta([{ id: 1 }, { id: 2 }]);

    expect(results.map((r) => [r.project_id, r.error === null])).toEqual([[1, false], [2, true]]);
  });

  it("stops an in-flight request when the caller aborts", async () => {
    const controller = new AbortController();
    const { gitlab, engine } = await setup({
      wrapFetch: (base) => async (url, init) => {
        controller.abort();
        if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
        return base(url, init);
      },
    });
    gitlab.addProject(1, issuesFor(1, 1));

    const results = await engine.syncDelta([{ id: 1 }], { signal: controller.signal });

    expect(results).toEqual([{ project_id: 1, updated_issues: 0, error: null }]);
  });
});

describe("reconcile (Tier 2 repair sweep)", () => {
  async function synced(count = 3) {
    const ctx = await setup();
    const project = ctx.gitlab.addProject(1, issuesFor(1, count));
    await ctx.engine.syncDelta([{ id: 1 }]);
    ctx.gitlab.requests.length = 0;
    return { ...ctx, project };
  }

  it("deletes only issues that REST confirms as gone and sets last_reconciled_at", async () => {
    const { store, gitlab, engine, project } = await synced();
    project.issues.splice(1, 1);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toEqual({ project_id: 1, refetched_issues: 0, deleted_issues: 1, error: null });
    expect((await store.listIssues(1)).map((i) => i.id)).toEqual([1001, 1003]);
    expect(await store.getProject(1)).toMatchObject({ issue_count: 2, last_reconciled_at: NOW.toISOString() });
    expect(gitlab.requestsTo(/issues\/2$/)).toHaveLength(1);
    expect(gitlab.issueListRequests()).toHaveLength(0);
  });

  it("keeps an issue the sweep missed when REST still finds it in the project", async () => {
    const { store, gitlab, engine } = await synced(4);
    gitlab.override = (r) => {
      if (!r.body?.query?.includes("IssueSweep")) return undefined;
      const nodes = [1, 3, 4].map((iid) => ({
        id: `gid://gitlab/Issue/${1000 + iid}`,
        iid: String(iid),
        updatedAt: `2025-01-01T10:0${iid - 1}:00Z`,
      }));
      return Response.json({ data: { project: { issues: { nodes, pageInfo: { hasNextPage: false } } } } });
    };

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toMatchObject({ deleted_issues: 0, error: null });
    expect((await store.listIssues(1)).length).toBe(4);
    expect(gitlab.requestsTo(/issues\/2$/)).toHaveLength(1);
  });

  it("treats an issue that moved to another project as deleted", async () => {
    const { store, gitlab, engine, project } = await synced();
    const moved = project.issues.splice(1, 1)[0];
    gitlab.override = (r) =>
      r.path === "/api/v4/projects/1/issues/2" ? Response.json({ ...moved, project_id: 99 }) : undefined;

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result?.deleted_issues).toBe(1);
    expect((await store.listIssues(1)).map((i) => i.iid)).toEqual([1, 3]);
  });

  it("refetches issues missing locally or newer remotely, with hierarchy, without moving the cursor", async () => {
    const { store, gitlab, engine, project } = await synced();
    const cursor = "2025-01-01T10:02:00.000Z";
    project.issues[0] = restIssue(1, 1, "2025-01-01T10:05:00.000Z", { title: "edited remotely" });
    project.issues.push(restIssue(1, 4, "2025-01-01T09:00:00.000Z", { title: "never fetched" }));
    project.hierarchy.set(4, { type: "Task", parentIid: 3, childIids: [] });

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toMatchObject({ refetched_issues: 2, deleted_issues: 0, error: null });
    const byIid = new Map((await store.listIssues(1)).map((i) => [i.iid, i]));
    expect(byIid.get(1)?.title).toBe("edited remotely");
    expect(byIid.get(4)).toMatchObject({ title: "never fetched", parent_id: 3, work_item_type: "Task" });
    expect(byIid.get(2)?.title).toBe("Issue 2");
    expect((await store.getProject(1))?.last_issue_updated_at).toBe(cursor);
    const fetches = gitlab.issueListRequests(1);
    expect(fetches).toHaveLength(1);
    expect(fetches[0]?.params.getAll("iids[]").sort()).toEqual(["1", "4"]);
    expect(gitlab.graphqlRequests("GetWorkItems").map((r) => (r.body?.variables?.iids as string[]).sort())).toEqual([["1", "4"]]);
  });

  it("does not delete an issue that a delta stores while the sweep is in flight", async () => {
    let engineRef: SmartSyncEngine | undefined;
    let injected = false;
    const ctx = await setup({
      wrapFetch: (base) => async (url, init) => {
        const response = await base(url, init);
        const sweepsLastPage = typeof init?.body === "string" && init.body.includes("IssueSweep") && !init.body.includes('"after":"');
        if (sweepsLastPage && !injected) {
          injected = true;
          project.issues.push(restIssue(1, 4, "2025-01-01T10:09:00.000Z"));
          await engineRef?.syncDelta([{ id: 1 }]);
        }
        return response;
      },
    });
    engineRef = ctx.engine;
    const project = ctx.gitlab.addProject(1, issuesFor(1, 3));
    await ctx.engine.syncDelta([{ id: 1 }]);

    const [result] = await ctx.engine.reconcile([{ id: 1 }]);

    expect(injected).toBe(true);
    expect(result).toMatchObject({ deleted_issues: 0, error: null });
    expect((await ctx.store.listIssues(1)).map((i) => i.iid)).toEqual([1, 2, 3, 4]);
    expect(ctx.gitlab.requestsTo(/issues\/4$/)).toHaveLength(0);
  });

  it("deletes nothing and records last_error when over half of 20+ stored issues look missing", async () => {
    const { store, gitlab, engine, project } = await synced(20);
    project.issues.splice(0, 11);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result?.error).toContain("11 of 20");
    expect((await store.listIssues(1)).length).toBe(20);
    expect(await store.getProject(1)).toMatchObject({ last_reconciled_at: null });
    expect((await store.getProject(1))?.last_error).toContain("11 of 20");
    expect(gitlab.requestsTo(/issues\/\d+$/)).toHaveLength(0);
  });

  it("still deletes up to half of 20+ stored issues after REST confirmation", async () => {
    const { store, engine, project } = await synced(20);
    project.issues.splice(0, 10);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toMatchObject({ deleted_issues: 10, error: null });
    expect((await store.listIssues(1)).length).toBe(10);
  });

  it("reconciles a small project whose only issue was truly deleted", async () => {
    const { store, engine, project } = await synced(1);
    project.issues.splice(0, 1);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toMatchObject({ deleted_issues: 1, error: null });
    expect(await store.listIssues(1)).toEqual([]);
    expect((await store.getProject(1))?.last_reconciled_at).toBe(NOW.toISOString());
  });

  it("deletes nothing when a later sweep page fails", async () => {
    const { store, gitlab, engine, project } = await synced(5);
    project.issues.splice(0, 1);
    gitlab.override = (r) => (r.body?.variables?.after ? new Response("", { status: 500 }) : undefined);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result?.error).toContain("500");
    expect((await store.listIssues(1)).length).toBe(5);
    expect((await store.getProject(1))?.last_reconciled_at).toBeNull();
  });

  it("deletes nothing when a confirmation request fails with a non-404 error", async () => {
    const { store, gitlab, engine, project } = await synced();
    project.issues.splice(1, 1);
    gitlab.override = (r) => (r.path === "/api/v4/projects/1/issues/2" ? new Response("", { status: 500 }) : undefined);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result?.error).toContain("500");
    expect((await store.listIssues(1)).length).toBe(3);
  });

  it("skips a project GitLab no longer knows when it has local issues", async () => {
    const { store, gitlab, engine } = await synced();
    gitlab.projects.delete(1);

    const [result] = await engine.reconcile([{ id: 1 }]);

    expect(result).toMatchObject({ skipped: true, error: null });
    expect((await store.listIssues(1)).length).toBe(3);
    expect((await store.getProject(1))?.last_error).toBeNull();
  });
});

describe("syncIssueHistories", () => {
  it("fetches the history of open issues once and again only after the issue changed", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, [
      ...issuesFor(1, 2),
      restIssue(1, 3, "2025-01-01T10:05:00.000Z", { state: "closed", closed_at: "2025-01-01T10:05:00.000Z" }),
    ]);
    project.labelEvents.set(1, [added(1, "doing", "2025-01-01T09:00:00.000Z")]);
    await engine.syncDelta([{ id: 1 }]);

    await engine.syncIssueHistories([{ id: 1 }]);

    expect(await store.listIssueHistories()).toEqual(
      new Map([
        [1001, [{ kind: "label", action: "add", label: "doing", created_at: "2025-01-01T09:00:00.000Z" }]],
        [1002, []],
      ]),
    );
    expect(gitlab.requestsTo(/resource_label_events$/)).toHaveLength(2);

    gitlab.requests.length = 0;
    await engine.syncIssueHistories([{ id: 1 }]);
    expect(gitlab.requestsTo(/resource_/)).toHaveLength(0);

    project.issues[0] = restIssue(1, 1, "2025-01-02T00:00:00.000Z");
    await engine.syncDelta([{ id: 1 }]);
    await engine.syncIssueHistories([{ id: 1 }]);
    expect(gitlab.requestsTo(/issues\/1\/resource_label_events$/)).toHaveLength(1);
    expect(gitlab.requestsTo(/issues\/2\/resource_/)).toHaveLength(0);
  });

  it("stores no events for a 404 and does not ask again", async () => {
    const { store, gitlab, engine, driver } = await setup();
    gitlab.addProject(1, []);
    await store.upsertIssues([parseRestIssue(restIssue(1, 1, "2025-01-01T10:00:00.000Z"))]);

    await engine.syncIssueHistories([{ id: 1 }]);
    await engine.syncIssueHistories([{ id: 1 }]);

    expect(await driver.query("SELECT issue_id, events_json FROM issue_history")).toEqual([
      { issue_id: 1001, events_json: null },
    ]);
    expect(gitlab.requestsTo(/resource_label_events$/)).toHaveLength(1);
    expect(await store.listIssueHistories()).toEqual(new Map());
  });

  it("stops a failing project with one warning while the others continue and the run is not failed", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 3));
    await engine.syncDelta([{ id: 1 }, { id: 2 }]);
    gitlab.projects.get(2)!.failStatus = 403;
    gitlab.projects.get(1)!.issues.push(restIssue(1, 3, "2025-01-01T10:09:00.000Z"));
    await store.upsertIssues([parseRestIssue(restIssue(1, 3, "2025-01-01T10:09:00.000Z"))]);
    vi.mocked(console.warn).mockClear();

    await expect(engine.syncIssueHistories([{ id: 2 }, { id: 1 }])).resolves.toBeUndefined();

    expect([...(await store.listIssueHistories()).keys()].sort()).toEqual([1001, 1002, 1003]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls[0]?.[0]).toContain("project 2");
    expect((await store.getProject(2))?.last_error).toBeNull();
    expect((await store.getProject(1))?.last_error).toBeNull();
  });

  it("fetches at most 500 issues per run, newest first", async () => {
    const { store, gitlab, engine } = await setup({ concurrency: 10 });
    const issues = Array.from({ length: 502 }, (_, i) =>
      restIssue(1, i + 1, new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString()),
    );
    gitlab.addProject(1, issues);
    await store.upsertIssues(issues.map((i) => parseRestIssue(i)));

    await engine.syncIssueHistories([{ id: 1 }]);

    expect(gitlab.requestsTo(/resource_label_events$/)).toHaveLength(500);
    const pending = await store.listIssuesNeedingHistory([1], 10);
    expect(pending.map((i) => i.iid)).toEqual([2, 1]);
  });

  it("starts nothing when already aborted", async () => {
    const { store, gitlab, engine } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.syncDelta([{ id: 1 }]);
    const controller = new AbortController();
    controller.abort();

    await engine.syncIssueHistories([{ id: 1 }], controller.signal);

    expect(gitlab.requestsTo(/resource_/)).toHaveLength(0);
    expect(await store.listIssuesNeedingHistory([1], 10)).toHaveLength(2);
  });
});

describe("syncMergeRequests", () => {
  const mr = (iid: number, updatedAt: string, overrides: Record<string, unknown> = {}) =>
    restMergeRequest(1, iid, updatedAt, overrides);
  const issueRef = (id: number) => ({ id, iid: id, title: `Issue ${id}` });

  async function withMergeRequests(count = 3) {
    const kit = await setup();
    const project = kit.gitlab.addProject(1, []);
    project.mergeRequests = Array.from({ length: count }, (_, i) =>
      mr(i + 1, `2025-01-01T10:${String(i).padStart(2, "0")}:00.000Z`),
    );
    for (let iid = 1; iid <= count; iid++) project.mergeRequestIssues.set(iid, [issueRef(iid * 10)]);
    return { ...kit, project };
  }

  /** Counts every statement that can change the database. */
  function watchWrites(driver: NodeSqliteDriver) {
    return [vi.spyOn(driver, "run"), vi.spyOn(driver, "exec"), vi.spyOn(driver, "transaction")];
  }

  it("stores the open merge requests and reads the issues each relates to", async () => {
    const { store, engine, project } = await withMergeRequests();
    project.mergeRequests[1] = mr(2, "2025-01-01T10:01:00.000Z", {
      draft: true,
      assignees: [{ username: "bob" }],
      reviewers: [{ username: "cy" }],
    });
    project.mergeRequestIssues.set(2, [issueRef(21), { id: "JIRA-1" }]);

    await engine.syncMergeRequests([{ id: 1 }]);

    const stored = await store.listMergeRequests(1);
    expect(stored.map((m) => [m.id, m.iid, m.reference, m.issue_ids, m.issues_updated_at === m.updated_at])).toEqual([
      [10001, 1, "g/p1!1", [10], true],
      [10002, 2, "g/p1!2", [21], true],
      [10003, 3, "g/p1!3", [30], true],
    ]);
    expect(stored[1]).toMatchObject({ draft: true, author: "ann", assignees: ["bob"], reviewers: ["cy"] });
    expect((await store.getProject(1))?.last_error ?? null).toBeNull();
  });

  it("makes one request and no database write for an unchanged project", async () => {
    const { driver, gitlab, engine } = await withMergeRequests();
    await engine.syncMergeRequests([{ id: 1 }]);
    gitlab.requests.length = 0;
    const writes = watchWrites(driver);

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requests.map((r) => r.path)).toEqual(["/api/v4/projects/1/merge_requests"]);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("makes one request and no database write when the project has none and none are stored", async () => {
    const { driver, gitlab, engine } = await withMergeRequests(0);
    const writes = watchWrites(driver);

    await engine.syncMergeRequests([{ id: 1 }]);
    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requests.map((r) => r.path)).toEqual(Array(2).fill("/api/v4/projects/1/merge_requests"));
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("reads page 1 only for an unchanged project that spans several pages", async () => {
    const { gitlab, project, engine } = await withMergeRequests(5);
    project.mergeRequestsPageSize = 2;
    await engine.syncMergeRequests([{ id: 1 }]);
    expect(gitlab.mergeRequestListRequests()).toHaveLength(3);
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.mergeRequestListRequests().map((r) => r.params.get("page"))).toEqual(["1"]);
  });

  it("removes a merge request that is no longer open", async () => {
    const { store, project, engine } = await withMergeRequests();
    await engine.syncMergeRequests([{ id: 1 }]);

    project.mergeRequests = project.mergeRequests.filter((m) => m.iid !== 3);
    await engine.syncMergeRequests([{ id: 1 }]);
    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2]);

    project.mergeRequests = project.mergeRequests.filter((m) => m.iid !== 1);
    await engine.syncMergeRequests([{ id: 1 }]);
    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([2]);

    project.mergeRequests = [];
    await engine.syncMergeRequests([{ id: 1 }]);
    expect(await store.listMergeRequests(1)).toEqual([]);
  });

  it("adds a new merge request and replaces the count even when the newest update is the same", async () => {
    const { store, project, engine } = await withMergeRequests(2);
    await engine.syncMergeRequests([{ id: 1 }]);

    project.mergeRequests.push(mr(3, "2025-01-01T09:00:00.000Z"));
    project.mergeRequestIssues.set(3, []);
    await engine.syncMergeRequests([{ id: 1 }]);

    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2, 3]);
  });

  it("reads the links again only after the merge request changed", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests();
    await engine.syncMergeRequests([{ id: 1 }]);
    expect(gitlab.requestsTo(/related_issues$/)).toHaveLength(3);
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);
    expect(gitlab.requestsTo(/related_issues$/)).toHaveLength(0);

    project.mergeRequests[0] = mr(1, "2025-01-02T00:00:00.000Z", { title: "edited" });
    project.mergeRequestIssues.set(1, [issueRef(10), issueRef(11)]);
    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requestsTo(/related_issues$/).map((r) => r.path)).toEqual([
      "/api/v4/projects/1/merge_requests/1/related_issues",
    ]);
    const stored = await store.listMergeRequests(1);
    expect(stored.find((m) => m.iid === 1)).toMatchObject({ title: "edited", issue_ids: [10, 11] });
    expect(stored.find((m) => m.iid === 2)?.issue_ids).toEqual([20]);
  });

  it("keeps the stored links while the changed merge request waits for its links to be read again", async () => {
    const { store, project, engine, gitlab } = await withMergeRequests(1);
    await engine.syncMergeRequests([{ id: 1 }]);
    project.mergeRequests[0] = mr(1, "2025-01-02T00:00:00.000Z");
    gitlab.override = (r) => (r.path.endsWith("/related_issues") ? new Response("", { status: 500 }) : undefined);

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(await store.listMergeRequests(1)).toMatchObject([{ issue_ids: [10], issues_updated_at: "2025-01-01T10:00:00.000Z" }]);
    expect(await store.listMergeRequestsNeedingLinks([1], 10)).toHaveLength(1);
  });

  it("syncs a project that has no changed issues like any other", async () => {
    const { store, gitlab, engine, project } = await withMergeRequests(1);
    gitlab.projects.get(1)!.issues = issuesFor(1, 1);
    await engine.syncDelta(await engine.preflightCheck([{ id: 1 }]));
    expect(await engine.preflightCheck([{ id: 1 }])).toEqual([]);

    project.mergeRequests.push(mr(2, "2025-01-03T00:00:00.000Z"));
    await engine.syncMergeRequests([{ id: 1 }]);

    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2]);
  });

  it("falls back to closes_issues for an older GitLab", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(1);
    project.legacyMergeRequestLinks = true;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requestsTo(/\/(related|closes)_issues$/).map((r) => r.path.split("/").pop())).toEqual([
      "related_issues",
      "closes_issues",
    ]);
    expect((await store.listMergeRequests(1))[0]?.issue_ids).toEqual([10]);
  });

  it.each([403, 404])("deletes the stored merge requests when the list answers %i, and does not write again", async (status) => {
    const { store, driver, gitlab, project, engine } = await withMergeRequests();
    await engine.syncMergeRequests([{ id: 1 }]);
    project.mergeRequestsStatus = status;

    await engine.syncMergeRequests([{ id: 1 }]);
    expect(await store.listMergeRequests(1)).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();

    const writes = watchWrites(driver);
    gitlab.requests.length = 0;
    await engine.syncMergeRequests([{ id: 1 }]);
    expect(gitlab.requests).toHaveLength(1);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("leaves the stored merge requests alone when a later page fails", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(4);
    await engine.syncMergeRequests([{ id: 1 }]);
    project.mergeRequestsPageSize = 2;
    project.mergeRequests.push(mr(5, "2025-02-01T00:00:00.000Z"));
    gitlab.override = (r) =>
      r.path.endsWith("/merge_requests") && r.params.get("page") === "2" ? new Response("", { status: 500 }) : undefined;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2, 3, 4]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("reads again from page 1 when a merge request was updated between two page reads, so none is missed", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(5);
    project.mergeRequestsPageSize = 2;
    let moved = false;
    gitlab.override = (r) => {
      // The oldest merge request is updated after page 1 was read: it moves to the top and page 2 repeats the last row of page 1.
      if (!moved && r.path.endsWith("/merge_requests") && r.params.get("page") === "2") {
        moved = true;
        project.mergeRequests[0] = mr(1, "2025-02-01T00:00:00.000Z");
      }
      return undefined;
    };
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(console.warn).not.toHaveBeenCalled();
    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2, 3, 4, 5]);
    expect(gitlab.mergeRequestListRequests().filter((r) => r.params.get("page") === "1")).toHaveLength(2);
  });

  it("stores the rows of the last read when a merge request keeps being updated, instead of never storing the project", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(5);
    project.mergeRequestsPageSize = 2;
    let bumps = 0;
    gitlab.override = (r) => {
      // A busy project: whenever page 2 is asked for, the oldest merge request was just updated.
      if (r.path.endsWith("/merge_requests") && r.params.get("page") === "2") {
        const oldest = [...project.mergeRequests].sort((x, y) => String(x.updated_at).localeCompare(String(y.updated_at)))[0];
        if (oldest) project.mergeRequests[project.mergeRequests.indexOf(oldest)] = mr(Number(oldest.iid), `2025-03-0${++bumps}T00:00:00.000Z`);
      }
      return undefined;
    };
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(console.warn).not.toHaveBeenCalled();
    expect(gitlab.mergeRequestListRequests().filter((r) => r.params.get("page") === "1")).toHaveLength(3);
    expect((await store.listMergeRequests(1)).length).toBeGreaterThanOrEqual(4);
  });

  it("reads again from page 1 when the total changes between two page reads, so a shifted page loses no merge request", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(3);
    await engine.syncMergeRequests([{ id: 1 }]);
    for (let iid = 4; iid <= 7; iid++) project.mergeRequests.push(mr(iid, `2025-01-01T10:0${iid}:00.000Z`));
    project.mergeRequestsPageSize = 2;
    let merged = false;
    gitlab.override = (r) => {
      // One is merged after page 1 was read: the rows below move up one place and page 2 skips one open merge request.
      if (!merged && r.path.endsWith("/merge_requests") && r.params.get("page") === "2") {
        merged = true;
        project.mergeRequests = project.mergeRequests.filter((m) => m.iid !== 7);
      }
      return undefined;
    };
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(gitlab.mergeRequestListRequests().filter((r) => r.params.get("page") === "1")).toHaveLength(2);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("gives up after three reads that keep changing, keeps the stored rows and tries again on the next run", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(3);
    await engine.syncMergeRequests([{ id: 1 }]);
    for (let iid = 4; iid <= 12; iid++) project.mergeRequests.push(mr(iid, `2025-01-02T10:${String(iid).padStart(2, "0")}:00.000Z`));
    project.mergeRequestsPageSize = 2;
    gitlab.override = (r) => {
      if (r.path.endsWith("/merge_requests") && r.params.get("page") === "2") project.mergeRequests.pop();
      return undefined;
    };
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect((await store.listMergeRequests(1)).map((m) => m.iid)).toEqual([1, 2, 3]);
    expect(gitlab.mergeRequestListRequests().filter((r) => r.params.get("page") === "1")).toHaveLength(3);
    expect(console.warn).toHaveBeenCalledTimes(1);

    gitlab.override = null;
    await engine.syncMergeRequests([{ id: 1 }]);
    expect((await store.listMergeRequests(1)).length).toBe(project.mergeRequests.length);
  });

  it("does not treat a 404 on a later page as a project without merge requests", async () => {
    const { store, gitlab, project, engine } = await withMergeRequests(4);
    await engine.syncMergeRequests([{ id: 1 }]);
    project.mergeRequestsPageSize = 2;
    project.mergeRequests.pop();
    gitlab.override = (r) =>
      r.path.endsWith("/merge_requests") && r.params.get("page") === "2" ? new Response("", { status: 404 }) : undefined;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(await store.listMergeRequests(1)).toHaveLength(4);
  });

  it("stops a failing project with one warning while the others continue, and does not fail the run", async () => {
    const { store, gitlab, engine } = await setup();
    for (const id of [1, 2]) {
      const project = gitlab.addProject(id, []);
      project.mergeRequests = [1, 2, 3].map((iid) => restMergeRequest(id, iid, `2025-01-01T10:0${iid}:00.000Z`));
    }
    gitlab.override = (r) =>
      /projects\/2\/merge_requests\/\d+\/related_issues$/.test(r.path) ? new Response("", { status: 500 }) : undefined;

    await expect(engine.syncMergeRequests([{ id: 2 }, { id: 1 }])).resolves.toBeUndefined();

    expect((await store.listMergeRequestsNeedingLinks([1, 2], 10)).map((m) => m.project_id)).toEqual([2, 2, 2]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls[0]?.[0]).toContain("project 2");
    expect((await store.getProject(2))?.last_error ?? null).toBeNull();
  });

  it("does not read the links of a project whose list failed", async () => {
    const { gitlab, project, engine, store } = await withMergeRequests(2);
    await engine.syncMergeRequests([{ id: 1 }]);
    project.mergeRequests.push(mr(3, "2025-02-01T00:00:00.000Z"));
    gitlab.override = (r) => (r.path.endsWith("/merge_requests") ? new Response("", { status: 500 }) : undefined);
    gitlab.requests.length = 0;

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requestsTo(/related_issues$/)).toHaveLength(0);
    expect(await store.listMergeRequests(1)).toHaveLength(2);
  });

  it("reads the links of at most 200 merge requests per run, newest first", async () => {
    const { store, gitlab, engine } = await setup({ concurrency: 10 });
    const project = gitlab.addProject(1, []);
    project.mergeRequests = Array.from({ length: 202 }, (_, i) =>
      restMergeRequest(1, i + 1, new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString()),
    );

    await engine.syncMergeRequests([{ id: 1 }]);

    expect(gitlab.requestsTo(/related_issues$/)).toHaveLength(200);
    expect((await store.listMergeRequestsNeedingLinks([1], 10)).map((m) => m.iid)).toEqual([2, 1]);

    await engine.syncMergeRequests([{ id: 1 }]);
    expect(await store.listMergeRequestsNeedingLinks([1], 10)).toEqual([]);
  });

  it("starts nothing when already aborted", async () => {
    const { gitlab, engine } = await withMergeRequests();
    const controller = new AbortController();
    controller.abort();

    await engine.syncMergeRequests([{ id: 1 }], controller.signal);

    expect(gitlab.requests).toEqual([]);
  });
});

describe("syncSingleIssue", () => {
  it("upserts the issue with its hierarchy without moving the cursor", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 3));
    await engine.syncDelta([{ id: 1 }]);
    const cursor = "2025-01-01T10:02:00.000Z";
    expect((await store.getProject(1))?.last_issue_updated_at).toBe(cursor);

    project.issues[0] = restIssue(1, 1, "2025-01-01T09:00:00.000Z", { title: "edited" });
    project.hierarchy.set(1, { type: "Task", parentIid: 3, childIids: [] });
    const issue = await engine.syncSingleIssue(1, 1);

    expect(issue).toMatchObject({ iid: 1, title: "edited", parent_id: 3, work_item_type: "Task" });
    const stored = (await store.listIssues(1)).find((i) => i.iid === 1);
    expect(stored).toMatchObject({ id: 1001, title: "edited", parent_id: 3 });
    expect((await store.getProject(1))?.last_issue_updated_at).toBe(cursor);
  });

  it("refreshes the history of an open issue, and only warns when that fails", async () => {
    const { store, gitlab, engine } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 2));
    project.labelEvents.set(1, [added(1, "doing", "2025-01-01T09:00:00.000Z")]);

    await engine.syncSingleIssue(1, 1);
    expect((await store.listIssueHistories()).get(1001)).toHaveLength(1);

    project.issues[1] = restIssue(1, 2, "2025-01-01T10:01:00.000Z", { state: "closed" });
    gitlab.requests.length = 0;
    await engine.syncSingleIssue(1, 2);
    expect(gitlab.requestsTo(/resource_/)).toHaveLength(0);

    gitlab.override = (request) =>
      /resource_/.test(request.path) ? new Response("{}", { status: 500 }) : undefined;
    project.issues[0] = restIssue(1, 1, "2025-01-03T00:00:00.000Z");
    await expect(engine.syncSingleIssue(1, 1)).resolves.toMatchObject({ iid: 1 });
    expect(console.warn).toHaveBeenCalled();
    expect((await store.listIssueHistories()).has(1001)).toBe(false);
  });
});
