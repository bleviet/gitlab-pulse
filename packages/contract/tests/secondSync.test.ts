/**
 * Second sync: issues change in the mock GitLab, the server syncs again, and
 * the dashboard must reflect the changes, keep the hierarchy, and stay the same
 * after a sync without changes. Payloads are compared after normalization
 * (keys sorted, timestamps as UTC ISO 8601); `generated_at`, `version` and sync
 * wall-clock timestamps are excluded.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startContext, stopContext } from "../src/context.js";
import type { Ctx } from "../src/context.js";
import { USER_TOKEN } from "../src/dataset.js";
import { normalizeDashboard } from "../src/normalize.js";
import { unavailableReason } from "../src/servers.js";

type Json = Record<string, unknown>;

const missing = unavailableReason();

const issue = (payload: unknown, projectId: number, iid: number): Json => {
  const found = ((payload as Json).issues as Json[]).find((i) => i.project_id === projectId && i.iid === iid);
  if (!found) throw new Error(`issue ${projectId}#${iid} missing`);
  return found;
};

describe("second sync after changes in GitLab", () => {
  if (missing !== null) {
    it.skip(`SKIPPED: ${missing}`, () => undefined);
    return;
  }

  let ctx: Ctx | undefined;
  const get = (): Ctx => {
    if (!ctx) throw new Error("server did not start");
    return ctx;
  };
  const payload = async (): Promise<unknown> => (await get().anon.get("/api/dashboard")).json;
  const normalized = async (): Promise<unknown> => normalizeDashboard(await payload());

  beforeAll(async () => {
    ctx = await startContext();
  });
  afterAll(async () => {
    await stopContext(ctx);
  });

  it("reflects the changes", async () => {
    const { mock, server } = get();
    const before = await normalized();

    mock.updateIssue(99, 3, {
      title: "Add dark mode (v2)",
      labels: ["type::feature", "impact::medium", "priority::2", "workflow::test", "project::A", "frontend"],
    });
    mock.updateIssue(101, 9, { state: "closed" });
    mock.updateIssue(99, 10, { milestoneId: 5001, assigneeUsername: "bob" });
    const newestInProject99 = Date.parse(mock.issue(99, 10).updatedAt);

    await server.syncFromGitLab();

    const after = await payload();
    expect(issue(after, 99, 3)).toMatchObject({ title: "Add dark mode (v2)", stage: "Testing", is_stale: false });
    expect(issue(after, 101, 9)).toMatchObject({ state: "closed", stage: "Done" });
    expect(issue(after, 99, 10)).toMatchObject({ assignee: "bob", milestone: "v1.0", milestone_id: 5001 });
    expect(((after as Json).issues as Json[]).length).toBe(26);
    const projects = ((after as Json).sync_status as Json).projects as Json[];
    const cursor99 = projects.find((p) => p.project_id === 99)?.last_updated_at;
    expect(Date.parse(String(cursor99))).toBe(newestInProject99);
    expect(JSON.stringify(normalizeDashboard(after))).not.toBe(JSON.stringify(before));
  });

  it("keeps the hierarchy through the delta sync", async () => {
    const body = await payload();
    expect(issue(body, 99, 1)).toMatchObject({ child_ids: [2, 3, 4] });
    expect(issue(body, 99, 3)).toMatchObject({ parent_id: 1 });
  });

  it("leaves the dashboard unchanged after a sync without changes", async () => {
    const before = await normalized();
    await get().server.syncFromGitLab();
    expect(await normalized()).toEqual(before);
  });

  it("serves the changed issue detail", async () => {
    const reply = await get().anon.get("/api/gitlab/projects/99/issues/3", { headers: { "X-GitLab-Token": USER_TOKEN } });
    expect((reply.json as Json).title).toBe("Add dark mode (v2)");
  });
});
