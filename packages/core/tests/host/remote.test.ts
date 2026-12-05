import { describe, expect, it, vi } from "vitest";

import type { HttpFetcher } from "../../src/adapters.js";
import { createRemoteHandlers } from "../../src/host/remote.js";
import { TRANSPORT_METHOD_NAMES } from "../../src/host/types.js";

type RemoteFetch = HttpFetcher;

const SERVER = "https://insights.example.com";

const RULE = {
  project_ids: [],
  team: "t",
  classification: [],
  contexts: { rules: [], require_assignment: false },
  workflow: { stages: [] },
  validation: {},
  colors: {},
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A server that answers `/api/health` with `health` and every other path through `route`. */
function server(
  health: unknown,
  route: (call: Call) => Response = () => json({}),
): { fetch: RemoteFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: RemoteFetch = async (url, init) => {
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    return url.endsWith("/api/health") ? json(health) : route(call);
  };
  return { fetch, calls };
}

describe("remote handlers: forwarding", () => {
  it("implements every InsightsTransport method", () => {
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: vi.fn(), token: null });
    expect(Object.keys(handlers).sort()).toEqual([...TRANSPORT_METHOD_NAMES].sort());
  });

  it("forwards calls to the server paths of the HTTP transport", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: `${SERVER}/`, fetch: s.fetch, token: null });

    await handlers.fetchDashboard();
    await handlers.searchIssueText("a b&c");
    await handlers.searchIssueTextIds("a b&c");
    await handlers.fetchIssueTextSnippets("a b&c", [3, 1, 3]);
    await handlers.saveRuleSet("my-rules", "rev1", RULE as never);
    await handlers.deleteRuleSet("default", "r 2");
    await handlers.previewRuleImport("new", "team: x");
    await handlers.runCollector();

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "GET /api/dashboard",
      "GET /api/dashboard/search?q=a%20b%26c",
      "GET /api/dashboard/search?q=a%20b%26c&snippets=false",
      "GET /api/dashboard/search/snippets?q=a%20b%26c&ids=3,1,3",
      "PUT /api/admin/rules/my-rules",
      "DELETE /api/admin/rules/default?revision=r%202",
      "POST /api/admin/rules/new/import/preview",
      "POST /api/admin/run/collector",
    ]);
    expect(requests[4]?.body).toMatchObject({ revision: "rev1", rule: { team: "t" } });
    expect(requests[6]?.body).toEqual({ text: "team: x" });
  });

  it("forwards the issue editors to the server paths of the HTTP transport with the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.fetchIssueEditState(1, 2);
    await handlers.fetchProjectMembers(1, "a b&c");
    await handlers.fetchProjectMilestones(1, "webview-pat");
    await handlers.previewIssueMarkdown(1, "# hi");
    await handlers.updateIssueAssignees(1, 2, [5]);
    await handlers.updateIssueMilestone(1, 2, null);
    await handlers.updateIssueState(1, 2, "close");
    await handlers.updateIssueDueDate(1, 2, "2025-03-04");
    await handlers.updateIssueTitle(1, 2, " New title ");
    await handlers.updateIssueWeight(1, 2, null);
    await handlers.updateIssueDescription(1, 2, "text", "2025-01-01T00:00:00.000Z");

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "GET /api/gitlab/projects/1/issues/2/edit",
      "GET /api/gitlab/projects/1/members?query=a%20b%26c",
      "GET /api/gitlab/projects/1/milestones",
      "POST /api/gitlab/projects/1/markdown",
      "PUT /api/gitlab/projects/1/issues/2/assignees",
      "PUT /api/gitlab/projects/1/issues/2/milestone",
      "PUT /api/gitlab/projects/1/issues/2/state",
      "PUT /api/gitlab/projects/1/issues/2/due-date",
      "PUT /api/gitlab/projects/1/issues/2/title",
      "PUT /api/gitlab/projects/1/issues/2/weight",
      "PUT /api/gitlab/projects/1/issues/2/description",
    ]);
    expect(requests.slice(3).map((c) => c.body)).toEqual([
      { text: "# hi" },
      { assignee_ids: [5] },
      { milestone_id: null },
      { state_event: "close" },
      { due_date: "2025-03-04" },
      { title: "New title" },
      { weight: null },
      { description: "text", updated_at: "2025-01-01T00:00:00.000Z" },
    ]);
    expect(requests.map((c) => c.headers["X-GitLab-Token"])).toEqual([
      ...Array<string>(2).fill("profile-pat"),
      "webview-pat",
      ...Array<string>(8).fill("profile-pat"),
    ]);
  });

  it("forwards the templates and the new issue to the server with the checked fields and the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.fetchIssueTemplates(1);
    await handlers.fetchIssueTemplate(1, "Bug report/x", "webview-pat");
    await handlers.createIssue(1, { title: "  New issue " } as never);
    await handlers.createIssue(1, {
      title: "Full",
      description: "Text",
      labels: ["bug"],
      assignee_ids: [5],
      milestone_id: 31,
      due_date: "2030-05-06",
      weight: 0,
    });

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "GET /api/gitlab/projects/1/templates/issues",
      "GET /api/gitlab/projects/1/templates/issues/Bug%20report%2Fx",
      "POST /api/gitlab/projects/1/issues",
      "POST /api/gitlab/projects/1/issues",
    ]);
    expect(requests.slice(2).map((c) => c.body)).toEqual([
      { title: "New issue", description: "", labels: [], assignee_ids: [], milestone_id: null, due_date: null, weight: null },
      { title: "Full", description: "Text", labels: ["bug"], assignee_ids: [5], milestone_id: 31, due_date: "2030-05-06", weight: 0 },
    ]);
    expect(requests.map((c) => c.headers["X-GitLab-Token"])).toEqual(["profile-pat", "webview-pat", "profile-pat", "profile-pat"]);
  });

  it("sends the value the editor started from as expected_* and nothing when none is given", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.updateIssueAssignees(1, 2, [5], { value: [6] });
    await handlers.updateIssueMilestone(1, 2, null, { value: 31 });
    await handlers.updateIssueDueDate(1, 2, "2025-03-04", { value: null });
    await handlers.updateIssueTitle(1, 2, " New ", { value: " Old " });
    await handlers.updateIssueWeight(1, 2, 3, { value: null });
    await handlers.updateIssueWeight(1, 2, 3, null);

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => c.body)).toEqual([
      { assignee_ids: [5], expected_assignee_ids: [6] },
      { milestone_id: null, expected_milestone_id: 31 },
      { due_date: "2025-03-04", expected_due_date: null },
      { title: "New", expected_title: "Old" },
      { weight: 3, expected_weight: null },
      { weight: 3 },
    ]);
  });

  it("keeps the conflict of a 409 and drops one that is malformed", async () => {
    const conflict = { field: "milestone", current: { id: 5, title: "Sprint 5" } };
    const answer = (detail: unknown) =>
      createRemoteHandlers({
        baseUrl: SERVER,
        fetch: server({ api_version: "1" }, () => json({ detail }, 409)).fetch,
        token: "profile-pat",
      });

    await expect(
      answer({ message: "This field was changed in GitLab since you opened it.", conflict }).updateIssueMilestone(1, 2, null),
    ).rejects.toMatchObject({ status: 409, message: "This field was changed in GitLab since you opened it.", conflict });
    for (const bad of [
      { field: "state", current: 1 },
      { field: "milestone", current: { id: "5", title: "S" } },
      { field: "milestone", current: 5 },
      { field: "assignees", current: [{ id: 5 }] },
      { field: "weight", current: "5" },
      { field: "due_date", current: 20300101 },
      { field: "title", current: null },
    ]) {
      const malformed = await answer({ message: "x", conflict: bad })
        .updateIssueMilestone(1, 2, null)
        .catch((e: unknown) => e);
      expect(malformed, JSON.stringify(bad)).toMatchObject({ status: 409, message: "x" });
      expect((malformed as { conflict?: unknown }).conflict).toBeUndefined();
    }
  });

  it("forwards note replies, edits, deletes and older-note reads to the server paths with the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });
    const thread = "e".repeat(40);

    await handlers.replyToIssueNote(1, 2, thread, "re");
    await handlers.updateIssueNote(1, 2, 42, "edited");
    await handlers.deleteIssueNote(1, 2, 42);
    await handlers.fetchIssueNotesBefore(1, 2, "ab+/=", "webview-pat");

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      `POST /api/gitlab/projects/1/issues/2/discussions/${thread}/notes`,
      "PUT /api/gitlab/projects/1/issues/2/notes/42",
      "DELETE /api/gitlab/projects/1/issues/2/notes/42",
      "GET /api/gitlab/projects/1/issues/2/notes?before=ab%2B%2F%3D",
    ]);
    expect(requests.slice(0, 2).map((c) => c.body)).toEqual([{ body: "re" }, { body: "edited" }]);
    expect(requests.map((c) => c.headers["X-GitLab-Token"])).toEqual([
      "profile-pat",
      "profile-pat",
      "profile-pat",
      "webview-pat",
    ]);
  });

  it("forwards link and child item changes to the server paths with the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.addIssueLink(1, 2, 8, 4, "blocks");
    await handlers.removeIssueLink(1, 2, 55);
    await handlers.addChildItem(1, 2, 3);
    await handlers.createChildTask(1, 2, "  New task ");
    await handlers.removeChildItem(1, 2, 3);

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "POST /api/gitlab/projects/1/issues/2/links",
      "DELETE /api/gitlab/projects/1/issues/2/links/55",
      "POST /api/gitlab/projects/1/issues/2/children",
      "POST /api/gitlab/projects/1/issues/2/children/new",
      "DELETE /api/gitlab/projects/1/issues/2/children/3",
    ]);
    expect(requests.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
      { target_project_id: 8, target_issue_iid: 4, link_type: "blocks" },
      { child_iid: 3 },
      { title: "New task" },
    ]);
    expect(requests.every((c) => c.headers["X-GitLab-Token"] === "profile-pat")).toBe(true);
  });

  it("forwards reactions and the merge request and epic searches to the server paths with the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.toggleReaction(1, 2, { kind: "issue" }, "rocket");
    await handlers.toggleReaction(1, 2, { kind: "note", note_id: 42 }, "+1", "webview-pat");
    await handlers.fetchProjectMergeRequests(1, "a b&c");
    await handlers.fetchGroupEpics(1, "plat", "webview-pat");

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "POST /api/gitlab/projects/1/issues/2/reactions",
      "POST /api/gitlab/projects/1/issues/2/reactions",
      "GET /api/gitlab/projects/1/merge-requests?query=a%20b%26c",
      "GET /api/gitlab/projects/1/epics?query=plat",
    ]);
    expect(requests.slice(0, 2).map((c) => c.body)).toEqual([{ name: "rocket" }, { name: "+1", note_id: 42 }]);
    expect(requests.map((c) => c.headers["X-GitLab-Token"])).toEqual(["profile-pat", "webview-pat", "profile-pat", "webview-pat"]);
  });

  it("forwards the user, the to-dos and the to-do action to the server paths with the token", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });

    await handlers.fetchMe();
    await handlers.fetchTodos("webview-pat");
    await handlers.markTodoDone(12, "webview-pat");

    const requests = s.calls.filter((c) => !c.url.endsWith("/api/health"));
    expect(requests.map((c) => `${c.method} ${c.url.slice(SERVER.length)}`)).toEqual([
      "GET /api/gitlab/me",
      "GET /api/gitlab/todos",
      "POST /api/gitlab/todos/12/done",
    ]);
    expect(requests.map((c) => c.headers["X-GitLab-Token"])).toEqual(["profile-pat", "webview-pat", "webview-pat"]);
    for (const id of [0, -3, 1.5, "1/../x" as never]) await expect(handlers.markTodoDone(id)).rejects.toMatchObject({ status: 422 });
    expect(s.calls.filter((c) => !c.url.endsWith("/api/health"))).toHaveLength(3);
  });

  it("shows the server's 409 message for a stale description", async () => {
    const message = "This issue was changed in GitLab since you opened it. Reload to see the latest version.";
    const s = server({ api_version: "1" }, () => json({ detail: message }, 409));
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "pat" });

    await expect(handlers.updateIssueDescription(1, 2, "x", "2025-01-01T00:00:00Z")).rejects.toMatchObject({
      status: 409,
      message,
    });
  });

  it("checks /api/health once before the first call", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });
    await handlers.fetchDashboard();
    await handlers.fetchRules();
    expect(s.calls.filter((c) => c.url.endsWith("/api/health"))).toHaveLength(1);
    expect(s.calls[0]?.url).toBe(`${SERVER}/api/health`);
  });

  it("sends the webview's token, else the profile token, as X-GitLab-Token on GitLab calls only", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "profile-pat" });
    await handlers.fetchRules();
    await handlers.fetchIssueDetail(1, 2);
    await handlers.fetchIssueDetail(1, 2, "webview-pat");
    await handlers.fetchGitLabUser("typed-token");
    await handlers.fetchProjectLabels(1, "  ");

    const rules = s.calls.find((c) => c.url.endsWith("/api/rules"));
    const details = s.calls.filter((c) => c.url.endsWith("/issues/2"));
    const user = s.calls.find((c) => c.url.endsWith("/api/gitlab/user"));
    const labels = s.calls.find((c) => c.url.endsWith("/labels"));
    expect(rules?.headers["X-GitLab-Token"]).toBeUndefined();
    expect(details.map((c) => c.headers["X-GitLab-Token"])).toEqual(["profile-pat", "webview-pat"]);
    expect(user?.headers["X-GitLab-Token"]).toBe("typed-token");
    expect(labels?.headers["X-GitLab-Token"]).toBe("profile-pat");
  });

  it("sends no token header when neither the webview nor the profile has one", async () => {
    const s = server({ api_version: "1" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });
    await handlers.fetchIssueDetail(1, 2, null);
    expect(s.calls.at(-1)?.headers["X-GitLab-Token"]).toBeUndefined();
  });

  it("maps server errors to status, message, and problems", async () => {
    const s = server({ api_version: "1" }, (call) =>
      call.url.endsWith("/api/admin/rules")
        ? json({ detail: { message: "1 problem needs fixing", problems: [{ path: "team", message: "bad" }] } }, 422)
        : json({ detail: "Admin authentication required." }, 401),
    );
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });

    await expect(handlers.createRuleSet(RULE as never)).rejects.toMatchObject({
      status: 422,
      message: "1 problem needs fixing",
      problems: [{ path: "team", message: "bad" }],
    });
    await expect(handlers.runProcessor()).rejects.toMatchObject({
      status: 401,
      message: "Admin authentication required.",
    });
  });

  it("takes the message of a 422 validation list from its first item", async () => {
    const s = server({ api_version: "1" }, () =>
      json({ detail: [{ loc: ["body", "x"], msg: "Field required", type: "missing" }, { msg: "second" }] }, 422),
    );
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });
    await expect(handlers.runProcessor()).rejects.toMatchObject({ status: 422, message: "Field required" });

    const prefixed = server({ api_version: "1" }, () =>
      json({ detail: [{ msg: "Value error, Comment body must not be blank." }] }, 422),
    );
    const bare = createRemoteHandlers({ baseUrl: SERVER, fetch: prefixed.fetch, token: null });
    await expect(bare.runProcessor()).rejects.toMatchObject({
      status: 422,
      message: "Comment body must not be blank.",
    });

    const empty = server({ api_version: "1" }, () => json({ detail: [] }, 422));
    const other = createRemoteHandlers({ baseUrl: SERVER, fetch: empty.fetch, token: null });
    await expect(other.runProcessor()).rejects.toMatchObject({ status: 422, message: "Request failed (422)" });
  });

  it("returns uploads as base64", async () => {
    const s = server({ api_version: "1" }, () =>
      new Response(Uint8Array.from([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
    );
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });
    expect(await handlers.fetchIssueUpload(1, "a".repeat(32), "a b.png")).toEqual({
      base64: "AQID",
      contentType: "image/png",
    });
    expect(s.calls.at(-1)?.url).toContain("/uploads/");
    expect(s.calls.at(-1)?.url.endsWith("a%20b.png")).toBe(true);
  });
});

describe("remote handlers: admin session cookie", () => {
  it("keeps the login cookie in memory, sends it, and drops it on logout", async () => {
    const s = server({ api_version: "1" }, (call) => {
      if (call.url.endsWith("/api/admin/login")) {
        return json({ authenticated: true }, 200, {
          "Set-Cookie": "insights_admin_session=tok123; HttpOnly; Path=/; SameSite=lax",
        });
      }
      if (call.url.endsWith("/api/admin/logout")) {
        return json({ authenticated: false }, 200, {
          "Set-Cookie":
            'insights_admin_session=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; SameSite=lax',
        });
      }
      return json({ authenticated: call.headers.Cookie === "insights_admin_session=tok123" });
    });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });

    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: false });
    await handlers.adminLogin("secret");
    expect(s.calls.at(-1)?.body).toEqual({ password: "secret" });
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: true });

    await handlers.adminLogout();
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: false });
  });
});

describe("remote handlers: a host that hides Set-Cookie", () => {
  function loginServer(): (call: Call) => Response {
    return (call) =>
      call.url.endsWith("/api/admin/login")
        ? json({ authenticated: true }, 200, { "Set-Cookie": "insights_admin_session=tok123; Path=/" })
        : json({ authenticated: call.headers.Cookie === "insights_admin_session=tok123" });
  }

  /** Like the Tauri HTTP client: a cookie jar in the host, and a `Response` that does not expose the header. */
  function jarFetch(inner: RemoteFetch): { fetch: RemoteFetch; sent: (string | undefined)[] } {
    let jar: string | null = null;
    const sent: (string | undefined)[] = [];
    const fetch: RemoteFetch = async (url, init) => {
      const headers = { ...(init?.headers as Record<string, string> | undefined) };
      sent.push(headers.Cookie);
      if (jar !== null && headers.Cookie === undefined) headers.Cookie = jar;
      const response = await inner(url, { ...init, headers });
      const cookie = response.headers.get("set-cookie");
      if (cookie !== null) jar = cookie.split(";")[0] ?? null;
      const hidden = new Headers(response.headers);
      hidden.delete("set-cookie");
      return new Response(await response.text(), { status: response.status, headers: hidden });
    };
    return { fetch, sent };
  }

  it("works through the host's cookie store: login succeeds and core sends no cookie itself", async () => {
    const s = server({ api_version: "1" }, loginServer());
    const jar = jarFetch(s.fetch);
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: jar.fetch, token: null });

    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: false });
    expect(await handlers.adminLogin("secret")).toEqual({ authenticated: true });
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: true });
    expect(jar.sent.every((cookie) => cookie === undefined)).toBe(true);
  });

  it("reads the cookie through get('set-cookie') when getSetCookie does not exist", async () => {
    const s = server({ api_version: "1" }, loginServer());
    const legacy: RemoteFetch = async (url, init) => {
      const response = await s.fetch(url, init);
      const headers = new Headers(response.headers);
      Object.defineProperty(headers, "getSetCookie", { value: undefined });
      Object.defineProperty(response, "headers", { value: headers });
      return response;
    };
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: legacy, token: null });

    await handlers.adminLogin("secret");
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: true });
  });

  it("does not fail when the response has no cookie support at all", async () => {
    const s = server({ api_version: "1" }, () => json({ authenticated: false }));
    const bare: RemoteFetch = async (url, init) => {
      const response = await s.fetch(url, init);
      const headers = new Headers(response.headers);
      Object.defineProperty(headers, "getSetCookie", { value: undefined });
      Object.defineProperty(response, "headers", { value: headers });
      return response;
    };
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: bare, token: null });
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: false });
  });
});

describe("remote handlers: api_version check", () => {
  it("rejects a server with another API version without sending the call", async () => {
    const s = server({ api_version: "2" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });

    await expect(handlers.fetchDashboard()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("API version 2"),
    });
    expect(s.calls).toHaveLength(1);
  });

  it("rejects a server that reports no API version", async () => {
    const s = server({ status: "ok" });
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: null });
    await expect(handlers.fetchDashboard()).rejects.toMatchObject({
      message: expect.stringContaining("does not report an API version"),
    });
  });

  it("reports an unreachable server and retries the check on the next call", async () => {
    let up = false;
    const fetch: RemoteFetch = async (url) => {
      if (!up) throw new Error("connect ECONNREFUSED");
      return url.endsWith("/api/health") ? json({ api_version: "1" }) : json({ issues: [] });
    };
    const handlers = createRemoteHandlers({ baseUrl: SERVER, fetch, token: null });

    await expect(handlers.fetchDashboard()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("ECONNREFUSED"),
    });
    up = true;
    await expect(handlers.fetchDashboard()).resolves.toEqual({ issues: [] });
  });
});

describe("remote handlers: argument validation", () => {
  const SECRET = "0123456789abcdef0123456789abcdef";

  function guarded() {
    const s = server({ api_version: "1" });
    return { s, handlers: createRemoteHandlers({ baseUrl: SERVER, fetch: s.fetch, token: "pat" }) };
  }

  it("rejects ids that could change the request path before any request is made", async () => {
    const { s, handlers } = guarded();
    for (const bad of ["../../admin", "1/../2", 0, -1, 1.5, NaN, 2 ** 60, null, undefined, {}]) {
      await expect(handlers.fetchIssueDetail(bad as never, 1), String(bad)).rejects.toMatchObject({
        status: 422,
      });
      await expect(handlers.fetchProjectLabels(bad as never), String(bad)).rejects.toMatchObject({
        status: 422,
      });
      await expect(handlers.syncProject(bad as never), String(bad)).rejects.toMatchObject({ status: 422 });
    }
    await expect(handlers.fetchIssueDetail(1, "x" as never)).rejects.toMatchObject({ status: 422 });
    expect(s.calls).toEqual([]);
  });

  it("rejects a bad new issue or template key before any request", async () => {
    const { s, handlers } = guarded();
    const fields = { title: "T", description: "", labels: [], assignee_ids: [], milestone_id: null, due_date: null, weight: null };
    const bad = [
      handlers.createIssue(0, fields),
      handlers.createIssue(1, null as never),
      handlers.createIssue(1, {} as never),
      handlers.createIssue(1, { ...fields, title: " " }),
      handlers.createIssue(1, { ...fields, title: "x".repeat(256) }),
      handlers.createIssue(1, { ...fields, description: 5 as never }),
      handlers.createIssue(1, { ...fields, labels: "bug" as never }),
      handlers.createIssue(1, { ...fields, assignee_ids: [0] }),
      handlers.createIssue(1, { ...fields, assignee_ids: [5, 5] }),
      handlers.createIssue(1, { ...fields, milestone_id: 0 }),
      handlers.createIssue(1, { ...fields, due_date: "2025-02-30" }),
      handlers.createIssue(1, { ...fields, weight: -1 }),
      handlers.fetchIssueTemplates("../x" as never),
      handlers.fetchIssueTemplate(1, " "),
      handlers.fetchIssueTemplate(1, "x".repeat(256)),
      handlers.fetchIssueTemplate(1, 5 as never),
    ];
    for (const result of await Promise.allSettled(bad)) {
      expect(result).toMatchObject({ status: "rejected", reason: { status: 422 } });
    }
    expect(s.calls).toEqual([]);
  });

  it("rejects bad upload secrets and filenames", async () => {
    const { s, handlers } = guarded();
    for (const secret of ["short", "G".repeat(32), SECRET.toUpperCase(), 5, null]) {
      await expect(handlers.fetchIssueUpload(1, secret as never, "a.png")).rejects.toMatchObject({ status: 422 });
    }
    for (const name of ["", ".", "..", "a/b.png", "a\\b.png", "a\u0000.png", 7, null]) {
      await expect(handlers.fetchIssueUpload(1, SECRET, name as never)).rejects.toMatchObject({ status: 422 });
    }
    expect(s.calls).toEqual([]);
  });

  it("rejects non-string names, texts, tokens, and labels", async () => {
    const { s, handlers } = guarded();
    const bad = [{ toString: () => "x" }, 5, null, ["a"]];
    for (const value of bad) {
      await expect(handlers.fetchRuleText(value as never)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.importRuleText("a", value as never)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.postIssueNote(1, 2, value as never)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.saveRuleText("a", value as never, "t")).rejects.toMatchObject({ status: 422 });
    }
    await expect(handlers.fetchGitLabUser(5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueDetail(1, 2, {} as never)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.updateIssueLabels(1, 2, "a" as never, [])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.updateIssueLabels(1, 2, [1 as never], [])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.saveRuleSet("a", "r", { team: "x" } as never)).rejects.toMatchObject({ status: 422 });
    expect(s.calls).toEqual([]);
  });

  it("forwards two labels of one scope in the add list unchanged", async () => {
    const { s, handlers } = guarded();
    await handlers.updateIssueLabels(1, 2, ["type::bug", "type::feature"], []);
    expect(s.calls.at(-1)?.body).toEqual({ add: ["type::bug", "type::feature"], remove: [] });
  });

  it("rejects bad issue editor arguments before any request", async () => {
    const { s, handlers } = guarded();
    const tooLong = "x".repeat(1_048_577);
    const checks: Promise<unknown>[] = [
      handlers.updateIssueAssignees(1, 2, "5" as never),
      handlers.updateIssueAssignees(1, 2, [0]),
      handlers.updateIssueAssignees(1, 2, [5, 5]),
      handlers.updateIssueAssignees("../1" as never, 2, [5]),
      handlers.updateIssueMilestone(1, 2, 0),
      handlers.updateIssueMilestone(1, 2, "3" as never),
      handlers.updateIssueState(1, 2, "closed" as never),
      handlers.updateIssueDueDate(1, 2, "2025-02-30"),
      handlers.updateIssueDueDate(1, 2, "" as never),
      handlers.updateIssueDueDate(1, 2, undefined as never),
      handlers.updateIssueTitle(1, 2, "  "),
      handlers.updateIssueTitle(1, 2, "x".repeat(256)),
      handlers.updateIssueTitle(1, 2, 5 as never),
      handlers.updateIssueWeight(1, 2, -1),
      handlers.updateIssueWeight(1, 2, 1.5),
      handlers.updateIssueWeight(1, 2, "3" as never),
      handlers.updateIssueAssignees(1, 2, [5], { value: [0] }),
      handlers.updateIssueMilestone(1, 2, null, { value: 0 }),
      handlers.updateIssueDueDate(1, 2, null, { value: "2025-02-30" }),
      handlers.updateIssueTitle(1, 2, "New", { value: "" }),
      handlers.updateIssueWeight(1, 2, null, { value: -1 }),
      handlers.updateIssueWeight(1, 2, null, "3" as never),
      handlers.addIssueLink(1, 2, 0, 4, "relates_to"),
      handlers.addIssueLink(1, 2, 1, 4, "duplicates" as never),
      handlers.removeIssueLink(1, 2, "5" as never),
      handlers.addChildItem(1, 2, 0),
      handlers.removeChildItem(1, 2, 1.5),
      handlers.createChildTask(1, 2, " "),
      handlers.createChildTask(1, 2, "x".repeat(256)),
      handlers.updateIssueDescription(1, 2, tooLong, "2025-01-01T00:00:00Z"),
      handlers.updateIssueDescription(1, 2, "x", "yesterday"),
      handlers.previewIssueMarkdown(1, tooLong),
      handlers.searchIssueText(" "),
      handlers.searchIssueText("x".repeat(501)),
      handlers.searchIssueText(5 as never),
      handlers.searchIssueTextIds(" "),
      handlers.searchIssueTextIds(5 as never),
      handlers.fetchIssueTextSnippets(" ", [1]),
      handlers.fetchIssueTextSnippets("gateway", []),
      handlers.fetchIssueTextSnippets("gateway", [1, "2"] as never),
      handlers.fetchIssueTextSnippets("gateway", [1, 0]),
      handlers.fetchIssueTextSnippets("gateway", Array.from({ length: 201 }, (_, i) => i + 1)),
      handlers.fetchProjectMembers(1, 5 as never),
      handlers.fetchProjectMembers(1, "x".repeat(101)),
      handlers.fetchIssueEditState(1, "x" as never),
      handlers.fetchProjectMilestones(0),
    ];
    for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
    expect(s.calls).toEqual([]);
  });

  it("rejects bad note arguments before any request", async () => {
    const { s, handlers } = guarded();
    const checks: Promise<unknown>[] = [
      handlers.replyToIssueNote(1, 2, "../x", "x"),
      handlers.replyToIssueNote(1, 2, "e".repeat(40), " "),
      handlers.updateIssueNote(1, 2, 0, "x"),
      handlers.updateIssueNote(1, 2, 3, 5 as never),
      handlers.deleteIssueNote(1, 2, "3" as never),
      handlers.fetchIssueNotesBefore(1, 2, "a/../b"),
      handlers.fetchIssueNotesBefore(1, 2, ""),
      handlers.toggleReaction(1, 2, { kind: "issue" }, "Not Valid"),
      handlers.toggleReaction(1, 2, { kind: "issue" }, 5 as never),
      handlers.toggleReaction(1, 2, { kind: "note", note_id: 0 }, "rocket"),
      handlers.toggleReaction(1, 2, { kind: "thread" } as never, "rocket"),
      handlers.toggleReaction(1, 0, { kind: "issue" }, "rocket"),
      handlers.fetchProjectMergeRequests(1, "x".repeat(101)),
      handlers.fetchProjectMergeRequests(1, 5 as never),
      handlers.fetchProjectMergeRequests(0, ""),
      handlers.fetchGroupEpics(1, "x".repeat(101)),
      handlers.fetchGroupEpics(1, 5 as never),
      handlers.fetchGroupEpics("x" as never, ""),
    ];
    for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
    expect(s.calls).toEqual([]);
  });

  it("rejects rule names that are not valid store names, including dot names", async () => {
    const { s, handlers } = guarded();
    const bad = ["..", ".", "../admin", "a/b", "a\\b", "My Rules", "UPPER", "", "-lead", "a%2Fb", "a?x=1", "a#b", "a b"];
    for (const name of bad) {
      await expect(handlers.fetchRuleText(name), name).rejects.toMatchObject({ status: 422 });
      await expect(handlers.fetchRuleVersions(name), name).rejects.toMatchObject({ status: 422 });
      await expect(handlers.saveRuleSet(name, "r", RULE as never), name).rejects.toMatchObject({ status: 422 });
      await expect(handlers.deleteRuleSet(name, "r"), name).rejects.toMatchObject({ status: 422 });
      await expect(handlers.importRuleText(name, "team: x"), name).rejects.toMatchObject({ status: 422 });
    }
    expect(s.calls).toEqual([]);
  });

  it("accepts store-valid rule names and snapshot or template version ids only", async () => {
    const { s, handlers } = guarded();
    await handlers.fetchRuleText("team_1-a");
    await handlers.fetchRuleVersion("default", "template");
    await handlers.fetchRuleVersion("default", "20250101T120000123456Z");
    expect(s.calls.filter((c) => !c.url.endsWith("/api/health")).map((c) => c.url.slice(SERVER.length))).toEqual([
      "/api/rules/team_1-a/text",
      "/api/admin/rules/default/versions/template",
      "/api/admin/rules/default/versions/20250101T120000123456Z",
    ]);
    for (const id of ["..", ".", "../x", "20250101", "template/x", "", "a b"]) {
      await expect(handlers.fetchRuleVersion("default", id), id).rejects.toMatchObject({
        status: 404,
        message: "This version does not exist.",
      });
    }
    await expect(handlers.fetchRuleVersion("default", 5 as never)).rejects.toMatchObject({ status: 422 });
    expect(s.calls.filter((c) => !c.url.endsWith("/api/health"))).toHaveLength(3);
  });

  it("accepts only http(s) base URLs", () => {
    for (const baseUrl of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://x",
      "nope",
      "",
      5,
      "https://host/?token=x",
      "https://host/#frag",
      "https://user@host/",
      "https://user:pw@host/",
    ]) {
      expect(() => createRemoteHandlers({ baseUrl: baseUrl as never, fetch: vi.fn(), token: null })).toThrow(
        expect.objectContaining({ status: 422 }),
      );
    }
  });
});
