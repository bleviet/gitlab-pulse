import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InsightsStore, migrate } from "../src/index.js";
import type { IssueHistoryEvent, RawIssue, RawLabel, RawMergeRequest, RawMilestone } from "../src/index.js";
import { NodeSqliteDriver } from "../src/drivers/nodeSqlite.js";

function makeIssue(id: number, overrides: Partial<RawIssue> = {}): RawIssue {
  return {
    id,
    iid: id + 100,
    project_id: 1,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-02T00:00:00Z",
    closed_at: null,
    labels: ["type::bug"],
    description: null,
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: null,
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    ...overrides,
  };
}

function makeMergeRequest(id: number, overrides: Partial<RawMergeRequest> = {}): RawMergeRequest {
  return {
    id,
    iid: id + 100,
    project_id: 1,
    title: `MR ${id}`,
    draft: false,
    author: "ann",
    assignees: ["bob"],
    reviewers: ["cy", "di"],
    reference: `g/p1!${id + 100}`,
    web_url: `https://gitlab.example.com/g/p1/-/merge_requests/${id + 100}`,
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: "2025-01-02T00:00:00.000Z",
    issue_ids: [],
    issues_updated_at: null,
    ...overrides,
  };
}

async function openStore(path = ":memory:") {
  const driver = new NodeSqliteDriver(path);
  await migrate(driver);
  return { driver, store: new InsightsStore(driver) };
}

describe("issue history", () => {
  const events: IssueHistoryEvent[] = [
    { kind: "label", action: "add", label: "doing", created_at: "2025-01-02T00:00:00.000Z" },
  ];

  it("lists open issues without a history or with a stale one, newest first, up to the limit", async () => {
    const { store } = await openStore();
    await store.upsertIssues([
      makeIssue(1, { updated_at: "2025-01-01T00:00:00Z" }),
      makeIssue(2, { updated_at: "2025-01-05T00:00:00Z" }),
      makeIssue(3, { updated_at: "2025-01-03T00:00:00Z" }),
      makeIssue(4, { updated_at: "2025-01-04T00:00:00Z" }),
      makeIssue(5, { updated_at: "2025-01-06T00:00:00Z", state: "closed" }),
      makeIssue(6, { updated_at: "2025-01-07T00:00:00Z", project_id: 2 }),
    ]);
    await store.saveIssueHistory(1, "2025-01-01T00:00:00Z", events);
    await store.saveIssueHistory(2, "2025-01-04T00:00:00Z", events);
    await store.saveIssueHistory(3, "2025-01-03T00:00:00Z", null);

    const pending = await store.listIssuesNeedingHistory([1], 10);

    expect(pending).toEqual([
      { id: 2, project_id: 1, iid: 102, updated_at: "2025-01-05T00:00:00Z" },
      { id: 4, project_id: 1, iid: 104, updated_at: "2025-01-04T00:00:00Z" },
    ]);
    expect((await store.listIssuesNeedingHistory([1, 2], 1)).map((i) => i.id)).toEqual([6]);
    expect(await store.listIssuesNeedingHistory([], 10)).toEqual([]);
  });

  it("returns only usable histories: open issues, with events, stored for the current updated_at", async () => {
    const { store } = await openStore();
    await store.upsertIssues([
      makeIssue(1),
      makeIssue(2),
      makeIssue(3),
      makeIssue(4, { state: "closed" }),
    ]);
    await store.saveIssueHistory(1, "2025-01-02T00:00:00Z", events);
    await store.saveIssueHistory(2, "2025-01-01T00:00:00Z", events);
    await store.saveIssueHistory(3, "2025-01-02T00:00:00Z", null);
    await store.saveIssueHistory(4, "2025-01-02T00:00:00Z", events);

    expect(await store.listIssueHistories()).toEqual(new Map([[1, events]]));

    await store.saveIssueHistory(1, "2025-01-02T00:00:00Z", []);
    expect(await store.listIssueHistories()).toEqual(new Map([[1, []]]));
  });

  it("is removed with its issue", async () => {
    const { driver, store } = await openStore();
    await store.upsertIssues([makeIssue(1), makeIssue(2)]);
    await store.saveIssueHistory(1, "2025-01-02T00:00:00Z", events);
    await store.saveIssueHistory(2, "2025-01-02T00:00:00Z", events);

    await store.deleteIssues(1, [1]);

    const rows = await driver.query<{ issue_id: number }>("SELECT issue_id FROM issue_history");
    expect(rows).toEqual([{ issue_id: 2 }]);
  });
});

describe("merge requests", () => {
  it("round-trips a merge request with its lists, and replaces only the given project", async () => {
    const { store } = await openStore();
    const first = makeMergeRequest(1, { draft: true, author: null, web_url: null });
    await store.replaceMergeRequests(1, [first, makeMergeRequest(2)]);
    await store.replaceMergeRequests(2, [makeMergeRequest(3, { project_id: 2 })]);

    await store.replaceMergeRequests(1, [makeMergeRequest(2, { title: "Renamed" })]);

    expect((await store.listMergeRequests()).map((m) => [m.id, m.title])).toEqual([[2, "Renamed"], [3, "MR 3"]]);
    expect((await store.listMergeRequests(1))[0]).toEqual(makeMergeRequest(2, { title: "Renamed" }));
    await store.replaceMergeRequests(1, [first]);
    expect((await store.listMergeRequests(1))[0]).toEqual(first);
  });

  it("keeps the links of a merge request that still exists, whatever the new row says", async () => {
    const { store } = await openStore();
    await store.replaceMergeRequests(1, [makeMergeRequest(1), makeMergeRequest(2)]);
    await store.saveMergeRequestLinks(1, "2025-01-02T00:00:00.000Z", [7, 8]);

    await store.replaceMergeRequests(1, [
      makeMergeRequest(1, { updated_at: "2025-01-03T00:00:00.000Z", issue_ids: [99], issues_updated_at: "2025-01-03T00:00:00.000Z" }),
      makeMergeRequest(3),
    ]);

    const rows = await store.listMergeRequests(1);
    expect(rows.map((m) => [m.id, m.issue_ids, m.issues_updated_at])).toEqual([
      [1, [7, 8], "2025-01-02T00:00:00.000Z"],
      [3, [], null],
    ]);
  });

  it("lists the merge requests whose links are missing or older, newest first, up to the limit", async () => {
    const { store } = await openStore();
    await store.replaceMergeRequests(1, [
      makeMergeRequest(1, { updated_at: "2025-01-01T00:00:00.000Z" }),
      makeMergeRequest(2, { updated_at: "2025-01-05T00:00:00.000Z" }),
      makeMergeRequest(3, { updated_at: "2025-01-03T00:00:00.000Z" }),
      makeMergeRequest(4, { updated_at: "2025-01-04T00:00:00.000Z" }),
    ]);
    await store.replaceMergeRequests(2, [makeMergeRequest(5, { project_id: 2, updated_at: "2025-01-06T00:00:00.000Z" })]);
    await store.saveMergeRequestLinks(1, "2025-01-01T00:00:00.000Z", []);
    await store.saveMergeRequestLinks(2, "2025-01-04T00:00:00.000Z", [1]);
    await store.saveMergeRequestLinks(3, "2025-01-03T00:00:00.000Z", [1]);

    expect(await store.listMergeRequestsNeedingLinks([1], 10)).toEqual([
      { id: 2, project_id: 1, iid: 102, updated_at: "2025-01-05T00:00:00.000Z" },
      { id: 4, project_id: 1, iid: 104, updated_at: "2025-01-04T00:00:00.000Z" },
    ]);
    expect((await store.listMergeRequestsNeedingLinks([1, 2], 1)).map((m) => m.id)).toEqual([5]);
    expect(await store.listMergeRequestsNeedingLinks([], 10)).toEqual([]);
  });

  it("reports the count and the newest update of a project", async () => {
    const { store } = await openStore();
    expect(await store.mergeRequestState(1)).toEqual({ count: 0, newest_updated_at: null });

    await store.replaceMergeRequests(1, [
      makeMergeRequest(1, { updated_at: "2025-01-01T00:00:00.000Z" }),
      makeMergeRequest(2, { updated_at: "2025-01-05T00:00:00.000Z" }),
    ]);

    expect(await store.mergeRequestState(1)).toEqual({ count: 2, newest_updated_at: "2025-01-05T00:00:00.000Z" });
    expect(await store.mergeRequestState(2)).toEqual({ count: 0, newest_updated_at: null });
  });
});

describe("migrate", () => {
  it("is idempotent and records the schema version", async () => {
    const { driver } = await openStore();
    await migrate(driver);
    const rows = await driver.query<{ value: string }>(
      "SELECT value FROM schema_meta WHERE key = 'schema_version'",
    );
    expect(rows).toEqual([{ value: "1" }]);
  });
});

describe("InsightsStore", () => {
  let store: InsightsStore;

  beforeEach(async () => {
    ({ store } = await openStore());
  });

  it("round-trips issues and upserts idempotently by id", async () => {
    const issue = makeIssue(10, { labels: ["a", "b"], description: "body", assignee: "bob" });
    await store.upsertIssues([issue]);
    await store.upsertIssues([issue]);
    expect(await store.listIssues(1)).toEqual([issue]);

    await store.upsertIssues([{ ...issue, title: "Renamed", state: "closed" }]);
    const rows = await store.listIssues(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Renamed", state: "closed" });
  });

  it("derives child_ids (project-scoped IIDs) from parent_id, sorted ascending", async () => {
    await store.upsertIssues([
      makeIssue(1),
      makeIssue(5, { parent_id: 101 }),
      makeIssue(3, { parent_id: 101 }),
      makeIssue(4, { project_id: 2, iid: 1, parent_id: 101 }),
      makeIssue(2),
      makeIssue(6, { project_id: 2, iid: 101 }),
      makeIssue(7, { project_id: 2, iid: 107, parent_id: 101 }),
    ]);
    const project1 = await store.listIssues(1);
    expect(project1.find((i) => i.id === 1)?.child_ids).toEqual([103, 105]);
    expect(project1.find((i) => i.id === 2)?.child_ids).toEqual([]);
    expect(project1.find((i) => i.id === 3)?.child_ids).toEqual([]);
    const all = await store.listIssues();
    expect(all.map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(all.find((i) => i.id === 1)?.child_ids).toEqual([103, 105]);
    expect(all.find((i) => i.id === 6)?.child_ids).toEqual([1, 107]);
    expect((await store.listIssues(2)).find((i) => i.id === 6)?.child_ids).toEqual([1, 107]);
  });

  it("drops a child link when the child is re-parented", async () => {
    await store.upsertIssues([makeIssue(1), makeIssue(2, { parent_id: 101 })]);
    await store.upsertIssues([makeIssue(2, { parent_id: null })]);
    expect((await store.listIssues(1)).find((i) => i.id === 1)?.child_ids).toEqual([]);
  });

  it("replaces a row that has a new id but an existing (project_id, iid)", async () => {
    await store.upsertIssues([makeIssue(1, { title: "old" })]);
    await store.commitIssuePage(1, [makeIssue(9, { iid: 101, title: "new" })], "2025-01-05T00:00:00Z");
    expect((await store.listIssues(1)).map((i) => [i.id, i.title])).toEqual([[9, "new"]]);
    const project = await store.getProject(1);
    expect(project?.issue_count).toBe(1);
    expect(project?.last_issue_updated_at).toBe("2025-01-05T00:00:00Z");
  });

  it("refreshes issue_count of the project a row moved out of", async () => {
    await store.upsertIssues([makeIssue(1), makeIssue(2)]);
    expect((await store.getProject(1))?.issue_count).toBe(2);
    await store.upsertIssues([makeIssue(2, { project_id: 2, iid: 5 })]);
    expect((await store.getProject(1))?.issue_count).toBe(1);
    expect((await store.getProject(2))?.issue_count).toBe(1);
  });

  it("keeps issue_count equal to the stored row count", async () => {
    await store.upsertIssues([makeIssue(1), makeIssue(2), makeIssue(3, { project_id: 2, iid: 1 })]);
    expect((await store.getProject(1))?.issue_count).toBe(2);
    expect((await store.getProject(2))?.issue_count).toBe(1);
    await store.upsertIssues([makeIssue(2, { title: "again" })]);
    expect((await store.getProject(1))?.issue_count).toBe(2);
    await store.deleteIssues(1, [1, 99]);
    expect((await store.getProject(1))?.issue_count).toBe(1);
    expect((await store.listIssues(1)).map((i) => i.id)).toEqual([2]);
  });

  it("deleteIssues only removes ids belonging to the project", async () => {
    await store.upsertIssues([makeIssue(1), makeIssue(2, { project_id: 2, iid: 1 })]);
    await store.deleteIssues(1, [1, 2]);
    expect((await store.listIssues()).map((i) => i.id)).toEqual([2]);
  });

  it("lists project rows by id and reports whether a project has issues", async () => {
    expect(await store.listProjects()).toEqual([]);
    await store.upsertIssues([makeIssue(1, { project_id: 5 })]);
    await store.upsertProject(2, { name: "Two" });

    const projects = await store.listProjects();
    expect(projects.map((p) => p.id)).toEqual([2, 5]);
    expect(projects[0]).toMatchObject({ name: "Two", issue_count: 0 });
    expect(projects[1]).toMatchObject({ id: 5, issue_count: 1 });
    expect(await store.hasIssues(5)).toBe(true);
    expect(await store.hasIssues(2)).toBe(false);
    expect(await store.hasIssues(99)).toBe(false);
  });

  it("creates and patches project rows without clobbering other fields", async () => {
    expect(await store.getProject(7)).toBeNull();
    await store.upsertProject(7, { path_with_namespace: "g/p", name: "P", labels_etag: "e1" });
    await store.upsertProject(7, {
      last_sync_at: "2025-02-01T00:00:00Z",
      last_reconciled_at: "2025-02-01T00:00:00Z",
      milestones_etag: "m1",
      last_delta_count: 4,
      last_error: "403",
    });
    expect(await store.getProject(7)).toEqual({
      id: 7,
      path_with_namespace: "g/p",
      name: "P",
      last_issue_updated_at: null,
      last_sync_at: "2025-02-01T00:00:00Z",
      last_reconciled_at: "2025-02-01T00:00:00Z",
      labels_etag: "e1",
      milestones_etag: "m1",
      issue_count: 0,
      last_delta_count: 4,
      last_error: "403",
    });
    await store.upsertProject(7, { last_error: null });
    expect((await store.getProject(7))?.last_error).toBeNull();
    expect((await store.getProject(7))?.name).toBe("P");
  });

  it("commits a page and advances the cursor together", async () => {
    await store.commitIssuePage(1, [makeIssue(1), makeIssue(2)], "2025-01-02T00:00:00Z");
    const project = await store.getProject(1);
    expect(project?.last_issue_updated_at).toBe("2025-01-02T00:00:00Z");
    expect(project?.issue_count).toBe(2);
    expect(await store.listIssues(1)).toHaveLength(2);
  });

  it("leaves rows and cursor untouched when a page fails midway", async () => {
    await store.commitIssuePage(1, [makeIssue(1)], "2025-01-02T00:00:00Z");
    const bad = { ...makeIssue(3), state: "bogus" } as unknown as RawIssue;
    await expect(
      store.commitIssuePage(
        1,
        [makeIssue(2), makeIssue(1, { title: "changed" }), bad],
        "2025-01-09T00:00:00Z",
      ),
    ).rejects.toThrow();
    const rows = await store.listIssues(1);
    expect(rows.map((i) => [i.id, i.title])).toEqual([[1, "Issue 1"]]);
    const project = await store.getProject(1);
    expect(project?.last_issue_updated_at).toBe("2025-01-02T00:00:00Z");
    expect(project?.issue_count).toBe(1);
  });

  it("does not create a project row for a failed first page", async () => {
    const bad = { ...makeIssue(3), state: "bogus" } as unknown as RawIssue;
    await expect(store.commitIssuePage(1, [bad], "2025-01-09T00:00:00Z")).rejects.toThrow();
    expect(await store.getProject(1)).toBeNull();
  });

  it("replaces labels per project", async () => {
    const label = (id: number, name: string, project_id: number): RawLabel => ({
      id,
      name,
      color: "#FF0000",
      description: null,
      project_id,
      text_color: null,
    });
    await store.replaceLabels(1, [label(1, "a", 1), label(2, "b", 1)]);
    await store.replaceLabels(2, [label(3, "c", 2)]);
    await store.replaceLabels(1, [{ ...label(4, "d", 1), description: "desc", text_color: "#000000" }]);
    expect(await store.listLabels(1)).toEqual([
      { id: 4, name: "d", color: "#FF0000", description: "desc", project_id: 1, text_color: "#000000" },
    ]);
    const all = await store.listLabels();
    expect(all.map((l) => l.name)).toEqual(["d", "c"]);
    expect(all[1]?.text_color).toBe("#FFFFFF");
  });

  it("replaces milestones per project and keeps all fields", async () => {
    const milestone = (id: number, project_id: number): RawMilestone => ({
      id,
      iid: id,
      project_id,
      title: `M${id}`,
      description: "d",
      state: "active",
      due_date: "2025-03-01T00:00:00Z",
      start_date: null,
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-02T00:00:00Z",
      web_url: "https://example.test/m",
    });
    await store.replaceMilestones(1, [milestone(1, 1), milestone(2, 1)]);
    await store.replaceMilestones(2, [milestone(3, 2)]);
    await store.replaceMilestones(1, [milestone(4, 1)]);
    expect(await store.listMilestones(1)).toEqual([milestone(4, 1)]);
    expect((await store.listMilestones()).map((m) => m.id)).toEqual([3, 4]);
  });

  it("stores and overwrites the issue details cache", async () => {
    expect(await store.getIssueDetails(1, 5)).toBeNull();
    const row = { project_id: 1, iid: 5, payload_json: '{"a":1}', fetched_at: "2025-01-01T00:00:00Z" };
    await store.putIssueDetails(row);
    expect(await store.getIssueDetails(1, 5)).toEqual(row);
    await store.putIssueDetails({ ...row, payload_json: '{"a":2}', fetched_at: "2025-01-02T00:00:00Z" });
    expect(await store.getIssueDetails(1, 5)).toEqual({
      ...row,
      payload_json: '{"a":2}',
      fetched_at: "2025-01-02T00:00:00Z",
    });
  });
});

describe("InsightsStore restart persistence", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "insights-core-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps cursors, issues, and cache after reopening the file", async () => {
    const path = join(dir, "insights.db");
    const first = await openStore(path);
    await first.store.commitIssuePage(1, [makeIssue(1), makeIssue(2, { parent_id: 101 })], "2025-01-02T00:00:00Z");
    await first.store.upsertProject(1, { last_sync_at: "2025-01-03T00:00:00Z", labels_etag: "e" });
    await first.store.putIssueDetails({ project_id: 1, iid: 1, payload_json: "{}", fetched_at: "2025-01-03T00:00:00Z" });
    first.driver.close();

    const second = await openStore(path);
    const project = await second.store.getProject(1);
    expect(project).toMatchObject({
      last_issue_updated_at: "2025-01-02T00:00:00Z",
      last_sync_at: "2025-01-03T00:00:00Z",
      labels_etag: "e",
      issue_count: 2,
    });
    expect((await second.store.listIssues(1)).find((i) => i.id === 1)?.child_ids).toEqual([102]);
    expect(await second.store.getIssueDetails(1, 1)).not.toBeNull();
    second.driver.close();
  });
});
