import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GitLabApiError,
  GitLabClient,
  GitLabRejectionError,
  ConfidentialIssueError,
  ISSUE_CHANGED_MESSAGE,
  ISSUE_FIELD_CHANGED_MESSAGE,
  IssueChangedError,
  IssueFieldConflictError,
  parseRestIssue,
} from "../../src/gitlab/client.js";
import type { HttpFetcher } from "../../src/adapters.js";
import type { RawMergeRequest } from "../../src/types.js";
import { BASE_URL, MockGitLab, restIssue } from "./mockGitLab.js";

function makeClient(gitlab: MockGitLab, sleep = vi.fn(async () => {})) {
  const client = new GitLabClient({ baseUrl: `${BASE_URL}/`, token: "tok", fetch: gitlab.fetch, sleep });
  return { client, sleep };
}

async function collect<T>(pages: AsyncIterable<T[]>): Promise<T[][]> {
  const out: T[][] = [];
  for await (const page of pages) out.push(page);
  return out;
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("REST issue mapping (RestClient._issue_to_dict + RawIssue)", () => {
  it("maps assignee, milestone fields, labels and normalizes timestamps to UTC ISO", () => {
    const rest = restIssue(7, 12, "2025-03-04T10:20:30.123+02:00", {
      description: "body",
      state: "closed",
      created_at: "2025-01-01T00:00:00Z",
      closed_at: "2025-03-04T10:00:00",
      labels: ["type::bug", "prio::1"],
      assignee: { username: "alice" },
      milestone: { id: 55, title: "v1", due_date: "2025-06-30", start_date: null },
    });

    expect(parseRestIssue(rest)).toEqual({
      id: 7012,
      iid: 12,
      project_id: 7,
      title: "Issue 12",
      description: "body",
      state: "closed",
      created_at: "2025-01-01T00:00:00.000Z",
      updated_at: "2025-03-04T08:20:30.123Z",
      closed_at: "2025-03-04T10:00:00.000Z",
      labels: ["type::bug", "prio::1"],
      work_item_type: "ISSUE",
      parent_id: null,
      child_ids: [],
      web_url: "https://gitlab.example.com/g/p7/-/issues/12",
      assignee: "alice",
      milestone: "v1",
      milestone_id: 55,
      milestone_due_date: "2025-06-30T00:00:00.000Z",
      milestone_start_date: null,
    });
  });

  it("uses null/empty defaults when assignee, milestone and labels are absent", () => {
    const { labels, ...rest } = restIssue(7, 1, "2025-01-02T00:00:00Z");
    void labels;
    const issue = parseRestIssue({ ...rest, assignee: null, milestone: null });
    expect(issue).toMatchObject({
      assignee: null,
      milestone: null,
      milestone_id: null,
      milestone_due_date: null,
      labels: [],
    });
  });

  it("skips invalid rows with a warning and keeps the valid ones", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [
      restIssue(7, 1, "2025-01-02T00:00:00Z"),
      restIssue(7, 2, "2025-01-03T00:00:00Z", { state: "merged" }),
      { ...restIssue(7, 3, "2025-01-04T00:00:00Z"), title: null },
      restIssue(7, 4, "2025-01-05T00:00:00Z", { created_at: "not a date" }),
    ]);
    const { client } = makeClient(gitlab);

    const pages = await collect(client.listIssuePages(7));

    expect(pages.flat().map((i) => i.iid)).toEqual([1]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[0]?.[0])).toContain("Validation error for issue 7002");
  });
});

describe("issue pagination", () => {
  it("requests state=all, per_page=100, ascending updated_at and follows X-Next-Page", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [1, 2, 3].map((n) => restIssue(7, n, `2025-01-0${n}T00:00:00Z`)), { pageSize: 2 });
    const { client } = makeClient(gitlab);

    const pages = await collect(client.listIssuePages(7, "2025-01-01T00:00:00.000Z"));

    expect(pages.map((p) => p.length)).toEqual([2, 1]);
    const requests = gitlab.issueListRequests(7);
    expect(requests.map((r) => r.params.get("page"))).toEqual(["1", "2"]);
    const first = requests[0]?.params;
    expect(Object.fromEntries(first ?? [])).toMatchObject({
      state: "all",
      per_page: "100",
      order_by: "updated_at",
      sort: "asc",
      updated_after: "2025-01-01T00:00:00.000Z",
    });
    expect(requests[0]?.headers.Authorization).toBe("Bearer tok");
  });

  it("omits updated_after without a cursor", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, []);
    const { client } = makeClient(gitlab);
    await collect(client.listIssuePages(7));
    expect(gitlab.issueListRequests(7)[0]?.params.has("updated_after")).toBe(false);
  });
});

describe("labels and milestones with ETag", () => {
  it("returns items and the ETag, then not-modified for If-None-Match", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [], {
      labels: [{ id: 1, name: "bug", color: "#f00", description: null }],
      labelsEtag: 'W/"abc"',
      milestones: [
        {
          id: 9,
          iid: 1,
          title: "v1",
          description: null,
          state: "active",
          due_date: "2025-06-30",
          start_date: null,
          created_at: "2025-01-01T00:00:00Z",
          updated_at: "2025-01-02T00:00:00Z",
          web_url: null,
        },
      ],
      milestonesEtag: 'W/"m1"',
    });
    const { client } = makeClient(gitlab);

    const labels = await client.listLabels(7, null);
    expect(labels).toEqual({
      status: "ok",
      etag: 'W/"abc"',
      items: [{ id: 1, name: "bug", color: "#f00", description: null, project_id: 7, text_color: "#FFFFFF" }],
    });
    expect(await client.listLabels(7, 'W/"abc"')).toEqual({ status: "not-modified" });
    expect(gitlab.requestsTo(/labels$/)[1]?.headers["If-None-Match"]).toBe('W/"abc"');

    const milestones = await client.listMilestones(7);
    expect(milestones.status === "ok" && milestones.items[0]).toMatchObject({
      project_id: 7,
      due_date: "2025-06-30T00:00:00.000Z",
      created_at: "2025-01-01T00:00:00.000Z",
    });
    expect(await client.listMilestones(7, 'W/"m1"')).toEqual({ status: "not-modified" });
  });

  it("returns a null ETag when the list spans several pages", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [], {
      labels: Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `l${i}`, color: "#000", description: null })),
      labelsEtag: 'W/"big"',
    });
    const { client } = makeClient(gitlab);

    const result = await client.listLabels(7, null);

    expect(result.status === "ok" && [result.etag, result.items.length]).toEqual([null, 150]);
  });

  it("sends no If-None-Match header without a stored ETag", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, []);
    const { client } = makeClient(gitlab);
    await client.listLabels(7, null);
    expect(gitlab.requestsTo(/labels$/)[0]?.headers["If-None-Match"]).toBeUndefined();
  });
});

describe("request cancellation", () => {
  it("passes the caller's AbortSignal to fetch", async () => {
    const seen: AbortSignal[] = [];
    const fetcher = async (_url: string, init?: RequestInit) => {
      if (init?.signal) seen.push(init.signal);
      return Response.json([]);
    };
    const base = new GitLabClient({ baseUrl: BASE_URL, token: "t", fetch: fetcher });
    const controller = new AbortController();

    await collect(base.withSignal(controller.signal).listIssuePages(7));
    expect(seen[0]?.aborted).toBe(false);
    controller.abort();

    expect(seen[0]?.aborted).toBe(true);
  });
});

describe("GraphQL hierarchy", () => {
  it("queries in batches of 100 IIDs and keys results by IID (parent/child IIDs)", async () => {
    const gitlab = new MockGitLab();
    const project = gitlab.addProject(7, []);
    project.hierarchy.set(5, { type: "Task", parentIid: 2, childIids: [] });
    project.hierarchy.set(2, { type: "Issue", parentIid: null, childIids: [5, 6] });
    const { client } = makeClient(gitlab);
    const iids = Array.from({ length: 250 }, (_, i) => i + 1);

    const result = await client.fetchHierarchy("g/p7", iids);

    const calls = gitlab.graphqlRequests("GetWorkItems");
    expect(calls.map((c) => (c.body?.variables?.iids as string[]).length)).toEqual([100, 100, 50]);
    expect(calls[0]?.body?.variables?.fullPath).toBe("g/p7");
    expect(result.get(5)).toEqual({ work_item_type: "Task", parent_id: 2, child_ids: [] });
    expect(result.get(2)).toEqual({ work_item_type: "Issue", parent_id: null, child_ids: [5, 6] });
    expect(result.size).toBe(2);
  });

  it("makes no request for an empty IID list", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    expect((await client.fetchHierarchy("g/p7", [])).size).toBe(0);
    expect(gitlab.requests).toHaveLength(0);
  });

  it("throws on HTTP and network failures so the caller does not store partial hierarchy", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    gitlab.override = () => new Response("nope", { status: 500 });
    await expect(client.fetchHierarchy("g/p7", [1])).rejects.toMatchObject({ status: 500 });

    const down = new GitLabClient({
      baseUrl: BASE_URL,
      token: "t",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(down.fetchHierarchy("g/p7", [1])).rejects.toMatchObject({ status: 502 });
  });

  it("treats a GraphQL response with errors as no hierarchy and logs a warning", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    gitlab.override = () => Response.json({ errors: [{ message: "Field 'workItems' doesn't exist" }] });

    expect((await client.fetchHierarchy("g/p7", [1])).size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("Tier 0 pre-flight and Tier 2 id listing", () => {
  it("returns the latest updatedAt per path, null for empty projects, nothing for unknown ones", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(1, [restIssue(1, 1, "2025-01-02T10:00:00.500Z"), restIssue(1, 2, "2025-01-05T08:00:00.000Z")]);
    gitlab.addProject(2, []);
    const { client } = makeClient(gitlab);

    const latest = await client.latestIssueUpdates(["g/p1", "g/p2", "g/missing"]);

    expect(Object.fromEntries(latest)).toEqual({ "g/p1": "2025-01-05T08:00:00.000Z", "g/p2": null });
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(1);
  });

  it("lists id, iid and updatedAt of every issue across GraphQL pages without fetching issue bodies", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [1, 2, 3].map((n) => restIssue(7, n, `2025-01-01T10:0${n}:00.000Z`)));
    const { client } = makeClient(gitlab);

    expect(await client.listIssueSweep("g/p7")).toEqual([
      { id: 7001, iid: 1, updated_at: "2025-01-01T10:01:00.000Z" },
      { id: 7002, iid: 2, updated_at: "2025-01-01T10:02:00.000Z" },
      { id: 7003, iid: 3, updated_at: "2025-01-01T10:03:00.000Z" },
    ]);
    expect(gitlab.graphqlRequests("IssueSweep")).toHaveLength(2);
    expect(gitlab.issueListRequests()).toHaveLength(0);
  });

  it("raises 404 for an unknown project instead of returning an empty list", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    await expect(client.listIssueSweep("g/missing")).rejects.toMatchObject({ status: 404 });
  });

  it("throws when a later sweep page fails, never returning a partial list", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [1, 2, 3].map((n) => restIssue(7, n, "2025-01-01T00:00:00Z")));
    gitlab.override = (r) => (r.body?.variables?.after ? new Response("", { status: 500 }) : undefined);
    const { client } = makeClient(gitlab);
    await expect(client.listIssueSweep("g/p7")).rejects.toMatchObject({ status: 500 });
  });

  it.each([
    ["missing pageInfo", { nodes: [] }],
    ["non-boolean hasNextPage", { nodes: [], pageInfo: { endCursor: "x" } }],
    ["a node with a foreign gid", { nodes: [{ id: "gid://gitlab/Project/5", iid: "1", updatedAt: "2025-01-01T00:00:00Z" }], pageInfo: { hasNextPage: false } }],
    ["a node without iid", { nodes: [{ id: "gid://gitlab/Issue/5", updatedAt: "2025-01-01T00:00:00Z" }], pageInfo: { hasNextPage: false } }],
  ])("throws a shape error for %s", async (_name, issues) => {
    const gitlab = new MockGitLab();
    gitlab.override = () => Response.json({ data: { project: { issues } } });
    const { client } = makeClient(gitlab);
    await expect(client.listIssueSweep("g/p7")).rejects.toMatchObject({ status: 502, detail: "Unexpected response shape." });
  });

  it("fetches issues by iids[] in batches of 100", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, Array.from({ length: 150 }, (_, i) => restIssue(7, i + 1, "2025-01-01T00:00:00Z")));
    const { client } = makeClient(gitlab);

    const issues = await client.listIssuesByIids(7, Array.from({ length: 150 }, (_, i) => i + 1));

    expect(issues).toHaveLength(150);
    const calls = gitlab.issueListRequests(7);
    expect(calls.map((c) => c.params.getAll("iids[]").length)).toEqual([100, 50]);
  });
});

describe("429 handling", () => {
  it("waits Retry-After seconds and retries until the request succeeds", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [restIssue(7, 1, "2025-01-01T00:00:00Z")]);
    gitlab.rateLimit = { count: 2, retryAfter: "3" };
    const { client, sleep } = makeClient(gitlab);

    const pages = await collect(client.listIssuePages(7));

    expect(pages.flat()).toHaveLength(1);
    expect(sleep.mock.calls).toEqual([[3000], [3000]]);
    expect(gitlab.issueListRequests(7)).toHaveLength(3);
  });

  it("caps the delay, falls back to backoff without a header, and gives up after 3 retries", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, []);
    gitlab.rateLimit = { count: 99, retryAfter: null };
    const { client, sleep } = makeClient(gitlab);

    await expect(collect(client.listIssuePages(7))).rejects.toMatchObject({ status: 429 });
    expect(sleep.mock.calls).toEqual([[1000], [2000], [4000]]);
    expect(gitlab.requests).toHaveLength(4);

    gitlab.requests.length = 0;
    sleep.mockClear();
    gitlab.rateLimit = { count: 1, retryAfter: "86400" };
    await collect(client.listIssuePages(7));
    expect(sleep.mock.calls).toEqual([[60_000]]);
  });
});

describe("listIssueHistory", () => {
  const labelEvent = (id: number, action: string, label: { name: string } | null, created_at: string) => ({
    id,
    action,
    label,
    created_at,
  });

  it("reads every page of both event lists, not only the first three", async () => {
    const gitlab = new MockGitLab();
    const project = gitlab.addProject(7, [restIssue(7, 1, "2025-01-01T00:00:00Z")], { eventsPageSize: 2 });
    project.labelEvents.set(
      1,
      Array.from({ length: 9 }, (_, i) =>
        labelEvent(i + 1, i % 2 === 0 ? "add" : "remove", { name: `l${i}` }, `2025-01-0${i + 1}T00:00:00.000Z`),
      ),
    );
    project.stateEvents.set(1, [
      { id: 1, state: "closed", created_at: "2025-01-10T00:00:00Z" },
      { id: 2, state: "reopened", created_at: "2025-01-11T00:00:00Z" },
      { id: 3, state: "closed", created_at: "2025-01-12T00:00:00Z" },
      { id: 4, state: "reopened", created_at: "2025-01-13T00:00:00+02:00" },
    ]);
    const { client } = makeClient(gitlab);

    const events = await client.listIssueHistory(7, 1);

    expect(events.filter((e) => e.kind === "label")).toHaveLength(9);
    expect(events).toContainEqual({
      kind: "label",
      action: "add",
      label: "l8",
      created_at: "2025-01-09T00:00:00.000Z",
    });
    expect(events.filter((e) => e.kind === "reopened").map((e) => e.created_at)).toEqual([
      "2025-01-11T00:00:00.000Z",
      "2025-01-12T22:00:00.000Z",
    ]);
    expect(gitlab.requestsTo(/resource_label_events$/)).toHaveLength(5);
  });

  it("skips events of a deleted label", async () => {
    const gitlab = new MockGitLab();
    const project = gitlab.addProject(7, [restIssue(7, 1, "2025-01-01T00:00:00Z")]);
    project.labelEvents.set(1, [
      labelEvent(1, "add", null, "2025-01-01T00:00:00Z"),
      labelEvent(2, "add", { name: "doing" }, "2025-01-02T00:00:00Z"),
    ]);
    const { client } = makeClient(gitlab);

    expect(await client.listIssueHistory(7, 1)).toEqual([
      { kind: "label", action: "add", label: "doing", created_at: "2025-01-02T00:00:00.000Z" },
    ]);
  });

  it("retries on 429 and throws 404 for an unknown issue", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [restIssue(7, 1, "2025-01-01T00:00:00Z")]);
    gitlab.rateLimit = { count: 1, retryAfter: "2" };
    const { client, sleep } = makeClient(gitlab);

    expect(await client.listIssueHistory(7, 1)).toEqual([]);
    expect(sleep.mock.calls).toEqual([[2000]]);
    await expect(client.listIssueHistory(7, 99)).rejects.toMatchObject({ status: 404 });
  });
});

describe("live issue operations", () => {
  it("does not retry 429 for drawer operations ", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, []);
    const { client, sleep } = makeClient(gitlab);
    const fetchDetail = () => client.fetchIssueDetail(7, 1, { includeInternalNotes: false });
    const listMilestones = () => client.listIssueMilestones(7);
    const operations: Array<() => Promise<unknown>> = [
      () => client.getCurrentUser(),
      () => client.checkProjectAccess(7),
      fetchDetail,
      () => client.listProjectLabels(7),
      () => client.downloadUpload(7, "abc", "a.png"),
      () => client.addNote(7, 1, "x"),
      () => client.replyToNote(7, 1, "c".repeat(40), "x"),
      () => client.updateNote(7, 1, 3, "x"),
      () => client.deleteNote(7, 1, 3),
      () => client.fetchIssueNotesBefore(7, 1, "c", { includeInternalNotes: false }),
      () => client.updateLabels(7, 1, ["a"], []),
      () => client.getIssueEditState(7, 1),
      () => client.listProjectMembers(7, "a"),
      listMilestones,
      () => client.updateAssignees(7, 1, [1]),
      () => client.updateMilestone(7, 1, 2),
      () => client.updateState(7, 1, "close"),
      () => client.updateDueDate(7, 1, "2025-01-01"),
      () => client.updateWeight(7, 1, 3),
      () => client.addIssueLink(7, 1, 7, 2, "relates_to"),
      () => client.removeIssueLink(7, 1, 4),
      () => client.addChildItem(7, 1, 2),
      () => client.removeChildItem(7, 2),
      () => client.createChildTask(7, 1, "T"),
      () => client.updateDescription(7, 1, "x", "2025-01-01T00:00:00Z"),
      () => client.renderMarkdown(7, "x"),
    ];
    for (const operation of operations) {
      gitlab.requests.length = 0;
      gitlab.rateLimit = { count: 5, retryAfter: "1" };
      await expect(operation()).rejects.toMatchObject({ status: 429 });
      expect(gitlab.requests).toHaveLength(operation === fetchDetail ? 6 : operation === listMilestones ? 2 : 1);
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  it("returns the current user with an absolute avatar URL", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) =>
      r.path === "/api/v4/user"
        ? Response.json({ name: "", username: "bob", avatar_url: "/uploads/bob.png", web_url: "https://x/bob" })
        : undefined;
    const { client } = makeClient(gitlab);

    expect(await client.getCurrentUser()).toEqual({
      name: "bob",
      username: "bob",
      avatar_url: `${BASE_URL}/uploads/bob.png`,
      web_url: "https://x/bob",
    });
  });

  describe("tokenScopes", () => {
    const SELF = "/api/v4/personal_access_tokens/self";
    const scopesFor = async (reply: () => Response): Promise<string[] | null> => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) => (r.path === SELF ? reply() : undefined);
      return makeClient(gitlab).client.tokenScopes();
    };

    it("returns the scopes GitLab reports", async () => {
      expect(await scopesFor(() => Response.json({ id: 1, scopes: ["read_api", "read_user"] }))).toEqual([
        "read_api",
        "read_user",
      ]);
    });

    it("returns null when GitLab does not describe the token", async () => {
      for (const status of [401, 403, 404]) {
        expect(await scopesFor(() => Response.json({ message: "x" }, { status }))).toBeNull();
      }
    });

    it("returns null when the request itself fails", async () => {
      const down = new GitLabClient({
        baseUrl: BASE_URL,
        token: "t",
        fetch: async () => {
          throw new TypeError("fetch failed");
        },
      });
      expect(await down.tokenScopes()).toBeNull();
    });

    it("returns null for a malformed body", async () => {
      expect(await scopesFor(() => new Response("<html>", { status: 200 }))).toBeNull();
      expect(await scopesFor(() => Response.json(["api"]))).toBeNull();
      expect(await scopesFor(() => Response.json({ scopes: "api" }))).toBeNull();
      expect(await scopesFor(() => Response.json({ scopes: ["api", 1] }))).toBeNull();
    });
  });

  it("maps GitLab errors to GitLabApiError with the response status and message", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => (r.path === "/api/v4/user" ? Response.json({ message: "401 Unauthorized" }, { status: 401 }) : undefined);
    const { client } = makeClient(gitlab);

    const error = await client.getCurrentUser().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitLabApiError);
    expect(error).toMatchObject({ status: 401, detail: "401 Unauthorized" });
  });

  it("maps network failures and invalid JSON to status 502", async () => {
    const down = new GitLabClient({
      baseUrl: BASE_URL,
      token: "t",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(down.getCurrentUser()).rejects.toMatchObject({ status: 502, detail: "Request failed: TypeError" });

    const gitlab = new MockGitLab();
    gitlab.override = () => new Response("<html>", { status: 200 });
    await expect(makeClient(gitlab).client.getCurrentUser()).rejects.toMatchObject({
      status: 502,
      detail: "Invalid JSON response.",
    });
  });

  const DISCUSSION = "a".repeat(40);
  const gqlNote = (n: number, createdAt: string, overrides: Record<string, unknown> = {}) => ({
    id: `gid://gitlab/Note/${n}`,
    body: `raw ${n}`,
    bodyHtml: `html ${n}`,
    system: false,
    internal: false,
    createdAt,
    discussion: { id: `gid://gitlab/Discussion/${DISCUSSION}` },
    userPermissions: { adminNote: true },
    author: null,
    ...overrides,
  });

  const detailPayload = (overrides: Record<string, unknown> = {}) => ({
    data: {
      projects: {
        nodes: [
          {
            issue: {
              iid: "12",
              title: "T",
              state: "opened",
              webUrl: "https://x/12",
              confidential: false,
              descriptionHtml: "<p>hi</p>",
              createdAt: "2025-01-01T00:00:00Z",
              updatedAt: "2025-01-02T00:00:00Z",
              closedAt: null,
              author: { name: "A", username: "a", avatarUrl: "/a.png", webUrl: "https://x/a" },
              assignees: { nodes: [] },
              labels: { nodes: [{ title: "bug", color: "#f00", textColor: "#fff" }] },
              milestone: { title: "v1", dueDate: "2025-06-30" },
              notes: {
                pageInfo: { hasPreviousPage: true, startCursor: "cursor-2" },
                nodes: [
                  gqlNote(2, "2025-01-03T00:00:00Z", { bodyHtml: "second" }),
                  gqlNote(3, "2025-01-04T00:00:00Z", { bodyHtml: "secret", internal: true }),
                  gqlNote(1, "2025-01-02T00:00:00Z", { bodyHtml: null, system: true }),
                ],
              },
              ...overrides,
            },
          },
        ],
      },
    },
  });

  it("parses issue detail, sorting notes and hiding internal notes unless requested", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => {
      if (r.path === "/api/graphql") return Response.json(detailPayload());
      if (r.path === "/api/v4/projects/7/issues/12/links") {
        return Response.json([
          {
            id: 90,
            iid: 3,
            project_id: 8,
            title: "Blocker",
            state: "closed",
            web_url: "https://gitlab.example.com/g/p/-/issues/3",
            references: { full: "g/p#3" },
            issue_link_id: 5,
            link_type: "is_blocked_by",
            assignees: [{ name: "Bob Example", username: "bob", id: 3 }, { username: "x" }],
            assignee: { name: "Bob Example", username: "bob", id: 3 },
          },
          { id: 91, iid: 4, project_id: 7, title: "Related", state: "opened", issue_link_id: 6, link_type: "relates_to", assignees: [{ id: 1 }] },
          { id: 92, iid: 5, project_id: 7, title: "Nameless", state: "opened", issue_link_id: 7, link_type: "relates_to", assignees: [{ username: "dana" }] },
          { id: 93, iid: 6, project_id: 7, title: "Single", state: "opened", issue_link_id: 8, link_type: "relates_to", assignee: { name: "Eve Ex", username: "eve" } },
        ]);
      }
      return undefined;
    };
    const { client } = makeClient(gitlab);

    const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

    expect(gitlab.requests[0]?.body?.variables).toEqual({ ids: ["gid://gitlab/Project/7"], iid: "12" });
    expect(detail.linked_items).toEqual([
      {
        issue_link_id: 5,
        project_id: 8,
        iid: 3,
        title: "Blocker",
        state: "closed",
        web_url: "https://gitlab.example.com/g/p/-/issues/3",
        reference: "g/p#3",
        link_type: "is_blocked_by",
        assignee: { name: "Bob Example", username: "bob" },
      },
      {
        issue_link_id: 6,
        project_id: 7,
        iid: 4,
        title: "Related",
        state: "opened",
        web_url: null,
        reference: "#4",
        link_type: "relates_to",
        assignee: null,
      },
      expect.objectContaining({ issue_link_id: 7, assignee: { name: "dana", username: "dana" } }),
      expect.objectContaining({ issue_link_id: 8, assignee: { name: "Eve Ex", username: "eve" } }),
    ]);
    expect(detail).toMatchObject({
      project_id: 7,
      iid: 12,
      description_html: "<p>hi</p>",
      labels: [{ name: "bug", color: "#f00", text_color: "#fff" }],
      milestone: "v1",
      milestone_due_date: "2025-06-30",
      notes_truncated: true,
      author: { name: "A", avatar_url: `${BASE_URL}/a.png` },
    });
    expect(detail.notes_cursor).toBe("cursor-2");
    expect(detail.notes.map((n) => [n.id, n.body_html])).toEqual([
      ["gid://gitlab/Note/1", ""],
      ["gid://gitlab/Note/2", "second"],
    ]);

    const withInternal = await client.fetchIssueDetail(7, 12, { includeInternalNotes: true });
    expect(withInternal.notes.map((n) => n.note_id)).toEqual([1, 2, 3]);
  });

  it("reads each note's REST ids, raw Markdown and edit permission, and asks GraphQL for them", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) =>
      r.path === "/api/graphql"
        ? Response.json(
            detailPayload({
              notes: {
                pageInfo: { hasPreviousPage: false, startCursor: null },
                nodes: [
                  gqlNote(5, "2025-01-02T00:00:00Z", { id: "gid://gitlab/DiscussionNote/5", userPermissions: { adminNote: false } }),
                ],
              },
            }),
          )
        : r.path.endsWith("/links") || r.path.includes("/resource_")
          ? Response.json([])
          : undefined;
    const { client } = makeClient(gitlab);

    const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

    expect(detail.notes).toEqual([
      {
        id: "gid://gitlab/DiscussionNote/5",
        note_id: 5,
        discussion_id: DISCUSSION,
        author: null,
        body: "raw 5",
        body_html: "html 5",
        system: false,
        created_at: "2025-01-02T00:00:00Z",
        can_edit: false,
        reactions: [],
      },
    ]);
    expect([detail.notes_truncated, detail.notes_cursor]).toEqual([false, null]);
    const query = String(gitlab.requests[0]?.body?.query);
    expect(query).toContain("discussion { id }");
    expect(query).toContain("userPermissions { adminNote }");
    expect(query).toContain("startCursor");
  });

  it("shows a note it cannot reply to or change instead of failing the detail", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    const sha = "f".repeat(40);
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
      [
        "a system note with a synthetic gid",
        { id: `gid://gitlab/LabelNote/${sha}`, system: true, discussion: { id: `gid://gitlab/Discussion/${sha}` } },
        { id: `gid://gitlab/LabelNote/${sha}`, note_id: null, discussion_id: sha, system: true, can_edit: false },
      ],
      ["an unrecognised note gid", { id: "n1" }, { id: "n1", note_id: null, can_edit: false, discussion_id: DISCUSSION }],
      ["a non-numeric note gid", { id: "gid://gitlab/Note/x" }, { note_id: null, can_edit: false }],
      ["a thread id that is not a sha", { discussion: { id: "gid://gitlab/Discussion/XYZ" } }, { discussion_id: null, note_id: 1, can_edit: true }],
      ["a missing discussion", { discussion: null }, { discussion_id: null, note_id: 1, can_edit: true }],
      ["a discussion without an id", { discussion: {} }, { discussion_id: null, note_id: 1, can_edit: true }],
      ["a non-boolean permission", { userPermissions: { adminNote: "yes" } }, { can_edit: false, note_id: 1 }],
      ["missing permissions", { userPermissions: null }, { can_edit: false, note_id: 1 }],
      ["a missing body", { body: null }, { body: "", can_edit: false, note_id: 1 }],
    ];
    for (const [name, override, expected] of cases) {
      gitlab.override = (r) =>
        r.path === "/api/graphql"
          ? Response.json(
              detailPayload({
                notes: { pageInfo: {}, nodes: [gqlNote(1, "2025-01-02T00:00:00Z", override)] },
              }),
            )
          : r.path.endsWith("/links") || r.path.includes("/resource_")
            ? Response.json([])
            : undefined;
      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(detail.notes, name).toHaveLength(1);
      expect(detail.notes[0], name).toMatchObject(expected);
    }
  });

  describe("reactions", () => {
    const award = (name: string, username: string | null, emoji: unknown = `<${name}>`) => ({
      name,
      emoji,
      user: username === null ? null : { username },
    });
    /** The detail query answers `detail`; the work item widgets query answers `awards` as its award emoji widget. */
    const respond = (
      gitlab: MockGitLab,
      { awards, user = null, notes }: { awards?: unknown; user?: string | null; notes?: unknown } = {},
    ) => {
      gitlab.override = (r) => {
        if (r.path !== "/api/graphql") return r.path.endsWith("/links") || r.path.includes("/resource_") ? Response.json([]) : undefined;
        if (String(r.body?.query).includes("WorkItemWidgetDevelopment")) {
          const widgets = awards === undefined ? [] : [{ awardEmoji: awards }];
          return Response.json({
            data: {
              ...(user === null ? {} : { currentUser: { username: user } }),
              projects: { nodes: [{ workItems: { nodes: [{ widgets }] } }] },
            },
          });
        }
        const payload = detailPayload(notes === undefined ? {} : { notes });
        return Response.json({ data: { ...payload.data, ...(user === null ? {} : { currentUser: { username: user } }) } });
      };
    };

    it("asks for the awards of each note in the detail query, and of the issue in the widgets query, never on the Issue type", async () => {
      const gitlab = new MockGitLab();
      respond(gitlab);
      await makeClient(gitlab).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      const queries = gitlab.requests.filter((r) => r.path === "/api/graphql").map((r) => String(r.body?.query));
      const detail = queries.find((q) => q.includes("notes(last: 100)")) ?? "";
      const widgets = queries.find((q) => q.includes("WorkItemWidgetDevelopment")) ?? "";
      const awards = /awardEmoji \{ nodes \{ name emoji user \{ username \} \} \}/g;
      expect(detail).toContain("currentUser { username }");
      expect(detail.match(awards)).toHaveLength(1);
      expect(detail.indexOf("awardEmoji")).toBeGreaterThan(detail.indexOf("notes(last: 100)"));
      expect(widgets).toContain("... on WorkItemWidgetAwardEmoji { awardEmoji {");
    });

    it("groups the awards of the issue and of a note by emoji in first-awarded order, and marks the current user's", async () => {
      const gitlab = new MockGitLab();
      respond(gitlab, {
        user: "bob",
        awards: { nodes: [award("thumbsup", "alice"), award("tada", "carol"), award("thumbsup", "bob")] },
        notes: {
          pageInfo: {},
          nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { awardEmoji: { nodes: [award("heart", "alice")] } })],
        },
      });

      const detail = await makeClient(gitlab).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      expect(detail.current_username).toBe("bob");
      expect(detail.reactions).toEqual([
        { name: "thumbsup", emoji: "<thumbsup>", count: 2, users: ["alice", "bob"], mine: true },
        { name: "tada", emoji: "<tada>", count: 1, users: ["carol"], mine: false },
      ]);
      expect(detail.notes[0]?.reactions).toEqual([{ name: "heart", emoji: "<heart>", count: 1, users: ["alice"], mine: false }]);
    });

    it("skips an award without a name or a user, shows `:name:` for a missing emoji, and tolerates absent fields", async () => {
      const gitlab = new MockGitLab();
      respond(gitlab, {
        awards: {
          nodes: [null, "x", award("", "a"), award("eyes", null), { user: { username: "a" } }, award("custom", "a", null), award("custom2", "a", "")],
        },
        notes: { pageInfo: {}, nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { awardEmoji: null }), gqlNote(2, "2025-01-03T00:00:00Z")] },
      });

      const detail = await makeClient(gitlab).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      expect(detail.reactions).toEqual([
        { name: "custom", emoji: ":custom:", count: 1, users: ["a"], mine: false },
        { name: "custom2", emoji: ":custom2:", count: 1, users: ["a"], mine: false },
      ]);
      expect(detail.current_username).toBeNull();
      expect(detail.notes.map((n) => n.reactions)).toEqual([[], []]);
    });

    it("has no issue reactions, but keeps the detail and the note reactions, without the award emoji widget or when the widgets query fails", async () => {
      const gitlab = new MockGitLab();
      const notes = { pageInfo: {}, nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { awardEmoji: { nodes: [award("heart", "alice")] } })] };
      respond(gitlab, { notes });
      const without = await makeClient(gitlab).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(without.reactions).toEqual([]);

      const before = gitlab.override;
      gitlab.override = (r) =>
        r.path === "/api/graphql" && String(r.body?.query).includes("WorkItemWidgetDevelopment")
          ? Response.json({ errors: [{ message: "Field 'workItems' doesn't exist" }] })
          : before?.(r);
      const failed = await makeClient(gitlab).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(failed.reactions).toEqual([]);
      expect([failed.development, failed.participants]).toEqual([null, null]);
      expect(failed.notes[0]?.reactions).toHaveLength(1);
    });

    it("marks the current user's awards on a page of older notes too", async () => {
      const gitlab = new MockGitLab();
      gitlab.override = () =>
        Response.json({
          data: {
            currentUser: { username: "alice" },
            projects: {
              nodes: [
                {
                  issue: {
                    confidential: false,
                    notes: {
                      pageInfo: { hasPreviousPage: false, startCursor: null },
                      nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { awardEmoji: { nodes: [award("heart", "alice")] } })],
                    },
                  },
                },
              ],
            },
          },
        });

      const page = await makeClient(gitlab).client.fetchIssueNotesBefore(7, 12, "c", { includeInternalNotes: false });

      expect(String(gitlab.requests[0]?.body?.query)).toContain("currentUser { username }");
      expect(page.notes[0]?.reactions).toEqual([{ name: "heart", emoji: "<heart>", count: 1, users: ["alice"], mine: true }]);
    });
  });

  it("still fails the detail when a note has no id or creation time or the nodes are not a list", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    const respond = (notes: unknown) => {
      gitlab.override = (r) =>
        r.path === "/api/graphql"
          ? Response.json(detailPayload({ notes }))
          : r.path.endsWith("/links") || r.path.includes("/resource_")
            ? Response.json([])
            : undefined;
    };
    for (const notes of [
      { pageInfo: {}, nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { id: undefined })] },
      { pageInfo: {}, nodes: [gqlNote(1, "2025-01-02T00:00:00Z", { createdAt: undefined })] },
      { pageInfo: {}, nodes: "nope" },
    ]) {
      respond(notes);
      await expect(client.fetchIssueDetail(7, 12, { includeInternalNotes: false })).rejects.toMatchObject({ status: 502 });
    }
  });

  describe("older notes", () => {
    const page = (overrides: Record<string, unknown> = {}) => ({
      data: {
        projects: {
          nodes: [
            {
              issue: {
                confidential: false,
                notes: {
                  pageInfo: { hasPreviousPage: true, startCursor: "cursor-1" },
                  nodes: [
                    gqlNote(2, "2025-01-03T00:00:00Z"),
                    gqlNote(1, "2025-01-02T00:00:00Z"),
                    gqlNote(3, "2025-01-04T00:00:00Z", { internal: true }),
                  ],
                },
                ...overrides,
              },
            },
          ],
        },
      },
    });

    it("sends the cursor as a variable and returns the page sorted, without internal notes unless asked", async () => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) => (r.path === "/api/graphql" ? Response.json(page()) : undefined);
      const { client } = makeClient(gitlab);

      const result = await client.fetchIssueNotesBefore(7, 12, "cursor-2", { includeInternalNotes: false });

      expect(gitlab.requests[0]?.body?.variables).toEqual({
        ids: ["gid://gitlab/Project/7"],
        iid: "12",
        before: "cursor-2",
      });
      expect(String(gitlab.requests[0]?.body?.query)).toContain("notes(last: 100, before: $before)");
      expect(result.notes.map((n) => n.note_id)).toEqual([1, 2]);
      expect([result.notes_truncated, result.notes_cursor]).toEqual([true, "cursor-1"]);
      const withInternal = await client.fetchIssueNotesBefore(7, 12, "cursor-2", { includeInternalNotes: true });
      expect(withInternal.notes.map((n) => n.note_id)).toEqual([1, 2, 3]);
    });

    it("raises 404 for a missing issue, 403 for a confidential one, 502 for GraphQL errors", async () => {
      const gitlab = new MockGitLab();
      const { client } = makeClient(gitlab);
      const options = { includeInternalNotes: false, allowConfidential: false };

      gitlab.override = () => Response.json({ data: { projects: { nodes: [{ issue: null }] } } });
      await expect(client.fetchIssueNotesBefore(7, 1, "c", options)).rejects.toMatchObject({ status: 404 });
      gitlab.override = () => Response.json(page({ confidential: true }));
      await expect(client.fetchIssueNotesBefore(7, 1, "c", options)).rejects.toBeInstanceOf(ConfidentialIssueError);
      gitlab.override = () => Response.json({ errors: [{ message: "x" }] });
      await expect(client.fetchIssueNotesBefore(7, 1, "c", options)).rejects.toMatchObject({ status: 502 });
    });
  });

  it("raises 404 for a missing issue, 403 for confidential ones, 502 for GraphQL errors", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    const respond = (body: unknown) => {
      gitlab.override = (r) => Response.json(r.path.endsWith("/links") ? [] : body);
    };

    respond({ data: { projects: { nodes: [{ issue: null }] } } });
    await expect(client.fetchIssueDetail(7, 1, { includeInternalNotes: false })).rejects.toMatchObject({ status: 404 });

    respond(detailPayload({ confidential: true }));
    const error = await client
      .fetchIssueDetail(7, 12, { includeInternalNotes: false, allowConfidential: false })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfidentialIssueError);
    expect(error).toMatchObject({ status: 403 });
    await expect(client.fetchIssueDetail(7, 12, { includeInternalNotes: false })).resolves.toBeDefined();

    respond({ errors: [{ message: "x" }] });
    await expect(client.fetchIssueDetail(7, 12, { includeInternalNotes: false })).rejects.toMatchObject({ status: 502 });

    gitlab.override = (r) =>
      r.path.endsWith("/links")
        ? new Response("{}", { status: 500 })
        : Response.json({ data: { projects: { nodes: [{ issue: null }] } } });
    await expect(client.fetchIssueDetail(7, 1, { includeInternalNotes: false })).rejects.toMatchObject({ status: 404 });
  });

  it("gives linked_items null when the links request fails while the detail succeeds", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    for (const failure of [new Response("{}", { status: 404 }), new Response("not a list", { status: 200 })]) {
      gitlab.override = (r) => (r.path.endsWith("/links") ? failure.clone() : Response.json(detailPayload()));
      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(detail.linked_items).toBeNull();
      expect(detail.title).toBeDefined();
    }
  });

  const eventUser = { id: 3, name: "Bo", username: "bo", avatar_url: "/bo.png", web_url: "https://x/bo" };

  it("merges label, milestone and state resource events oldest first", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => {
      const base = "/api/v4/projects/7/issues/12";
      if (r.path === "/api/graphql") return Response.json(detailPayload());
      if (r.path === `${base}/links`) return Response.json([]);
      if (r.path === `${base}/resource_label_events`) {
        return Response.json([
          { id: 2, created_at: "2025-01-05T10:00:00", user: eventUser, action: "remove", label: { id: 1, name: "bug", color: "#f00", text_color: "#fff" } },
          { id: 1, created_at: "2025-01-03T10:00:00.000Z", user: eventUser, action: "add", label: null },
        ]);
      }
      if (r.path === `${base}/resource_milestone_events`) {
        return Response.json([{ id: 5, created_at: "2025-01-04T10:00:00Z", user: null, action: "add", milestone: { id: 9, iid: 1, title: "v2" } }]);
      }
      if (r.path === `${base}/resource_state_events`) {
        return Response.json([
          { id: 7, created_at: "2025-01-06T10:00:00Z", user: eventUser, state: "closed", source_merge_request: { iid: 12, reference: "g/p!12" } },
          { id: 8, created_at: "2025-01-07T10:00:00Z", user: eventUser, state: "reopened", source_merge_request: null },
          { id: 9, created_at: "2025-01-08T10:00:00Z", user: eventUser, state: "closed", source_merge_request: { iid: 4 } },
          { id: 10, created_at: "2025-01-09T10:00:00Z", user: eventUser, state: "locked", source_merge_request: null },
        ]);
      }
      return undefined;
    };
    const { client } = makeClient(gitlab);

    const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

    const user = { name: "Bo", username: "bo", avatar_url: `${BASE_URL}/bo.png`, web_url: "https://x/bo" };
    expect(detail.events).toEqual([
      { kind: "label", id: 1, created_at: "2025-01-03T10:00:00.000Z", user, action: "add", label: null },
      { kind: "milestone", id: 5, created_at: "2025-01-04T10:00:00.000Z", user: null, action: "add", milestone: { title: "v2" } },
      {
        kind: "label",
        id: 2,
        created_at: "2025-01-05T10:00:00.000Z",
        user,
        action: "remove",
        label: { name: "bug", color: "#f00", text_color: "#fff" },
      },
      { kind: "state", id: 7, created_at: "2025-01-06T10:00:00.000Z", user, state: "closed", source: "g/p!12" },
      { kind: "state", id: 8, created_at: "2025-01-07T10:00:00.000Z", user, state: "reopened", source: null },
      { kind: "state", id: 9, created_at: "2025-01-08T10:00:00.000Z", user, state: "closed", source: "!4" },
    ]);
    expect(gitlab.requests.filter((r) => r.path.includes("/resource_")).every((r) => r.params.get("per_page") === "100")).toBe(true);
  });

  it("gives events null when any event request fails while the detail succeeds", async () => {
    const gitlab = new MockGitLab();
    const { client } = makeClient(gitlab);
    const failures: [string, () => Response][] = [
      ["resource_label_events", () => new Response("{}", { status: 403 })],
      ["resource_milestone_events", () => new Response("not a list", { status: 200 })],
      ["resource_state_events", () => Response.json([{ id: "x", created_at: "2025-01-01T00:00:00Z", state: "closed" }])],
    ];
    for (const [endpoint, failure] of failures) {
      gitlab.override = (r) => {
        if (r.path === "/api/graphql") return Response.json(detailPayload());
        if (r.path.endsWith(endpoint)) return failure();
        return r.path.includes("/resource_") || r.path.endsWith("/links") ? Response.json([]) : undefined;
      };
      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(detail.events, endpoint).toBeNull();
      expect(detail.linked_items).toEqual([]);
      expect(detail.title).toBeDefined();
    }
  });

  describe("development and participants", () => {
    const mr = (iid: number, overrides: Record<string, unknown> = {}) => ({
      iid: String(iid),
      title: `MR ${iid}`,
      state: "opened",
      draft: false,
      webUrl: `https://x/g/p/-/merge_requests/${iid}`,
      reference: `!${iid}`,
      fullReference: `g/p!${iid}`,
      sourceBranch: `feat-${iid}`,
      targetBranch: "main",
      headPipeline: { status: "SUCCESS" },
      ...overrides,
    });
    const widgetsPayload = (widgets: unknown[]) => ({ data: { projects: { nodes: [{ workItems: { nodes: [{ widgets }] } }] } } });
    const detailWith = (widgets: unknown[] | Response) => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) => {
        if (r.path === "/api/graphql") {
          const query = String(r.body?.query);
          if (query.includes("WorkItemWidgetDevelopment")) return widgets instanceof Response ? widgets.clone() : Response.json(widgetsPayload(widgets));
          return Response.json(detailPayload());
        }
        return r.path.endsWith("/links") || r.path.includes("/resource_") ? Response.json([]) : undefined;
      };
      return { gitlab, client: makeClient(gitlab).client };
    };

    it("reads closing and related merge requests, branches and participants from a separate request", async () => {
      const { gitlab, client } = detailWith([
        {},
        {
          closingMergeRequests: { nodes: [{ mergeRequest: mr(12, { state: "merged", headPipeline: null }) }, { mergeRequest: mr(13, { draft: true }) }] },
          relatedMergeRequests: {
            nodes: [mr(13), mr(14, { state: "closed", reference: null, sourceBranch: null, headPipeline: { status: "FAILED" } })],
          },
          relatedBranches: { nodes: [{ name: "7-fix", comparePath: "/g/p/-/compare/main...7-fix" }, { name: "8-x", comparePath: null }] },
        },
        {
          participants: {
            nodes: [
              { name: "Al", username: "al", webUrl: "https://x/al" },
              { name: null, username: "bo", webUrl: null },
            ],
          },
        },
      ]);

      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      const closing = (iid: number, overrides: Record<string, unknown>) => ({
        iid,
        title: `MR ${iid}`,
        state: "opened",
        draft: false,
        web_url: `https://x/g/p/-/merge_requests/${iid}`,
        reference: `!${iid}`,
        full_reference: `g/p!${iid}`,
        source_branch: `feat-${iid}`,
        target_branch: "main",
        pipeline_status: "success",
        ...overrides,
      });
      expect(detail.development).toEqual({
        closing_merge_requests: [closing(12, { state: "merged", pipeline_status: null }), closing(13, { draft: true })],
        related_merge_requests: [closing(14, { state: "closed", source_branch: null, pipeline_status: "failed" })],
        related_branches: [
          { name: "7-fix", compare_url: `${BASE_URL}/g/p/-/compare/main...7-fix` },
          { name: "8-x", compare_url: null },
        ],
      });
      expect(detail.participants).toEqual([
        { name: "Al", username: "al", avatar_url: null, web_url: "https://x/al" },
        { name: "bo", username: "bo", avatar_url: null, web_url: null },
      ]);
      const request = gitlab.requests.find((r) => String(r.body?.query).includes("WorkItemWidgetDevelopment"));
      expect(request?.body?.variables).toEqual({ ids: ["gid://gitlab/Project/7"], iid: "12" });
    });

    it("tells merge requests of different projects with one iid apart, and falls back to the URL for identity", async () => {
      const other = (overrides: Record<string, unknown>) => mr(5, { fullReference: "g/other!5", webUrl: "https://x/g/other/-/merge_requests/5", ...overrides });
      const { gitlab, client } = detailWith([
        {
          closingMergeRequests: { nodes: [{ mergeRequest: mr(5) }] },
          relatedMergeRequests: { nodes: [other({}), mr(5), other({ fullReference: null, webUrl: "https://x/g/third/-/merge_requests/5" })] },
        },
      ]);

      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      expect(detail.development?.closing_merge_requests.map((m) => m.full_reference)).toEqual(["g/p!5"]);
      expect(detail.development?.related_merge_requests.map((m) => [m.reference, m.full_reference])).toEqual([
        ["!5", "g/other!5"],
        ["!5", "https://x/g/third/-/merge_requests/5"],
      ]);
      const request = gitlab.requests.find((r) => String(r.body?.query).includes("WorkItemWidgetDevelopment"));
      expect(String(request?.body?.query)).toContain("fullReference: reference(full: true)");
    });

    it("gives empty lists for an empty widget and null for a widget GitLab does not have", async () => {
      const empty = await detailWith([{ closingMergeRequests: { nodes: [] }, relatedMergeRequests: { nodes: [] }, relatedBranches: { nodes: [] } }, { participants: { nodes: [] } }])
        .client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect(empty.development).toEqual({ closing_merge_requests: [], related_merge_requests: [], related_branches: [] });
      expect(empty.participants).toEqual([]);

      const absent = await detailWith([{}, {}]).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect([absent.development, absent.participants]).toEqual([null, null]);
      const noItem = await detailWith(Response.json({ data: { projects: { nodes: [{ workItems: { nodes: [] } }] } } }))
        .client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
      expect([noItem.development, noItem.participants]).toEqual([null, null]);
    });

    it("skips a malformed node instead of failing the list", async () => {
      const { client } = detailWith([
        {
          closingMergeRequests: {
            nodes: [{ mergeRequest: null }, { mergeRequest: mr(1, { state: "weird" }) }, { mergeRequest: mr(2, { iid: "x" }) }, "junk", { mergeRequest: mr(3) }],
          },
          relatedMergeRequests: { nodes: [mr(4, { title: 5 }), mr(5, { webUrl: null })] },
          relatedBranches: { nodes: [{ name: 3 }, { name: "ok", comparePath: "https://elsewhere/x" }, null] },
        },
        { participants: { nodes: [{ name: "No username" }, null, { username: "cy" }] } },
      ]);

      const detail = await client.fetchIssueDetail(7, 12, { includeInternalNotes: false });

      expect(detail.development?.closing_merge_requests.map((m) => m.iid)).toEqual([3]);
      expect(detail.development?.related_merge_requests.map((m) => [m.iid, m.web_url])).toEqual([[5, null]]);
      expect(detail.development?.related_branches).toEqual([{ name: "ok", compare_url: "https://elsewhere/x" }]);
      expect(detail.participants?.map((u) => u.username)).toEqual(["cy"]);
    });

    it("gives both null when the request fails while the detail succeeds", async () => {
      for (const failure of [
        new Response("{}", { status: 500 }),
        new Response("not json", { status: 200 }),
        Response.json({ errors: [{ message: "Field 'workItems' doesn't exist" }] }),
      ]) {
        const detail = await detailWith(failure).client.fetchIssueDetail(7, 12, { includeInternalNotes: false });
        expect([detail.development, detail.participants]).toEqual([null, null]);
        expect(detail.title).toBeDefined();
      }
    });
  });

  it("replies to a thread, edits and deletes a note with the REST note endpoints", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () => Response.json({});
    const { client } = makeClient(gitlab);
    const discussion = "c".repeat(40);

    await client.replyToNote(7, 12, discussion, "re");
    await client.updateNote(7, 12, 42, "edited");
    await client.deleteNote(7, 12, 42);

    expect(gitlab.requests.map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", `/api/v4/projects/7/issues/12/discussions/${discussion}/notes`, { body: "re" }],
      ["PUT", "/api/v4/projects/7/issues/12/notes/42", { body: "edited" }],
      ["DELETE", "/api/v4/projects/7/issues/12/notes/42", null],
    ]);
  });

  it("passes GitLab's refusal of a note write on as its status", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () => new Response(JSON.stringify({ message: "403 Forbidden" }), { status: 403 });
    const { client } = makeClient(gitlab);

    await expect(client.updateNote(7, 12, 42, "x")).rejects.toMatchObject({ status: 403 });
    await expect(client.deleteNote(7, 12, 42)).rejects.toMatchObject({ status: 403 });
    await expect(client.replyToNote(7, 12, "c".repeat(40), "x")).rejects.toMatchObject({ status: 403 });
  });

  it("lists project labels across pages and posts notes and label updates", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => {
      if (r.path === "/api/v4/projects/7/labels") {
        const page = r.params.get("page");
        return Response.json([{ name: `l${page}`, color: "#000", text_color: "#fff" }], {
          headers: { "X-Next-Page": page === "1" ? "2" : "" },
        });
      }
      return Response.json({});
    };
    const { client } = makeClient(gitlab);

    expect((await client.listProjectLabels(7)).map((l) => l.name)).toEqual(["l1", "l2"]);
    expect(gitlab.requests[0]?.params.get("include_ancestor_groups")).toBe("true");

    await client.addNote(7, 12, "hello");
    await client.updateLabels(7, 12, ["a", "b"], []);
    const [note, labels] = gitlab.requests.slice(-2);
    expect(note).toMatchObject({ method: "POST", path: "/api/v4/projects/7/issues/12/notes", body: { body: "hello" } });
    expect(labels).toMatchObject({ method: "PUT", path: "/api/v4/projects/7/issues/12" });
    expect(labels?.body).toEqual({ add_labels: "a,b" });
  });

  it("downloads uploads with the filename percent-encoded", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () =>
      new Response(Uint8Array.from([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
    const { client } = makeClient(gitlab);

    const upload = await client.downloadUpload(7, "abc123", "my file(1).png");

    expect(upload).toEqual({ content: Uint8Array.from([1, 2, 3]), contentType: "image/png" });
    expect(gitlab.requests[0]?.path).toBe("/api/v4/projects/7/uploads/abc123/my%20file%281%29.png");
  });
});

describe("scoped labels", () => {
  const labelRequests = (gitlab: MockGitLab) => gitlab.requests.filter((r) => r.method === "PUT");

  function clientWithLabels(labels: string[]) {
    const gitlab = new MockGitLab();
    gitlab.addProject(7, [restIssue(7, 12, "2025-01-02T00:00:00Z", { labels })]);
    return { gitlab, client: makeClient(gitlab).client };
  }

  it("leaves the other labels of the same scope alone and does not read the issue", async () => {
    const { gitlab, client } = clientWithLabels(["sprint::1126", "priority::1", "bug"]);

    await client.updateLabels(7, 12, ["sprint::1226"], []);

    expect(gitlab.requests.map((r) => r.method)).toEqual(["PUT"]);
    expect(labelRequests(gitlab)[0]?.body).toEqual({ add_labels: "sprint::1226" });
  });

  it("sends several labels of one scope and the removals as given", async () => {
    const { gitlab, client } = clientWithLabels(["type::feature", "priority::1", "bug"]);

    await client.updateLabels(7, 12, ["sprint::1126", "sprint::1226"], ["bug"]);

    expect(labelRequests(gitlab)[0]?.body).toEqual({
      add_labels: "sprint::1126,sprint::1226",
      remove_labels: "bug",
    });
  });
});

describe("issue editing operations", () => {
  const rest = (overrides: Record<string, unknown> = {}) => ({
    ...restIssue(7, 12, "2025-03-04T10:20:30.123+02:00", { description: "Some *text*" }),
    assignees: [
      { id: 5, name: "Ada", username: "ada", avatar_url: "/ada.png", web_url: "https://x/ada" },
    ],
    milestone: { id: 31, title: "v1", due_date: null, start_date: null },
    ...overrides,
  });

  function client(handler: NonNullable<MockGitLab["override"]>) {
    const gitlab = new MockGitLab();
    gitlab.override = handler;
    return { gitlab, ...makeClient(gitlab) };
  }

  it("reads the raw description, ids and a normalized updated_at", async () => {
    const { client: gl, gitlab } = client((r) => (r.path === "/api/v4/projects/7/issues/12" ? Response.json(rest()) : undefined));

    expect(await gl.getIssueEditState(7, 12)).toEqual({
      description: "Some *text*",
      updated_at: "2025-03-04T08:20:30.123Z",
      assignees: [{ id: 5, name: "Ada", username: "ada", avatar_url: `${BASE_URL}/ada.png`, web_url: "https://x/ada" }],
      milestone_id: 31,
      due_date: null,
      weight: null,
      weight_available: false,
    });
    expect(gitlab.requests[0]).toMatchObject({ method: "GET", path: "/api/v4/projects/7/issues/12" });
  });

  it("treats a missing description, assignees and milestone as empty", async () => {
    const { client: gl } = client(() =>
      Response.json({ updated_at: "2025-01-01T00:00:00Z", description: null, assignees: [], milestone: null }),
    );

    expect(await gl.getIssueEditState(7, 12)).toMatchObject({ description: "", assignees: [], milestone_id: null });
  });

  it("reads the due date and weight, and reports the weight as available only when GitLab sends the key", async () => {
    const { client: gl } = client((r) =>
      Response.json(r.path.endsWith("/12") ? rest({ due_date: "2025-03-04", weight: 3 }) : rest({ weight: null })),
    );

    expect(await gl.getIssueEditState(7, 12)).toMatchObject({ due_date: "2025-03-04", weight: 3, weight_available: true });
    expect(await gl.getIssueEditState(7, 13)).toMatchObject({ due_date: null, weight: null, weight_available: true });
  });

  it("answers 502 for a malformed edit state instead of throwing a bare Error", async () => {
    const { client: gl } = client(() => Response.json({ updated_at: "nope" }));
    await expect(gl.getIssueEditState(7, 12)).rejects.toMatchObject({ status: 502 });
  });

  it("searches members with the query, keeps active users and follows pages up to the cap", async () => {
    const { client: gl, gitlab } = client((r) => {
      const page = Number(r.params.get("page"));
      return Response.json(
        [
          { id: page * 10, name: `U${page}`, username: `u${page}`, state: "active", avatar_url: null, web_url: "https://x/u" },
          { id: page * 10 + 1, name: "Gone", username: `b${page}`, state: "blocked", avatar_url: null, web_url: null },
        ],
        { headers: { "X-Next-Page": String(page + 1) } },
      );
    });

    const members = await gl.listProjectMembers(7, " ada ");

    expect(members.map((m) => m.id)).toEqual([10, 20, 30]);
    expect(gitlab.requests).toHaveLength(3);
    expect(gitlab.requests[0]?.path).toBe("/api/v4/projects/7/members/all");
    expect(gitlab.requests[0]?.params.get("query")).toBe("ada");
    expect(gitlab.requests[0]?.params.get("per_page")).toBe("100");
  });

  it("omits the query parameter for an empty search", async () => {
    const { client: gl, gitlab } = client(() => Response.json([]));
    await gl.listProjectMembers(7, "  ");
    expect(gitlab.requests[0]?.params.has("query")).toBe(false);
  });

  it("lists active milestones first by due date, then closed ones, including group milestones", async () => {
    const rows = {
      active: [
        { id: 1, title: "Later", state: "active", due_date: "2026-06-01", project_id: 7 },
        { id: 2, title: "Undated", state: "active", due_date: null, project_id: 7 },
        { id: 3, title: "Sooner", state: "active", due_date: "2026-01-01", group_id: 99 },
      ],
      closed: [{ id: 4, title: "Done", state: "closed", due_date: "2025-01-01", project_id: 7 }],
    };
    const { client: gl, gitlab } = client((r) =>
      Response.json(rows[r.params.get("state") as "active" | "closed"]),
    );

    const milestones = await gl.listIssueMilestones(7);

    expect(milestones.map((m) => [m.title, m.state, m.from_group])).toEqual([
      ["Sooner", "active", true],
      ["Later", "active", false],
      ["Undated", "active", false],
      ["Done", "closed", false],
    ]);
    expect(gitlab.requests.map((r) => r.params.get("state"))).toEqual(["active", "closed"]);
    for (const request of gitlab.requests) {
      expect(request.path).toBe("/api/v4/projects/7/milestones");
      expect(request.params.get("include_ancestors")).toBe("true");
      // GitLab answers 400 when both parameters are sent ("mutually exclusive").
      expect(request.params.has("include_parent_milestones")).toBe(false);
    }
  });

  it("lists a milestone once when both state requests return it", async () => {
    const row = { id: 1, title: "Same", state: "active", due_date: null, project_id: 7 };
    const { client: gl } = client(() => Response.json([row, { ...row, id: 2, title: "Other" }]));

    const milestones = await gl.listIssueMilestones(7);

    expect(milestones.map((m) => m.id).sort()).toEqual([1, 2]);
  });

  it("sends assignee_ids, an empty list to unassign, and milestone_id 0 to clear", async () => {
    const { client: gl, gitlab } = client(() => Response.json({}));

    await gl.updateAssignees(7, 12, [5, 6]);
    await gl.updateAssignees(7, 12, []);
    await gl.updateMilestone(7, 12, 31);
    await gl.updateMilestone(7, 12, null);

    expect(gitlab.requests.map((r) => [r.method, r.path, r.body])).toEqual([
      ["PUT", "/api/v4/projects/7/issues/12", { assignee_ids: [5, 6] }],
      ["PUT", "/api/v4/projects/7/issues/12", { assignee_ids: [] }],
      ["PUT", "/api/v4/projects/7/issues/12", { milestone_id: 31 }],
      ["PUT", "/api/v4/projects/7/issues/12", { milestone_id: 0 }],
    ]);
  });

  it("sends state_event, due_date, weight and title, with null clearing the due date and weight", async () => {
    const { client: gl, gitlab } = client(() => Response.json({}));

    await gl.updateState(7, 12, "close");
    await gl.updateState(7, 12, "reopen");
    await gl.updateDueDate(7, 12, "2025-03-04");
    await gl.updateDueDate(7, 12, null);
    await gl.updateWeight(7, 12, 0);
    await gl.updateWeight(7, 12, null);
    await gl.updateTitle(7, 12, "New title");

    expect(gitlab.requests.map((r) => [r.method, r.path, r.body])).toEqual([
      ["PUT", "/api/v4/projects/7/issues/12", { state_event: "close" }],
      ["PUT", "/api/v4/projects/7/issues/12", { state_event: "reopen" }],
      ["PUT", "/api/v4/projects/7/issues/12", { due_date: "2025-03-04" }],
      ["PUT", "/api/v4/projects/7/issues/12", { due_date: null }],
      ["PUT", "/api/v4/projects/7/issues/12", { weight: 0 }],
      ["PUT", "/api/v4/projects/7/issues/12", { weight: null }],
      ["PUT", "/api/v4/projects/7/issues/12", { title: "New title" }],
    ]);
  });

  it("saves the description when updated_at is still the loaded one, whatever its format", async () => {
    const { client: gl, gitlab } = client((r) =>
      r.method === "GET" ? Response.json(rest()) : Response.json({}),
    );

    await gl.updateDescription(7, 12, "New text", "2025-03-04T08:20:30.123Z");
    await gl.updateDescription(7, 12, "Again", "2025-03-04T10:20:30.123+02:00");

    const puts = gitlab.requests.filter((r) => r.method === "PUT");
    expect(puts.map((r) => r.body)).toEqual([{ description: "New text" }, { description: "Again" }]);
  });

  it("refuses to save when the issue changed since it was loaded", async () => {
    const { client: gl, gitlab } = client((r) =>
      r.method === "GET" ? Response.json(rest()) : Response.json({}),
    );

    const error = await gl.updateDescription(7, 12, "x", "2025-03-04T08:20:29.000Z").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IssueChangedError);
    expect(error).toMatchObject({ status: 409, detail: ISSUE_CHANGED_MESSAGE });
    expect(gitlab.requests.filter((r) => r.method === "PUT")).toEqual([]);
    await expect(gl.updateDescription(7, 12, "x", "not a date")).rejects.toBeInstanceOf(IssueChangedError);
  });

  describe("a write that carries the value the editor started from", () => {
    const current = (overrides: Record<string, unknown> = {}) =>
      rest({ due_date: "2030-05-06", weight: 3, ...overrides });

    function setup(raw: Record<string, unknown>) {
      return client((r) => (r.method === "GET" ? Response.json(raw) : Response.json({})));
    }

    const puts = (gitlab: MockGitLab) => gitlab.requests.filter((r) => r.method === "PUT");

    it("writes when the field is unchanged, comparing the assignees as a set", async () => {
      const { client: gl, gitlab } = setup(current({
        assignees: [
          { id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: null },
          { id: 6, name: "Bob", username: "bob", avatar_url: null, web_url: null },
        ],
      }));

      await gl.updateAssignees(7, 12, [9], { value: [6, 5] });
      await gl.updateMilestone(7, 12, null, { value: 31 });
      await gl.updateDueDate(7, 12, null, { value: "2030-05-06" });
      await gl.updateWeight(7, 12, 8, { value: 3 });
      await gl.updateTitle(7, 12, "New", { value: "Issue 12" });

      expect(puts(gitlab).map((r) => r.body)).toEqual([
        { assignee_ids: [9] },
        { milestone_id: 0 },
        { due_date: null },
        { weight: 8 },
        { title: "New" },
      ]);
    });

    it("treats a missing milestone, due date and weight as null", async () => {
      const { client: gl, gitlab } = setup(rest({ milestone: null }));

      await gl.updateMilestone(7, 12, 31, { value: null });
      await gl.updateDueDate(7, 12, "2030-05-06", { value: null });
      await gl.updateWeight(7, 12, 1, { value: null });

      expect(puts(gitlab)).toHaveLength(3);
    });

    it("refuses with the field and GitLab's current value, and writes nothing", async () => {
      const { client: gl, gitlab } = setup(current());
      const ada = { id: 5, name: "Ada", username: "ada", avatar_url: `${BASE_URL}/ada.png`, web_url: "https://x/ada" };
      const cases: [Promise<void>, unknown][] = [
        [gl.updateAssignees(7, 12, [9], { value: [] }), { field: "assignees", current: [ada] }],
        [gl.updateMilestone(7, 12, null, { value: null }), { field: "milestone", current: { id: 31, title: "v1" } }],
        [gl.updateDueDate(7, 12, null, { value: null }), { field: "due_date", current: "2030-05-06" }],
        [gl.updateWeight(7, 12, 8, { value: 2 }), { field: "weight", current: 3 }],
        [gl.updateTitle(7, 12, "New", { value: "Old" }), { field: "title", current: "Issue 12" }],
      ];

      for (const [write, conflict] of cases) {
        const error = await write.catch((e: unknown) => e);
        expect(error).toBeInstanceOf(IssueFieldConflictError);
        expect(error).toMatchObject({ status: 409, detail: ISSUE_FIELD_CHANGED_MESSAGE, conflict });
      }
      expect(puts(gitlab)).toEqual([]);
    });

    it("compares the title trimmed, and reports it trimmed", async () => {
      const { client: gl, gitlab } = setup(rest({ title: " Padded " }));

      await gl.updateTitle(7, 12, "New", { value: "Padded" });
      const error = await gl.updateTitle(7, 12, "New", { value: "Other" }).catch((e: unknown) => e);

      expect(puts(gitlab)).toHaveLength(1);
      expect(error).toMatchObject({ conflict: { field: "title", current: "Padded" } });
    });

    it("does not read the issue without an expected value", async () => {
      const { client: gl, gitlab } = setup(current());

      await gl.updateAssignees(7, 12, [1]);
      await gl.updateMilestone(7, 12, 2);
      await gl.updateDueDate(7, 12, null);
      await gl.updateWeight(7, 12, null);
      await gl.updateTitle(7, 12, "x");

      expect(gitlab.requests.map((r) => r.method)).toEqual(["PUT", "PUT", "PUT", "PUT", "PUT"]);
    });
  });

  it("renders Markdown with GitLab's renderer in the project's context", async () => {
    const { client: gl, gitlab } = client((r) =>
      r.path === "/api/v4/markdown"
        ? Response.json({ html: "<p>#3</p>" }, { status: 201 })
        : Response.json({ path_with_namespace: "group/proj", name: "P" }),
    );

    expect(await gl.renderMarkdown(7, "#3")).toBe("<p>#3</p>");

    expect(gitlab.requests.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/api/v4/projects/7"],
      ["POST", "/api/v4/markdown"],
    ]);
    expect(gitlab.requests[1]?.body).toEqual({ text: "#3", gfm: true, project: "group/proj" });
  });
});

describe("reactions and suggestions", () => {
  const toggle = (handler: NonNullable<MockGitLab["override"]>) => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) =>
      r.path === "/api/v4/projects/7/issues/12" ? Response.json({ id: 7012, iid: 12 }) : handler(r);
    return { gitlab, ...makeClient(gitlab) };
  };

  it("toggles an emoji on an issue by its Issue gid, which it reads first", async () => {
    const { client, gitlab } = toggle(() => Response.json({ data: { awardEmojiToggle: { errors: [] } } }));

    await client.toggleReaction(7, 12, { kind: "issue" }, "rocket");

    expect(gitlab.requests.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/api/v4/projects/7/issues/12"],
      ["POST", "/api/graphql"],
    ]);
    expect(gitlab.requests[1]?.body?.variables).toEqual({
      input: { awardableId: "gid://gitlab/Issue/7012", name: "rocket" },
    });
    expect(String(gitlab.requests[1]?.body?.query)).toContain("awardEmojiToggle(input: $input)");
  });

  it("toggles an emoji on a note by its Note gid, after reading the note through the issue", async () => {
    const { client, gitlab } = toggle((r) =>
      r.path === "/api/v4/projects/7/issues/12/notes/42"
        ? Response.json({ id: 42 })
        : Response.json({ data: { awardEmojiToggle: { errors: [] } } }),
    );

    await client.toggleReaction(7, 12, { kind: "note", note_id: 42 }, "+1");

    expect(gitlab.requests.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/api/v4/projects/7/issues/12/notes/42"],
      ["POST", "/api/graphql"],
    ]);
    expect(gitlab.requests[1]?.body?.variables).toEqual({ input: { awardableId: "gid://gitlab/Note/42", name: "+1" } });
  });

  it("does not toggle a note the issue does not have: GitLab's 404 is passed on", async () => {
    const { client, gitlab } = toggle(() => Response.json({ message: "404 Not found" }, { status: 404 }));

    await expect(client.toggleReaction(7, 12, { kind: "note", note_id: 42 }, "+1")).rejects.toMatchObject({ status: 404 });
    expect(gitlab.requests.map((r) => r.path)).toEqual(["/api/v4/projects/7/issues/12/notes/42"]);
  });

  it("turns the mutation's errors and GraphQL errors into rejections, and a missing payload into 502", async () => {
    const payload = toggle(() => Response.json({ data: { awardEmojiToggle: { errors: ["Name is not a valid emoji name"] } } }));
    await expect(payload.client.toggleReaction(7, 12, { kind: "note", note_id: 1 }, "x")).rejects.toMatchObject({
      constructor: GitLabRejectionError,
      status: 422,
      detail: "Name is not a valid emoji name",
    });

    const top = toggle(() => Response.json({ errors: [{ message: "The resource does not exist" }], data: { awardEmojiToggle: null } }));
    await expect(top.client.toggleReaction(7, 12, { kind: "note", note_id: 1 }, "x")).rejects.toMatchObject({
      constructor: GitLabRejectionError,
      detail: "The resource does not exist",
    });

    const empty = toggle(() => Response.json({ data: {} }));
    await expect(empty.client.toggleReaction(7, 12, { kind: "note", note_id: 1 }, "x")).rejects.toMatchObject({ status: 502 });
  });

  it("passes GitLab's 404 for an unknown issue on", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () => Response.json({ message: "404 Not found" }, { status: 404 });
    await expect(makeClient(gitlab).client.toggleReaction(7, 99, { kind: "issue" }, "rocket")).rejects.toMatchObject({ status: 404 });
  });

  describe("merge requests", () => {
    const mr = (iid: number, extra: Record<string, unknown> = {}) => ({ id: iid * 10, iid, title: `MR ${iid}`, draft: false, ...extra });
    const search = (rows: Record<string, unknown>[] | ((r: { params: URLSearchParams }) => Record<string, unknown>[])) => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) =>
        r.path === "/api/v4/projects/7/merge_requests" ? Response.json(typeof rows === "function" ? rows(r) : rows) : undefined;
      return { gitlab, ...makeClient(gitlab) };
    };

    it("asks for the 8 most recently updated open merge requests, with the text as search", async () => {
      const { client, gitlab } = search([mr(3, { draft: true }), mr(2)]);

      expect(await client.searchMergeRequests(7, "  login ")).toEqual([
        { iid: 3, title: "MR 3", draft: true },
        { iid: 2, title: "MR 2", draft: false },
      ]);
      expect(Object.fromEntries(gitlab.requests[0]?.params ?? [])).toEqual({
        state: "opened",
        per_page: "8",
        order_by: "updated_at",
        search: "login",
      });
    });

    it("sends no search for empty text", async () => {
      const { client, gitlab } = search([]);
      await client.searchMergeRequests(7, " ");
      expect(gitlab.requests[0]?.params.has("search")).toBe(false);
    });

    it("lists the merge request with that iid first when the text is digits, once", async () => {
      const { client, gitlab } = search((r) => (r.params.has("iids[]") ? [mr(12)] : [mr(5), mr(12)]));

      expect((await client.searchMergeRequests(7, "12")).map((m) => m.iid)).toEqual([12, 5]);
      expect(gitlab.requests.map((r) => [r.params.getAll("iids[]"), r.params.get("search")])).toEqual([
        [["12"], null],
        [[], "12"],
      ]);
    });

    it("keeps at most 8 and answers 502 for a row without an iid or title", async () => {
      const many = search(Array.from({ length: 12 }, (_, i) => mr(i + 1)));
      expect(await many.client.searchMergeRequests(7, "")).toHaveLength(8);
      const bad = search([{ iid: "x", title: "t" }]);
      await expect(bad.client.searchMergeRequests(7, "")).rejects.toMatchObject({ status: 502 });
    });
  });

  describe("group epics", () => {
    const project = (namespace: unknown) => ({ id: 7, namespace });
    const epics = (
      namespace: unknown,
      group: () => Response = () => Response.json([{ iid: 4, title: "Big idea" }, { iid: 2, title: "Other" }]),
    ) => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) => {
        if (r.path === "/api/v4/projects/7") return Response.json(project(namespace));
        return r.path === "/api/v4/groups/70/epics" ? group() : undefined;
      };
      return { gitlab, ...makeClient(gitlab) };
    };

    it("finds the project's group and lists its open epics", async () => {
      const { client, gitlab } = epics({ id: 70, kind: "group" });

      expect(await client.searchGroupEpics(7, "idea")).toEqual({
        available: true,
        epics: [
          { iid: 4, title: "Big idea" },
          { iid: 2, title: "Other" },
        ],
      });
      expect(gitlab.requests.map((r) => r.path)).toEqual(["/api/v4/projects/7", "/api/v4/groups/70/epics"]);
      expect(Object.fromEntries(gitlab.requests[1]?.params ?? [])).toMatchObject({ state: "opened", per_page: "8", search: "idea" });
    });

    it("reads the project once for its group, also across clients that share the cache, and not after a failure", async () => {
      const { client, gitlab } = epics({ id: 70, kind: "group" });
      await client.searchGroupEpics(7, "a");
      await client.searchGroupEpics(7, "ab");
      expect(gitlab.requests.filter((r) => r.path === "/api/v4/projects/7")).toHaveLength(1);

      const groupIds = new Map<number, number | null>();
      const shared = (token: string) => new GitLabClient({ baseUrl: BASE_URL, token, fetch: gitlab.fetch, groupIds });
      await shared("one").searchGroupEpics(7, "");
      await shared("two").searchGroupEpics(7, "");
      expect(gitlab.requests.filter((r) => r.path === "/api/v4/projects/7")).toHaveLength(2);
      expect([...groupIds]).toEqual([[7, 70]]);

      const user = epics({ id: 3, kind: "user" });
      await user.client.searchGroupEpics(7, "");
      await user.client.searchGroupEpics(7, "");
      expect(user.gitlab.requests.filter((r) => r.path === "/api/v4/projects/7")).toHaveLength(1);

      const failing = new MockGitLab();
      failing.override = () => Response.json({ message: "500" }, { status: 500 });
      const retry = makeClient(failing).client;
      await expect(retry.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 500 });
      await expect(retry.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 500 });
      expect(failing.requests).toHaveLength(2);
    });

    it("is unavailable, without asking for epics, for a user namespace or no namespace", async () => {
      for (const namespace of [{ id: 3, kind: "user" }, null, {}]) {
        const { client, gitlab } = epics(namespace);
        expect(await client.searchGroupEpics(7, "")).toEqual({ available: false, epics: [] });
        expect(gitlab.requests.map((r) => r.path)).toEqual(["/api/v4/projects/7"]);
      }
    });

    it("is unavailable, not an error, when GitLab answers 403 or 404 for the epics", async () => {
      for (const status of [403, 404]) {
        const { client } = epics({ id: 70, kind: "group" }, () => Response.json({ message: "nope" }, { status }));
        expect(await client.searchGroupEpics(7, "")).toEqual({ available: false, epics: [] });
      }
    });

    it("still fails for other errors, an unknown project, or a malformed list", async () => {
      const failing = epics({ id: 70, kind: "group" }, () => Response.json({ message: "x" }, { status: 500 }));
      await expect(failing.client.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 500 });
      const gitlab = new MockGitLab();
      gitlab.override = () => Response.json({ message: "404 Project Not Found" }, { status: 404 });
      await expect(makeClient(gitlab).client.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 404 });
      const malformed = epics({ id: 70, kind: "group" }, () => Response.json([{ iid: "x", title: 5 }]));
      await expect(malformed.client.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 502 });
      const noId = epics({ kind: "group" });
      await expect(noId.client.searchGroupEpics(7, "")).rejects.toMatchObject({ status: 502 });
    });
  });
});

describe("issue links and child items", () => {
  const issueRoute = (r: { path: string }): Response | undefined => {
    const iid = /^\/api\/v4\/projects\/7\/issues\/(\d+)$/.exec(r.path)?.[1];
    if (iid !== undefined) return Response.json({ id: 7000 + Number(iid), iid: Number(iid) });
    if (r.path === "/api/v4/projects/7") return Response.json({ path_with_namespace: "g/p", name: "P" });
    return undefined;
  };

  function client(handler: NonNullable<MockGitLab["override"]>) {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => issueRoute(r) ?? handler(r);
    return { gitlab, ...makeClient(gitlab) };
  }

  const graphqlBodies = (gitlab: MockGitLab) =>
    gitlab.requests.filter((r) => r.path === "/api/graphql").map((r) => r.body);

  it("posts a link and deletes it by its link id", async () => {
    const { client: gl, gitlab } = client(() => Response.json({}));

    await gl.addIssueLink(7, 12, 8, 3, "blocks");
    await gl.removeIssueLink(7, 12, 55);

    expect(gitlab.requests.map((r) => [r.method, r.path])).toEqual([
      ["POST", "/api/v4/projects/7/issues/12/links"],
      ["DELETE", "/api/v4/projects/7/issues/12/links/55"],
    ]);
    expect(gitlab.requests[0]?.body).toEqual({ target_project_id: 8, target_issue_iid: 3, link_type: "blocks" });
  });

  it("passes GitLab's own message on when a link is refused, but keeps bare statuses generic", async () => {
    const { client: gl } = client((r) =>
      r.method === "POST"
        ? Response.json({ message: "Blocked issues not available for current license" }, { status: 403 })
        : undefined,
    );
    const error = await gl.addIssueLink(7, 12, 7, 3, "blocks").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitLabRejectionError);
    expect(error).toMatchObject({ status: 422, detail: "Blocked issues not available for current license" });

    const { client: plain } = client(() => Response.json({ message: "403 Forbidden" }, { status: 403 }));
    const generic = await plain.addIssueLink(7, 12, 7, 3, "relates_to").catch((e: unknown) => e);
    expect(generic).not.toBeInstanceOf(GitLabRejectionError);
    expect(generic).toMatchObject({ status: 403 });

    for (const body of [{}, { message: "" }, { message: "Forbidden" }]) {
      const { client: bare } = client(() => Response.json(body, { status: 403, statusText: "Forbidden" }));
      const kept = await bare.addIssueLink(7, 12, 7, 3, "relates_to").catch((e: unknown) => e);
      expect(kept, JSON.stringify(body)).not.toBeInstanceOf(GitLabRejectionError);
      expect(kept).toMatchObject({ status: 403 });
    }

    const { client: missing } = client(() => Response.json({ message: "404 Not found" }, { status: 404 }));
    await expect(missing.addIssueLink(7, 12, 7, 3, "relates_to")).rejects.toMatchObject({ status: 404 });
  });

  it("adds a child with the work item gids of both issues", async () => {
    const { client: gl, gitlab } = client(() => Response.json({ data: { workItemUpdate: { errors: [] } } }));

    await gl.addChildItem(7, 12, 13);

    expect(gitlab.requests.map((r) => r.path)).toEqual([
      "/api/v4/projects/7/issues/12",
      "/api/v4/projects/7/issues/13",
      "/api/graphql",
    ]);
    expect(graphqlBodies(gitlab)[0]).toMatchObject({
      variables: {
        input: { id: "gid://gitlab/WorkItem/7012", hierarchyWidget: { childrenIds: ["gid://gitlab/WorkItem/7013"] } },
      },
    });
  });

  it("removes a child by clearing its parent", async () => {
    const { client: gl, gitlab } = client(() => Response.json({ data: { workItemUpdate: { errors: [] } } }));

    await gl.removeChildItem(7, 13);

    expect(graphqlBodies(gitlab)[0]).toMatchObject({
      variables: { input: { id: "gid://gitlab/WorkItem/7013", hierarchyWidget: { parentId: null } } },
    });
  });

  it("creates a task under the issue in the project's namespace, with the Task type of the namespace", async () => {
    const { client: gl, gitlab } = client((r) => {
      if (r.path !== "/api/graphql") return undefined;
      return r.body?.query?.includes("workItemTypes(name: TASK)")
        ? Response.json({ data: { namespace: { workItemTypes: { nodes: [{ id: "gid://gitlab/WorkItems::Type/5" }] } } } })
        : Response.json({ data: { workItemCreate: { errors: [] } } });
    });

    await gl.createChildTask(7, 12, "Write tests");

    const bodies = graphqlBodies(gitlab);
    expect(bodies[0]).toMatchObject({ variables: { fullPath: "g/p" } });
    expect(bodies[1]).toMatchObject({
      variables: {
        input: {
          namespacePath: "g/p",
          title: "Write tests",
          workItemTypeId: "gid://gitlab/WorkItems::Type/5",
          hierarchyWidget: { parentId: "gid://gitlab/WorkItem/7012" },
        },
      },
    });
  });

  it("turns GraphQL errors and mutation errors into rejections with the message", async () => {
    const { client: topLevel } = client(() => Response.json({ errors: [{ message: "Field 'x' doesn't exist" }] }));
    await expect(topLevel.addChildItem(7, 12, 13)).rejects.toMatchObject({
      constructor: GitLabRejectionError,
      detail: "Field 'x' doesn't exist",
    });

    const { client: payload } = client(() =>
      Response.json({ data: { workItemUpdate: { errors: ["Cannot assign a work item that is an ancestor."] } } }),
    );
    await expect(payload.addChildItem(7, 12, 13)).rejects.toMatchObject({
      status: 422,
      detail: "Cannot assign a work item that is an ancestor.",
    });

    const { client: noType } = client(() =>
      Response.json({ data: { namespace: { workItemTypes: { nodes: [] } } } }),
    );
    await expect(noType.createChildTask(7, 12, "T")).rejects.toBeInstanceOf(GitLabRejectionError);
  });

  it("answers 502 when the mutation payload is missing", async () => {
    const { client: gl } = client(() => Response.json({ data: {} }));
    await expect(gl.removeChildItem(7, 13)).rejects.toMatchObject({ status: 502 });
  });
});

describe("creating issues and issue templates", () => {
  const created = { id: 7100, iid: 100, project_id: 7, web_url: "https://gitlab.example.com/g/p7/-/issues/100", title: "ignored" };

  function client(handler: NonNullable<MockGitLab["override"]>) {
    const gitlab = new MockGitLab();
    gitlab.override = handler;
    return { gitlab, ...makeClient(gitlab) };
  }

  const EMPTY = {
    title: "T",
    description: "",
    labels: [],
    assignee_ids: [],
    milestone_id: null,
    due_date: null,
    weight: null,
  };

  it("posts only the fields that are set and returns the ids and the URL of the new issue", async () => {
    const { client: gl, gitlab } = client(() => Response.json(created, { status: 201 }));

    expect(await gl.createIssue(7, EMPTY)).toEqual({
      id: 7100,
      iid: 100,
      project_id: 7,
      web_url: "https://gitlab.example.com/g/p7/-/issues/100",
    });
    await gl.createIssue(7, {
      title: "Full",
      description: "Text",
      labels: ["a", "type::bug"],
      assignee_ids: [5, 6],
      milestone_id: 31,
      due_date: "2030-05-06",
      weight: 0,
    });

    expect(gitlab.requests.map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", "/api/v4/projects/7/issues", { title: "T" }],
      [
        "POST",
        "/api/v4/projects/7/issues",
        {
          title: "Full",
          description: "Text",
          labels: "a,type::bug",
          assignee_ids: [5, 6],
          milestone_id: 31,
          due_date: "2030-05-06",
          weight: 0,
        },
      ],
    ]);
  });

  it("is not retried on 429 and passes GitLab's own message on for 400, 403 and 422", async () => {
    const { client: limited, gitlab } = client(() => new Response("{}", { status: 429, headers: { "Retry-After": "1" } }));
    await expect(limited.createIssue(7, EMPTY)).rejects.toMatchObject({ status: 429 });
    expect(gitlab.requests).toHaveLength(1);

    for (const status of [400, 403, 422]) {
      const { client: refused } = client(() => Response.json({ message: "Milestone is not valid" }, { status }));
      const error = await refused.createIssue(7, EMPTY).catch((e: unknown) => e);
      expect(error, String(status)).toBeInstanceOf(GitLabRejectionError);
      expect(error).toMatchObject({ status: 422, detail: "Milestone is not valid" });
    }
    const { client: plain } = client(() => Response.json({ message: "403 Forbidden" }, { status: 403 }));
    const generic = await plain.createIssue(7, EMPTY).catch((e: unknown) => e);
    expect(generic).not.toBeInstanceOf(GitLabRejectionError);
    expect(generic).toMatchObject({ status: 403 });
  });

  it("keeps a 403 insufficient_scope as the original error", async () => {
    const { client: readOnly } = client(() =>
      Response.json({ error: "insufficient_scope", error_description: "x", scope: "api" }, { status: 403 }),
    );
    const error = await readOnly.createIssue(7, EMPTY).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(GitLabRejectionError);
    expect(error).toMatchObject({ status: 403, detail: "insufficient_scope" });
  });

  it("answers 502 when the response is not an issue", async () => {
    const { client: gl } = client(() => Response.json({ id: 1 }, { status: 201 }));
    await expect(gl.createIssue(7, EMPTY)).rejects.toMatchObject({ status: 502 });
  });

  it("lists the templates over every page and reads one by its encoded key", async () => {
    const { client: gl, gitlab } = client((r) => {
      if (r.path === "/api/v4/projects/7/templates/issues") {
        const first = r.params.get("page") === "1";
        return Response.json(first ? [{ key: "Default", name: "Default" }] : [{ key: "Bug report", name: "Bug report" }], {
          headers: { "X-Next-Page": first ? "2" : "" },
        });
      }
      return Response.json({ name: "Bug report", content: "## Summary" });
    });

    expect(await gl.listIssueTemplates(7)).toEqual([
      { key: "Default", name: "Default" },
      { key: "Bug report", name: "Bug report" },
    ]);
    expect(await gl.getIssueTemplate(7, "Bug report/x")).toBe("## Summary");
    expect(gitlab.requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/api/v4/projects/7/templates/issues/Bug%20report%2Fx",
    });
  });
});

describe("parallel picker pagination", () => {
  /** Serves `total` pages of one row each; every page request waits until `release` is called. */
  function gated(total: number | null, onlyPage1Gate = false) {
    const seen: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch: HttpFetcher = async (url) => {
      const u = new URL(url);
      const page = Number(u.searchParams.get("page"));
      seen.push(`${u.searchParams.get("state") ?? ""}${page}`);
      if (!(onlyPage1Gate && page === 1)) await gate;
      const headers: Record<string, string> = {};
      if (total !== null) headers["X-Total-Pages"] = String(total);
      headers["X-Next-Page"] = page < (total ?? 4) ? String(page + 1) : "";
      return Response.json(
        [{ id: page, name: `u${page}`, username: `u${page}`, state: "active", avatar_url: null, web_url: null, color: "#000", text_color: "#fff" }],
        { headers },
      );
    };
    return { client: new GitLabClient({ baseUrl: `${BASE_URL}/`, token: "tok", fetch }), seen, release };
  }

  it("requests pages 2..N concurrently and keeps page order", async () => {
    const { client: gl, seen, release } = gated(3, true);
    const result = gl.listProjectMembers(7, "");
    await vi.waitFor(() => expect(seen).toEqual(["1", "2", "3"]));
    release();
    expect((await result).map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it("honours the picker page cap", async () => {
    const { client: gl, seen, release } = gated(9, true);
    release();
    expect(await gl.listProjectMembers(7, "")).toHaveLength(3);
    expect(seen).toHaveLength(3);
  });

  it("falls back to X-Next-Page when X-Total-Pages is missing", async () => {
    const { client: gl, seen, release } = gated(null);
    release();
    expect(await gl.listProjectMembers(7, "")).toHaveLength(3);
    expect(seen).toEqual(["1", "2", "3"]);
  });

  it("does not cap labels", async () => {
    const { client: gl, release } = gated(5);
    release();
    expect(await gl.listProjectLabels(7)).toHaveLength(5);
  });

  it("requests active and closed milestones concurrently", async () => {
    const seen: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch: HttpFetcher = async (url) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      seen.push(state);
      await gate;
      return Response.json([{ id: state === "active" ? 1 : 2, title: state, state, due_date: null }]);
    };
    const gl = new GitLabClient({ baseUrl: `${BASE_URL}/`, token: "tok", fetch });
    const result = gl.listIssueMilestones(7);
    await vi.waitFor(() => expect(seen).toEqual(["active", "closed"]));
    release();
    expect((await result).map((m) => m.title)).toEqual(["active", "closed"]);
  });
});

describe("to-dos", () => {
  const todo = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    action_name: "assigned",
    target_type: "Issue",
    target: { id: 900 + id, iid: id, title: `Target ${id}` },
    target_url: `https://gitlab.example.com/g/p7/-/issues/${id}`,
    project: { path_with_namespace: "g/p7" },
    author: { name: "Ann" },
    body: `Body ${id}`,
    created_at: "2025-03-04T08:20:30Z",
    ...extra,
  });

  function todos(rows: unknown[] = [], headers: Record<string, string> = {}) {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => {
      if (r.path === "/api/v4/user") return Response.json({ id: 42, username: "ann", name: "Ann", web_url: "https://gitlab.example.com/ann" });
      if (r.path === "/api/v4/todos") return Response.json(rows, { headers });
      return undefined;
    };
    return { gitlab, ...makeClient(gitlab) };
  }

  it("reads the current user live", async () => {
    const { client, gitlab } = todos();
    expect(await client.getCurrentUser()).toEqual({ name: "Ann", username: "ann", avatar_url: null, web_url: "https://gitlab.example.com/ann" });
    expect(gitlab.requests.map((r) => r.path)).toEqual(["/api/v4/user"]);
  });

  it("reads the pending to-dos, newest first", async () => {
    const { client, gitlab } = todos([
      todo(4),
      todo(5, { created_at: "2025-03-05T08:20:30Z" }),
      todo(6, { created_at: "2025-03-01T08:20:30Z" }),
    ]);

    const result = await client.fetchTodos();

    expect(result.more).toBe(false);
    expect(result.items.map((t) => t.id)).toEqual([5, 4, 6]);
    expect(result.items[1]).toEqual({
      id: 4,
      action_name: "assigned",
      target_type: "Issue",
      target_id: 904,
      title: "Target 4",
      web_url: "https://gitlab.example.com/g/p7/-/issues/4",
      project_path: "g/p7",
      author_name: "Ann",
      created_at: "2025-03-04T08:20:30.000Z",
    });
    expect(gitlab.requests.map((r) => [r.path, Object.fromEntries(r.params)])).toEqual([
      ["/api/v4/todos", { state: "pending", per_page: "100", page: "1" }],
    ]);
  });

  it("reads up to 20 pages and says that there are more at that limit", async () => {
    const { client, gitlab } = todos();
    gitlab.override = (r) => {
      const first = (Number(r.params.get("page")) - 1) * 100;
      return Response.json(Array.from({ length: 100 }, (_, i) => todo(first + i + 1)), { headers: { "X-Total-Pages": "30" } });
    };

    const result = await client.fetchTodos();

    expect(result.items).toHaveLength(2000);
    expect(result.more).toBe(true);
    expect(gitlab.requests).toHaveLength(20);
  });

  it("follows X-Next-Page when GitLab sends no page count, and says nothing more for a short list", async () => {
    const { client, gitlab } = todos();
    gitlab.override = (r) => {
      const page = Number(r.params.get("page"));
      return Response.json([todo(page)], page < 3 ? { headers: { "X-Next-Page": String(page + 1) } } : undefined);
    };

    const result = await client.fetchTodos();

    expect(result.items.map((t) => t.id).sort()).toEqual([1, 2, 3]);
    expect(result.more).toBe(false);
  });

  it("leaves out a to-do without the needed fields, keeps one without a target, project or author", async () => {
    const { client } = todos([
      todo(1, { target: null, project: null, author: null }),
      todo(2, { id: "x" }),
      todo(3, { target: null, body: undefined }),
      todo(4, { created_at: "not a date" }),
      todo(5, { target_url: undefined }),
    ]);

    const { items } = await client.fetchTodos();

    expect(items.map((t) => t.id).sort()).toEqual([1, 5]);
    expect(items.find((t) => t.id === 1)).toMatchObject({ target_id: null, title: "Body 1", project_path: null, author_name: null });
    expect(items.find((t) => t.id === 5)?.web_url).toBeNull();
  });

  it("lists a to-do once when a page shift repeats it on the next page", async () => {
    const { client, gitlab } = todos();
    gitlab.override = (r) =>
      Response.json(
        r.params.get("page") === "1"
          ? [todo(3, { created_at: "2025-03-06T00:00:00Z" }), todo(2, { created_at: "2025-03-05T00:00:00Z" })]
          : [todo(2, { created_at: "2025-03-05T00:00:00Z" }), todo(1, { created_at: "2025-03-04T00:00:00Z" })],
        { headers: { "X-Total-Pages": "2" } },
      );

    expect((await client.fetchTodos()).items.map((t) => t.id)).toEqual([3, 2, 1]);
  });

  it("leaves out a row that is not an object instead of failing the list", async () => {
    const { client } = todos([todo(1), "oops", null, 7, todo(2)]);
    expect((await client.fetchTodos()).items.map((t) => t.id).sort()).toEqual([1, 2]);
  });

  it("keeps a to-do whose target has no integer id, such as a commit, with a null target id", async () => {
    const { client } = todos([
      todo(1, { target_type: "Commit", target: { id: "0123456789abcdef0123456789abcdef01234567", title: "Fix it" } }),
      todo(2, { target: { id: 1.5, title: "Odd" } }),
    ]);

    const { items } = await client.fetchTodos();

    expect(items.map((t) => [t.id, t.target_type, t.target_id, t.title]).sort()).toEqual([
      [1, "Commit", null, "Fix it"],
      [2, "Issue", null, "Odd"],
    ]);
  });

  it("fails for an answer that is not a list and passes GitLab's refusal on", async () => {
    const bad = todos();
    bad.gitlab.override = () => Response.json({ not: "a list" });
    await expect(bad.client.fetchTodos()).rejects.toMatchObject({ status: 502 });

    const denied = new MockGitLab();
    denied.override = () => Response.json({ message: "401 Unauthorized" }, { status: 401 });
    await expect(makeClient(denied).client.fetchTodos()).rejects.toMatchObject({ status: 401 });
  });

  it("does not retry a rate-limited read", async () => {
    const gitlab = new MockGitLab();
    gitlab.rateLimit = { count: 1, retryAfter: "1" };
    const { client, sleep } = makeClient(gitlab);
    await expect(client.fetchTodos()).rejects.toMatchObject({ status: 429 });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("marks a to-do as done with a POST", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => (r.path === "/api/v4/todos/5/mark_as_done" ? Response.json({ id: 5, state: "done" }) : undefined);
    await makeClient(gitlab).client.markTodoDone(5);
    expect(gitlab.requests.map((r) => [r.method, r.path])).toEqual([["POST", "/api/v4/todos/5/mark_as_done"]]);

    const denied = new MockGitLab();
    denied.override = () => Response.json({ message: "403 Forbidden" }, { status: 403 });
    await expect(makeClient(denied).client.markTodoDone(5)).rejects.toMatchObject({ status: 403 });
  });
});

describe("merge requests of a project", () => {
  const mr = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    iid: id,
    project_id: 7,
    title: `MR ${id}`,
    draft: false,
    author: { username: "ann" },
    assignees: [{ username: "bob" }],
    reviewers: [{ username: "cy" }, { name: "no username" }],
    references: { short: `!${id}`, full: `g/p7!${id}` },
    web_url: `https://gitlab.example.com/g/p7/-/merge_requests/${id}`,
    created_at: "2025-03-01T08:00:00+02:00",
    updated_at: "2025-03-04T08:20:30Z",
    ...extra,
  });

  async function pagesOf(client: GitLabClient) {
    const pages: { items: RawMergeRequest[]; total: number | null }[] = [];
    for await (const page of client.listMergeRequestPages(7)) pages.push(page);
    return pages;
  }

  it("yields one page at a time with its X-Total, newest update first by request", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = (r) => {
      const page = Number(r.params.get("page"));
      return Response.json([mr(page)], { headers: { "X-Total": "2", ...(page < 2 ? { "X-Next-Page": "2" } : {}) } });
    };
    const { client } = makeClient(gitlab);

    const pages = await pagesOf(client);

    expect(pages.map((p) => [p.total, p.items.map((m) => m.id)])).toEqual([[2, [1]], [2, [2]]]);
    expect(gitlab.requests.map((r) => [r.path, Object.fromEntries(r.params)])).toEqual([
      ["/api/v4/projects/7/merge_requests", { state: "opened", order_by: "updated_at", sort: "desc", per_page: "100", page: "1" }],
      ["/api/v4/projects/7/merge_requests", { state: "opened", order_by: "updated_at", sort: "desc", per_page: "100", page: "2" }],
    ]);
  });

  it("reads nothing more once the caller stops after the first page", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () => Response.json([mr(1)], { headers: { "X-Total": "9", "X-Next-Page": "2" } });
    const { client } = makeClient(gitlab);

    for await (const page of client.listMergeRequestPages(7)) {
      expect(page.total).toBe(9);
      break;
    }

    expect(gitlab.requests).toHaveLength(1);
  });

  it("maps a merge request and skips one that fails validation", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () =>
      Response.json([mr(1, { draft: true }), mr(2, { title: 5 }), mr(3, { author: null, reviewers: undefined, web_url: null })]);
    const { client } = makeClient(gitlab);

    const [page] = (await pagesOf(client)).map((p) => p.items);

    expect(page?.map((m) => m.id)).toEqual([1, 3]);
    expect(page?.[0]).toEqual({
      id: 1,
      iid: 1,
      project_id: 7,
      title: "MR 1",
      draft: true,
      author: "ann",
      assignees: ["bob"],
      reviewers: ["cy"],
      reference: "g/p7!1",
      web_url: "https://gitlab.example.com/g/p7/-/merge_requests/1",
      created_at: "2025-03-01T06:00:00.000Z",
      updated_at: "2025-03-04T08:20:30.000Z",
      issue_ids: [],
      issues_updated_at: null,
    });
    expect(page?.[1]).toMatchObject({ author: null, reviewers: [], web_url: null });
  });

  it("gives no total when GitLab omits X-Total", async () => {
    const gitlab = new MockGitLab();
    gitlab.override = () => Response.json([]);
    expect((await pagesOf(makeClient(gitlab).client)).map((p) => p.total)).toEqual([null]);
  });

  describe("issue ids", () => {
    it("reads every page of related issues and skips entries without an integer id", async () => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) => {
        if (r.path !== "/api/v4/projects/7/merge_requests/3/related_issues") return undefined;
        return r.params.get("page") === "1"
          ? Response.json([{ id: 11 }, { id: "JIRA-1" }], { headers: { "X-Next-Page": "2" } })
          : Response.json([{ id: 12 }, { title: "no id" }]);
      };

      expect(await makeClient(gitlab).client.listMergeRequestIssueIds(7, 3)).toEqual([11, 12]);
      expect(gitlab.requests.map((r) => r.path)).toEqual([
        "/api/v4/projects/7/merge_requests/3/related_issues",
        "/api/v4/projects/7/merge_requests/3/related_issues",
      ]);
    });

    it("falls back to closes_issues on a 404, and to none on a second 404", async () => {
      const gitlab = new MockGitLab();
      gitlab.override = (r) =>
        r.path.endsWith("/closes_issues") ? Response.json([{ id: 21 }]) : Response.json({ message: "404 Not Found" }, { status: 404 });
      expect(await makeClient(gitlab).client.listMergeRequestIssueIds(7, 3)).toEqual([21]);

      const none = new MockGitLab();
      none.override = () => Response.json({ message: "404 Not Found" }, { status: 404 });
      expect(await makeClient(none).client.listMergeRequestIssueIds(7, 3)).toEqual([]);
      expect(none.requests.map((r) => r.path.split("/").pop())).toEqual(["related_issues", "closes_issues"]);
    });

    it("does not fall back on another error", async () => {
      const gitlab = new MockGitLab();
      gitlab.override = () => Response.json({ message: "403 Forbidden" }, { status: 403 });
      await expect(makeClient(gitlab).client.listMergeRequestIssueIds(7, 3)).rejects.toMatchObject({ status: 403 });
      expect(gitlab.requests).toHaveLength(1);
    });
  });
});
