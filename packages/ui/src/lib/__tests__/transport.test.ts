import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError, HttpTransport, parseIssueConflict, type InsightsTransport } from "../transport";
import type { RuleSetBody } from "../types";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubTransport(overrides: Partial<InsightsTransport>): InsightsTransport {
  return overrides as InsightsTransport;
}

describe("api.ts delegation", () => {
  const original = api.getTransport();
  afterEach(() => api.setTransport(original));

  it("defaults to an HttpTransport", () => {
    expect(original).toBeInstanceOf(HttpTransport);
  });

  it("delegates every call to the transport set with setTransport", async () => {
    const fetchRules = vi.fn().mockResolvedValue({ rule_sets: [] });
    const importRuleText = vi.fn().mockResolvedValue({ ok: true });
    const fetchIssueDetail = vi.fn().mockResolvedValue({});
    const searchIssueTextIds = vi.fn().mockResolvedValue({ hits: [{ id: 1 }] });
    const fetchIssueTextSnippets = vi.fn().mockResolvedValue({ snippets: [{ id: 1, snippet: "s" }] });
    const transport = stubTransport({
      fetchRules,
      importRuleText,
      fetchIssueDetail,
      searchIssueTextIds,
      fetchIssueTextSnippets,
    });
    api.setTransport(transport);

    expect(api.getTransport()).toBe(transport);
    await api.fetchRules();
    await api.importRuleText("team", "team: x\n");
    const signal = new AbortController().signal;
    await api.fetchIssueDetail(3, 7, signal);

    expect(fetchRules).toHaveBeenCalledTimes(1);
    expect(importRuleText).toHaveBeenCalledWith("team", "team: x\n");
    expect(fetchIssueDetail).toHaveBeenCalledWith(3, 7, signal);
    expect(await api.searchIssueTextIds("abc")).toEqual({ hits: [{ id: 1 }] });
    expect(searchIssueTextIds).toHaveBeenCalledWith("abc");
    expect(await api.fetchIssueTextSnippets("abc", [1, 2])).toEqual({ snippets: [{ id: 1, snippet: "s" }] });
    expect(fetchIssueTextSnippets).toHaveBeenCalledWith("abc", [1, 2]);
  });

  it("re-exports ApiError from the transport module", () => {
    expect(api.ApiError).toBe(ApiError);
  });
});

describe("HttpTransport", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("sends JSON requests with credentials to the same-origin API by default", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ authenticated: true }));
    await new HttpTransport().adminLogin("pw");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/login");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ password: "pw" }));
    expect(init.credentials).toBe("include");
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("prefixes the base URL and drops a trailing slash", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ rule_sets: [] }));
    await new HttpTransport("https://insights.example.com/").fetchRules();
    expect(fetchMock.mock.calls[0][0]).toBe("https://insights.example.com/api/rules");
  });

  it("adds the GitLab token header from browser storage on issue calls", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-1");
    fetchMock.mockResolvedValue(jsonResponse({}));
    await new HttpTransport().postIssueNote(3, 7, "hello");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/gitlab/projects/3/issues/7/notes");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-GitLab-Token": "glpat-1" });
    expect(init.body).toBe(JSON.stringify({ body: "hello" }));
  });

  it("encodes rule names and posts imports to the import endpoint", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await new HttpTransport().importRuleText("a b", "team: x\n");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/rules/a%20b/import");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ text: "team: x\n" }));
  });

  it("turns error bodies into ApiError with status and problems", async () => {
    const problems = [{ path: "team", message: "Required" }];
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: { message: "1 problem needs fixing", problems } }, 422),
    );
    const err = await new HttpTransport().importRuleText("x", "").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(422);
    expect((err as ApiError).message).toBe("1 problem needs fixing");
    expect((err as ApiError).problems).toEqual(problems);
  });

  it("carries the conflict of a 409 on the ApiError", async () => {
    const conflict = { field: "weight", current: 5 };
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: { message: "This field was changed in GitLab since you opened it.", conflict } }, 409),
    );
    const err = await new HttpTransport().updateIssueWeight(3, 7, 1, null).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, conflict });
  });

  it("keeps a conflict only when its current value has the type of its field", () => {
    const ada = { id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: "https://x/ada" };
    const valid = [
      { field: "assignees", current: [ada] },
      { field: "assignees", current: [] },
      { field: "milestone", current: { id: 5, title: "Sprint" } },
      { field: "milestone", current: null },
      { field: "due_date", current: "2030-01-01" },
      { field: "due_date", current: null },
      { field: "weight", current: 0 },
      { field: "weight", current: null },
      { field: "title", current: "T" },
    ];
    for (const conflict of valid) expect(parseIssueConflict(conflict), JSON.stringify(conflict)).toEqual(conflict);

    const invalid = [
      undefined,
      null,
      "x",
      [],
      { field: "state", current: "closed" },
      { field: "assignees", current: "ada" },
      { field: "assignees", current: [{ id: "5", name: "Ada", username: "ada", avatar_url: null, web_url: null }] },
      { field: "assignees", current: [{ id: 5, name: "Ada" }] },
      { field: "milestone", current: { id: 5 } },
      { field: "milestone", current: 5 },
      { field: "due_date", current: 20300101 },
      { field: "due_date" },
      { field: "weight", current: "5" },
      { field: "title", current: null },
    ];
    for (const conflict of invalid) expect(parseIssueConflict(conflict), JSON.stringify(conflict)).toBeUndefined();
  });

  it("treats a 409 whose conflict is malformed as an ordinary error", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: { message: "Changed.", conflict: { field: "weight", current: "5" } } }, 409),
    );
    const err = await new HttpTransport().updateIssueWeight(3, 7, 1, null).catch((e: unknown) => e);

    expect(err).toMatchObject({ status: 409, message: "Changed." });
    expect((err as ApiError).conflict).toBeUndefined();
  });

  it("sends the value the editor started from, and nothing when none is given", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({})));
    const http = new HttpTransport();
    await http.updateIssueAssignees(3, 7, [4], [5]);
    await http.updateIssueMilestone(3, 7, null, 9);
    await http.updateIssueDueDate(3, 7, "2030-01-02", null);
    await http.updateIssueTitle(3, 7, "New", "Old");
    await http.updateIssueWeight(3, 7, 2, null);
    await http.updateIssueWeight(3, 7, 2);

    const bodies = fetchMock.mock.calls.map(([, init]) => (init as RequestInit).body);
    expect(bodies).toEqual([
      JSON.stringify({ assignee_ids: [4], expected_assignee_ids: [5] }),
      JSON.stringify({ milestone_id: null, expected_milestone_id: 9 }),
      JSON.stringify({ due_date: "2030-01-02", expected_due_date: null }),
      JSON.stringify({ title: "New", expected_title: "Old" }),
      JSON.stringify({ weight: 2, expected_weight: null }),
      JSON.stringify({ weight: 2 }),
    ]);
  });

  it("reads the message of a validation list without the Value error prefix", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: [{ msg: "Value error, Comment body must not be blank." }] }, 422),
    );
    const err = await new HttpTransport().postIssueNote(3, 4, " ").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, message: "Comment body must not be blank." });
  });

  it("reads the error body of a failed upload", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: "Only image uploads can be shown in Insights for GitLab." }, 415),
    );
    await expect(new HttpTransport().fetchIssueUpload(3, "abc", "x.png")).rejects.toMatchObject({
      status: 415,
      message: "Only image uploads can be shown in Insights for GitLab.",
    });
  });

  it("returns upload bytes as a Blob and maps failures to ApiError", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
    );
    const blob = await new HttpTransport().fetchIssueUpload(3, "abc", "a b.png");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/gitlab/projects/3/uploads/abc/a%20b.png");
    expect(blob.size).toBe(3);

    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 404 }));
    await expect(new HttpTransport().fetchIssueUpload(3, "abc", "x.png")).rejects.toMatchObject({
      status: 404,
    });
  });
});

type Call = {
  run: (t: HttpTransport) => Promise<unknown>;
  url: string;
  init: RequestInit;
};

const JSON_HEADERS = { "Content-Type": "application/json" };
const TOKEN_HEADERS = { ...JSON_HEADERS, "X-GitLab-Token": "tok" };
const ruleBody = { team: "x" } as unknown as RuleSetBody;
const signal = new AbortController().signal;
const NEW_ISSUE = {
  title: "New issue",
  description: "Text",
  labels: ["bug"],
  assignee_ids: [11],
  milestone_id: 4,
  due_date: "2030-05-06",
  weight: 3,
};

/** One entry per InsightsTransport method: adding a method without a case fails type-checking. */
const CALLS: Record<Exclude<keyof InsightsTransport, "subscribeHostEvents">, Call> = {
  fetchDashboard: {
    run: (t) => t.fetchDashboard(),
    url: "/api/dashboard",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  fetchSyncSchedulerStatus: {
    run: (t) => t.fetchSyncSchedulerStatus(),
    url: "/api/sync/status",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  searchIssueText: {
    run: (t) => t.searchIssueText("a b&c"),
    url: "/api/dashboard/search?q=a%20b%26c",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  searchIssueTextIds: {
    run: (t) => t.searchIssueTextIds("a b&c"),
    url: "/api/dashboard/search?q=a%20b%26c&snippets=false",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  fetchIssueTextSnippets: {
    run: (t) => t.fetchIssueTextSnippets("a b&c", [3, 1, 3]),
    url: "/api/dashboard/search/snippets?q=a%20b%26c&ids=3,1,3",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  fetchAdminStatus: {
    run: (t) => t.fetchAdminStatus(),
    url: "/api/admin/status",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  adminLogin: {
    run: (t) => t.adminLogin("pw"),
    url: "/api/admin/login",
    init: {
      method: "POST",
      body: JSON.stringify({ password: "pw" }),
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  adminLogout: {
    run: (t) => t.adminLogout(),
    url: "/api/admin/logout",
    init: { method: "POST", credentials: "include", headers: JSON_HEADERS },
  },
  runCollector: {
    run: (t) => t.runCollector(),
    url: "/api/admin/run/collector",
    init: { method: "POST", credentials: "include", headers: JSON_HEADERS },
  },
  runProcessor: {
    run: (t) => t.runProcessor(),
    url: "/api/admin/run/processor",
    init: { method: "POST", credentials: "include", headers: JSON_HEADERS },
  },
  clearDashboardCache: {
    run: (t) => t.clearDashboardCache(),
    url: "/api/admin/clear-cache",
    init: { method: "POST", credentials: "include", headers: JSON_HEADERS },
  },
  fetchRules: {
    run: (t) => t.fetchRules(),
    url: "/api/rules",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  saveRuleSet: {
    run: (t) => t.saveRuleSet("a b", "rev", ruleBody),
    url: "/api/admin/rules/a%20b",
    init: {
      method: "PUT",
      body: JSON.stringify({ revision: "rev", rule: ruleBody }),
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  previewRuleSet: {
    run: (t) => t.previewRuleSet("a", ruleBody, signal),
    url: "/api/admin/rules/a/preview",
    init: {
      method: "POST",
      body: JSON.stringify({ rule: ruleBody }),
      signal,
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  createRuleSet: {
    run: (t) => t.createRuleSet(ruleBody),
    url: "/api/admin/rules",
    init: {
      method: "POST",
      body: JSON.stringify({ rule: ruleBody }),
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  deleteRuleSet: {
    run: (t) => t.deleteRuleSet("a", "r/1"),
    url: "/api/admin/rules/a?revision=r%2F1",
    init: { method: "DELETE", credentials: "include", headers: JSON_HEADERS },
  },
  fetchRuleVersions: {
    run: (t) => t.fetchRuleVersions("a"),
    url: "/api/admin/rules/a/versions",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  fetchRuleVersion: {
    run: (t) => t.fetchRuleVersion("a", "20260101T000000000000Z"),
    url: "/api/admin/rules/a/versions/20260101T000000000000Z",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  fetchRuleText: {
    run: (t) => t.fetchRuleText("a"),
    url: "/api/rules/a/text",
    init: { credentials: "include", headers: JSON_HEADERS },
  },
  saveRuleText: {
    run: (t) => t.saveRuleText("a", "rev", "team: x\n"),
    url: "/api/admin/rules/a/text",
    init: {
      method: "PUT",
      body: JSON.stringify({ revision: "rev", text: "team: x\n" }),
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  importRuleText: {
    run: (t) => t.importRuleText("a", "team: x\n"),
    url: "/api/admin/rules/a/import",
    init: {
      method: "POST",
      body: JSON.stringify({ text: "team: x\n" }),
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  previewRuleImport: {
    run: (t) => t.previewRuleImport("a", "team: x\n", signal),
    url: "/api/admin/rules/a/import/preview",
    init: {
      method: "POST",
      body: JSON.stringify({ text: "team: x\n" }),
      signal,
      credentials: "include",
      headers: JSON_HEADERS,
    },
  },
  fetchGitLabUser: {
    run: (t) => t.fetchGitLabUser("explicit"),
    url: "/api/gitlab/user",
    init: {
      credentials: "include",
      headers: { ...JSON_HEADERS, "X-GitLab-Token": "explicit" },
    },
  },
  fetchIssueDetail: {
    run: (t) => t.fetchIssueDetail(3, 7, signal),
    url: "/api/gitlab/projects/3/issues/7",
    init: { signal, credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchIssueUpload: {
    run: (t) => t.fetchIssueUpload(3, "abc", "a b.png", signal),
    url: "/api/gitlab/projects/3/uploads/abc/a%20b.png",
    init: { headers: { "X-GitLab-Token": "tok" }, signal },
  },
  fetchProjectLabels: {
    run: (t) => t.fetchProjectLabels(3),
    url: "/api/gitlab/projects/3/labels",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  postIssueNote: {
    run: (t) => t.postIssueNote(3, 7, "hi"),
    url: "/api/gitlab/projects/3/issues/7/notes",
    init: {
      method: "POST",
      body: JSON.stringify({ body: "hi" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  fetchIssueNotesBefore: {
    run: (t) => t.fetchIssueNotesBefore(3, 7, "abc=", signal),
    url: "/api/gitlab/projects/3/issues/7/notes?before=abc%3D",
    init: { signal, credentials: "include", headers: TOKEN_HEADERS },
  },
  replyToIssueNote: {
    run: (t) => t.replyToIssueNote(3, 7, "a".repeat(40), "hi"),
    url: `/api/gitlab/projects/3/issues/7/discussions/${"a".repeat(40)}/notes`,
    init: {
      method: "POST",
      body: JSON.stringify({ body: "hi" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueNote: {
    run: (t) => t.updateIssueNote(3, 7, 42, "edited"),
    url: "/api/gitlab/projects/3/issues/7/notes/42",
    init: {
      method: "PUT",
      body: JSON.stringify({ body: "edited" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  deleteIssueNote: {
    run: (t) => t.deleteIssueNote(3, 7, 42),
    url: "/api/gitlab/projects/3/issues/7/notes/42",
    init: { method: "DELETE", credentials: "include", headers: TOKEN_HEADERS },
  },
  toggleReaction: {
    run: (t) => t.toggleReaction(3, 7, { kind: "issue" }, "rocket"),
    url: "/api/gitlab/projects/3/issues/7/reactions",
    init: {
      method: "POST",
      body: JSON.stringify({ name: "rocket" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueLabels: {
    run: (t) => t.updateIssueLabels(3, 7, ["a"], ["b"]),
    url: "/api/gitlab/projects/3/issues/7/labels",
    init: {
      method: "PUT",
      body: JSON.stringify({ add: ["a"], remove: ["b"] }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  fetchIssueEditState: {
    run: (t) => t.fetchIssueEditState(3, 7),
    url: "/api/gitlab/projects/3/issues/7/edit",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchProjectMembers: {
    run: (t) => t.fetchProjectMembers(3, "a b&c"),
    url: "/api/gitlab/projects/3/members?query=a%20b%26c",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchProjectMilestones: {
    run: (t) => t.fetchProjectMilestones(3),
    url: "/api/gitlab/projects/3/milestones",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchIssueTemplates: {
    run: (t) => t.fetchIssueTemplates(3),
    url: "/api/gitlab/projects/3/templates/issues",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchIssueTemplate: {
    run: (t) => t.fetchIssueTemplate(3, "Bug report"),
    url: "/api/gitlab/projects/3/templates/issues/Bug%20report",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  createIssue: {
    run: (t) => t.createIssue(3, NEW_ISSUE),
    url: "/api/gitlab/projects/3/issues",
    init: {
      method: "POST",
      body: JSON.stringify(NEW_ISSUE),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  fetchProjectMergeRequests: {
    run: (t) => t.fetchProjectMergeRequests(3, "a b&c"),
    url: "/api/gitlab/projects/3/merge-requests?query=a%20b%26c",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchGroupEpics: {
    run: (t) => t.fetchGroupEpics(3, "plat"),
    url: "/api/gitlab/projects/3/epics?query=plat",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchMe: {
    run: (t) => t.fetchMe(),
    url: "/api/gitlab/me",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  fetchTodos: {
    run: (t) => t.fetchTodos(),
    url: "/api/gitlab/todos",
    init: { credentials: "include", headers: TOKEN_HEADERS },
  },
  markTodoDone: {
    run: (t) => t.markTodoDone(12),
    url: "/api/gitlab/todos/12/done",
    init: { method: "POST", credentials: "include", headers: TOKEN_HEADERS },
  },
  previewIssueMarkdown: {
    run: (t) => t.previewIssueMarkdown(3, "**hi**"),
    url: "/api/gitlab/projects/3/markdown",
    init: {
      method: "POST",
      body: JSON.stringify({ text: "**hi**" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueAssignees: {
    run: (t) => t.updateIssueAssignees(3, 7, [4, 5]),
    url: "/api/gitlab/projects/3/issues/7/assignees",
    init: {
      method: "PUT",
      body: JSON.stringify({ assignee_ids: [4, 5] }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueMilestone: {
    run: (t) => t.updateIssueMilestone(3, 7, null),
    url: "/api/gitlab/projects/3/issues/7/milestone",
    init: {
      method: "PUT",
      body: JSON.stringify({ milestone_id: null }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueState: {
    run: (t) => t.updateIssueState(3, 7, "close"),
    url: "/api/gitlab/projects/3/issues/7/state",
    init: {
      method: "PUT",
      body: JSON.stringify({ state_event: "close" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueDueDate: {
    run: (t) => t.updateIssueDueDate(3, 7, null),
    url: "/api/gitlab/projects/3/issues/7/due-date",
    init: {
      method: "PUT",
      body: JSON.stringify({ due_date: null }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueTitle: {
    run: (t) => t.updateIssueTitle(3, 7, "Renamed"),
    url: "/api/gitlab/projects/3/issues/7/title",
    init: {
      method: "PUT",
      body: JSON.stringify({ title: "Renamed" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueWeight: {
    run: (t) => t.updateIssueWeight(3, 7, 0),
    url: "/api/gitlab/projects/3/issues/7/weight",
    init: {
      method: "PUT",
      body: JSON.stringify({ weight: 0 }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  addIssueLink: {
    run: (t) => t.addIssueLink(3, 7, 4, 9, "blocks"),
    url: "/api/gitlab/projects/3/issues/7/links",
    init: {
      method: "POST",
      body: JSON.stringify({ target_project_id: 4, target_issue_iid: 9, link_type: "blocks" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  removeIssueLink: {
    run: (t) => t.removeIssueLink(3, 7, 55),
    url: "/api/gitlab/projects/3/issues/7/links/55",
    init: {
      method: "DELETE",
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  addChildItem: {
    run: (t) => t.addChildItem(3, 7, 8),
    url: "/api/gitlab/projects/3/issues/7/children",
    init: {
      method: "POST",
      body: JSON.stringify({ child_iid: 8 }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  createChildTask: {
    run: (t) => t.createChildTask(3, 7, "New task"),
    url: "/api/gitlab/projects/3/issues/7/children/new",
    init: {
      method: "POST",
      body: JSON.stringify({ title: "New task" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  removeChildItem: {
    run: (t) => t.removeChildItem(3, 7, 8),
    url: "/api/gitlab/projects/3/issues/7/children/8",
    init: {
      method: "DELETE",
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  updateIssueDescription: {
    run: (t) => t.updateIssueDescription(3, 7, "text", "2026-01-02T00:00:00.000Z"),
    url: "/api/gitlab/projects/3/issues/7/description",
    init: {
      method: "PUT",
      body: JSON.stringify({ description: "text", updated_at: "2026-01-02T00:00:00.000Z" }),
      credentials: "include",
      headers: TOKEN_HEADERS,
    },
  },
  syncProject: {
    run: (t) => t.syncProject(3),
    url: "/api/gitlab/projects/3/sync",
    init: { method: "POST", credentials: "include", headers: TOKEN_HEADERS },
  },
};

describe("HttpTransport request shapes", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem("insights_gitlab_token", "tok");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each(Object.entries(CALLS))("%s sends the documented request", async (_name, call) => {
    await call.run(new HttpTransport());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([call.url, call.init]);
  });

  it("covers every transport method", () => {
    const methods = Object.getOwnPropertyNames(HttpTransport.prototype).filter(
      (n) => n !== "constructor" && n !== "request",
    );
    expect(Object.keys(CALLS).sort()).toEqual(methods.sort());
  });

  it("prefixes the base URL on every call", async () => {
    for (const call of Object.values(CALLS)) {
      fetchMock.mockClear();
      await call.run(new HttpTransport("https://insights.example.com"));
      expect(fetchMock.mock.calls[0][0]).toBe(`https://insights.example.com${call.url}`);
    }
  });
});
