import { afterEach, describe, expect, it } from "vitest";

import { makeHarness } from "./harness.js";
import type { Harness } from "./harness.js";

const TOKEN = "X-GitLab-Token";
const ISSUE = "/api/gitlab/projects/1/issues/1";
const PROJECT = "/api/gitlab/projects/1";
const STALE = "This issue was changed in GitLab since you opened it. Reload to see the latest version.";

const REST_ISSUE = {
  id: 1001,
  iid: 1,
  project_id: 1,
  title: "T",
  description: "Raw **text**",
  state: "opened",
  created_at: "2025-01-01T00:00:00.000Z",
  updated_at: "2025-01-02T10:00:00.123Z",
  labels: ["type::feature"],
  assignees: [{ id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: "https://x/ada" }],
  milestone: { id: 31, title: "v1" },
};

let h: Harness;
afterEach(() => h.cleanup());

/** Answers the GitLab calls of the editors before the harness's own stand-in sees them. */
async function harness(options: Parameters<typeof makeHarness>[0] = {}, restIssue: Record<string, unknown> = REST_ISSUE) {
  h = await makeHarness(options);
  const base = h.gitlab.override;
  h.gitlab.override = (request) => {
    if (h.liveFail !== null && request.path.startsWith("/api/v4/")) {
      return Response.json({ message: "nope" }, { status: h.liveFail.status });
    }
    if (request.method === "GET" && request.path === "/api/v4/projects/1/issues/1") {
      return Response.json(restIssue);
    }
    if (request.path === "/api/v4/projects/1/members/all") {
      return Response.json([
        { id: 5, name: "Ada", username: "ada", state: "active", avatar_url: null, web_url: "https://x/ada" },
        { id: 6, name: "Old", username: "old", state: "blocked", avatar_url: null, web_url: null },
      ]);
    }
    if (request.path === "/api/v4/projects/1/milestones" && request.params.has("include_ancestors")) {
      return Response.json(request.params.get("state") === "closed" ? [] : [{ id: 31, title: "v1", state: "active", due_date: null, project_id: 1 }]);
    }
    if (request.path === "/api/v4/projects/1") return Response.json({ path_with_namespace: "g/p1", name: "P" });
    if (request.path === "/api/v4/markdown") return Response.json({ html: "<p>rendered</p>" }, { status: 201 });
    return base?.(request);
  };
  return h;
}

const puts = () => h.gitlab.requests.filter((r) => r.method === "PUT");

describe("token rules", () => {
  const requests: [string, string, unknown][] = [
    ["GET", `${ISSUE}/edit`, undefined],
    ["GET", `${PROJECT}/members?query=a`, undefined],
    ["GET", `${PROJECT}/milestones`, undefined],
    ["GET", `${PROJECT}/merge-requests?query=a`, undefined],
    ["GET", `${PROJECT}/epics?query=a`, undefined],
    ["POST", `${ISSUE}/reactions`, { name: "rocket" }],
    ["POST", `${PROJECT}/markdown`, { text: "x" }],
    ["POST", `${PROJECT}/issues`, { title: "T" }],
    ["PUT", `${ISSUE}/assignees`, { assignee_ids: [5] }],
    ["PUT", `${ISSUE}/milestone`, { milestone_id: null }],
    ["PUT", `${ISSUE}/state`, { state_event: "close" }],
    ["PUT", `${ISSUE}/due-date`, { due_date: null }],
    ["PUT", `${ISSUE}/title`, { title: "T" }],
    ["PUT", `${ISSUE}/weight`, { weight: null }],
    ["POST", `${ISSUE}/links`, { target_project_id: 1, target_issue_iid: 2, link_type: "relates_to" }],
    ["DELETE", `${ISSUE}/links/5`, undefined],
    ["POST", `${ISSUE}/children`, { child_iid: 2 }],
    ["POST", `${ISSUE}/children/new`, { title: "T" }],
    ["DELETE", `${ISSUE}/children/2`, undefined],
    ["PUT", `${ISSUE}/description`, { description: "x", updated_at: "2025-01-02T10:00:00.123Z" }],
  ];

  it("never uses the read-only server token: 401 without a user token", async () => {
    await harness();
    await h.syncProject();
    h.gitlab.requests.length = 0;
    for (const [method, path, json] of requests) {
      const res = await h.request(path, { method, json });
      expect(res.status, path).toBe(401);
      expect(await res.json()).toEqual({ detail: "A personal GitLab access token is required for this action." });
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("uses the header token, else GITLAB_DEFAULT_USER_TOKEN", async () => {
    await harness({ defaultUserToken: "default-pat" });
    const viaDefault = await h.request(`${ISSUE}/edit`);
    expect(viaDefault.status).toBe(200);
    const viaHeader = await h.request(`${ISSUE}/edit`, { headers: { [TOKEN]: "mine" } });
    expect(viaHeader.status).toBe(200);
    const auth = h.gitlab.requests.filter((r) => r.path.endsWith("/issues/1")).map((r) => r.headers.Authorization);
    expect(auth).toEqual(["Bearer default-pat", "Bearer mine"]);
  });
});

describe("reads", () => {
  it("returns the edit state with raw Markdown, ids and a normalized updated_at", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/edit`, { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      description: "Raw **text**",
      updated_at: "2025-01-02T10:00:00.123Z",
      assignees: [{ id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: "https://x/ada" }],
      milestone_id: 31,
      due_date: null,
      weight: null,
      weight_available: false,
    });
  });

  it("returns the due date and, when GitLab sends a weight key, the weight", async () => {
    await harness({}, { ...REST_ISSUE, due_date: "2025-03-04", weight: 3 });
    const res = await h.request(`${ISSUE}/edit`, { headers: { [TOKEN]: "pat" } });
    expect(await res.json()).toMatchObject({ due_date: "2025-03-04", weight: 3, weight_available: true });
  });

  it("reports an unset weight as available when GitLab sends weight: null", async () => {
    await harness({}, { ...REST_ISSUE, weight: null });
    const res = await h.request(`${ISSUE}/edit`, { headers: { [TOKEN]: "pat" } });
    expect(await res.json()).toMatchObject({ weight: null, weight_available: true });
  });

  it("searches active members and lists milestones", async () => {
    await harness();
    const members = await h.request(`${PROJECT}/members?query=ad`, { headers: { [TOKEN]: "pat" } });
    expect((await members.json()) as { id: number }[]).toMatchObject([{ id: 5, username: "ada" }]);
    const sent = h.gitlab.requests.find((r) => r.path.endsWith("/members/all"));
    expect(sent?.params.get("query")).toBe("ad");

    const milestones = await h.request(`${PROJECT}/milestones`, { headers: { [TOKEN]: "pat" } });
    expect(await milestones.json()).toEqual([
      { id: 31, title: "v1", state: "active", due_date: null, from_group: false },
    ]);
  });

  it("renders Markdown through GitLab", async () => {
    await harness();
    const res = await h.request(`${PROJECT}/markdown`, { method: "POST", json: { text: "**hi**" }, headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ html: "<p>rendered</p>" });
    expect(h.gitlab.requests.find((r) => r.path === "/api/v4/markdown")?.body).toEqual({
      text: "**hi**",
      gfm: true,
      project: "g/p1",
    });
  });

  it("maps GitLab errors with the shared mapper", async () => {
    await harness();
    for (const [gitlabStatus, status, detail] of [
      [401, 401, "GitLab rejected the access token."],
      [403, 403, "GitLab denied this action for your account."],
      [404, 404, "Not found in GitLab."],
      [500, 502, "GitLab request failed."],
    ] as const) {
      h.liveFail = { status: gitlabStatus };
      for (const path of [`${ISSUE}/edit`, `${PROJECT}/members?query=a`, `${PROJECT}/milestones`]) {
        const res = await h.request(path, { headers: { [TOKEN]: "pat" } });
        expect(res.status, `${path} ${gitlabStatus}`).toBe(status);
        expect(await res.json()).toEqual({ detail });
      }
    }
  });
});

describe("writes", () => {
  const headers = { [TOKEN]: "pat" };

  it("sets the assignees and returns the refreshed detail with the write flag", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/assignees`, { method: "PUT", json: { assignee_ids: [5, 6] }, headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ iid: 1, server_write_enabled: false, labels: [{ name: "bug" }] });
    expect(puts().map((r) => [r.path, r.body])).toEqual([["/api/v4/projects/1/issues/1", { assignee_ids: [5, 6] }]]);
    expect(
      h.gitlab.requests
        .map((r) => r.path)
        .slice(-5)
        .sort(),
    ).toEqual([
      "/api/graphql",
      "/api/v4/projects/1/issues/1/links",
      "/api/v4/projects/1/issues/1/resource_label_events",
      "/api/v4/projects/1/issues/1/resource_milestone_events",
      "/api/v4/projects/1/issues/1/resource_state_events",
    ]);
  });

  it("unassigns with an empty list", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/assignees`, { method: "PUT", json: { assignee_ids: [] }, headers });
    expect(res.status).toBe(200);
    expect(puts()[0]?.body).toEqual({ assignee_ids: [] });
  });

  it("sets and clears the milestone", async () => {
    await harness();
    await h.request(`${ISSUE}/milestone`, { method: "PUT", json: { milestone_id: 31 }, headers });
    await h.request(`${ISSUE}/milestone`, { method: "PUT", json: { milestone_id: null }, headers });
    expect(puts().map((r) => r.body)).toEqual([{ milestone_id: 31 }, { milestone_id: 0 }]);
  });

  it("closes and reopens the issue", async () => {
    await harness();
    await h.request(`${ISSUE}/state`, { method: "PUT", json: { state_event: "close" }, headers });
    await h.request(`${ISSUE}/state`, { method: "PUT", json: { state_event: "reopen" }, headers });
    expect(puts().map((r) => r.body)).toEqual([{ state_event: "close" }, { state_event: "reopen" }]);
  });

  it("sets and clears the due date", async () => {
    await harness();
    await h.request(`${ISSUE}/due-date`, { method: "PUT", json: { due_date: "2025-03-04" }, headers });
    await h.request(`${ISSUE}/due-date`, { method: "PUT", json: { due_date: null }, headers });
    expect(puts().map((r) => r.body)).toEqual([{ due_date: "2025-03-04" }, { due_date: null }]);
  });

  it("sets the title, trimmed", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/title`, { method: "PUT", json: { title: "  New title " }, headers });
    expect(res.status).toBe(200);
    expect(puts().map((r) => r.body)).toEqual([{ title: "New title" }]);
  });

  it("rejects a title that is empty, too long or not a string", async () => {
    await harness();
    for (const value of ["", "   ", "x".repeat(256), 5, null]) {
      const res = await h.request(`${ISSUE}/title`, { method: "PUT", json: { title: value }, headers });
      expect(res.status, String(value)).toBe(422);
    }
    expect((await h.request(`${ISSUE}/title`, { method: "PUT", json: {}, headers })).status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("sets, zeroes and clears the weight", async () => {
    await harness();
    for (const weight of [5, 0, null]) {
      const res = await h.request(`${ISSUE}/weight`, { method: "PUT", json: { weight }, headers });
      expect(res.status).toBe(200);
    }
    expect(puts().map((r) => r.body)).toEqual([{ weight: 5 }, { weight: 0 }, { weight: null }]);
  });

  describe("links and child items", () => {
    const calls = (method: string) => h.gitlab.requests.filter((r) => r.method === method);
    const graphqlInputs = () =>
      h.gitlab.requests
        .filter((r) => r.path === "/api/graphql" && String(r.body?.query).includes("mutation"))
        .map((r) => (r.body?.variables as { input: unknown }).input);

    /** Answers the link, issue-id and work item calls ahead of the other stand-ins. */
    async function withWorkItems(mutationErrors: string[] = []) {
      await harness();
      const base = h.gitlab.override;
      h.gitlab.override = (request) => {
        if (request.path === "/api/v4/projects/1/issues/1/links" && request.method === "POST") {
          return Response.json({}, { status: 201 });
        }
        if (request.method === "DELETE") return Response.json({});
        if (request.method === "GET" && request.path === "/api/v4/projects/1/issues/2") {
          return Response.json({ ...REST_ISSUE, id: 1002, iid: 2 });
        }
        const query = String(request.body?.query ?? "");
        if (request.path === "/api/graphql" && query.includes("workItemTypes")) {
          return Response.json({ data: { namespace: { workItemTypes: { nodes: [{ id: "gid://gitlab/WorkItems::Type/5" }] } } } });
        }
        if (request.path === "/api/graphql" && query.includes("mutation")) {
          return Response.json({ data: { workItemUpdate: { errors: mutationErrors }, workItemCreate: { errors: mutationErrors } } });
        }
        return base?.(request);
      };
    }

    it("adds a link, removes it by link id and returns the refreshed detail", async () => {
      await withWorkItems();
      const added = await h.request(`${ISSUE}/links`, {
        method: "POST",
        json: { target_project_id: 1, target_issue_iid: 2, link_type: "blocks" },
        headers,
      });
      const removed = await h.request(`${ISSUE}/links/77`, { method: "DELETE", headers });

      expect(added.status).toBe(200);
      expect(await added.json()).toMatchObject({ iid: 1, server_write_enabled: false });
      expect(removed.status).toBe(200);
      expect(calls("POST").find((r) => r.path.endsWith("/links"))?.body).toEqual({
        target_project_id: 1,
        target_issue_iid: 2,
        link_type: "blocks",
      });
      expect(calls("DELETE").map((r) => r.path)).toEqual(["/api/v4/projects/1/issues/1/links/77"]);
    });

    it("shows GitLab's message when it refuses a link type", async () => {
      await harness();
      const base = h.gitlab.override;
      h.gitlab.override = (r) =>
        r.method === "POST" && r.path.endsWith("/links")
          ? Response.json({ message: "Blocked issues not available for current license" }, { status: 403 })
          : base?.(r);
      const res = await h.request(`${ISSUE}/links`, {
        method: "POST",
        json: { target_project_id: 1, target_issue_iid: 2, link_type: "blocks" },
        headers,
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ detail: "Blocked issues not available for current license" });
    });

    it("adds, creates and removes child items through work item mutations", async () => {
      await withWorkItems();
      const add = await h.request(`${ISSUE}/children`, { method: "POST", json: { child_iid: 2 }, headers });
      const create = await h.request(`${ISSUE}/children/new`, { method: "POST", json: { title: "  Do it " }, headers });
      const remove = await h.request(`${ISSUE}/children/2`, { method: "DELETE", headers });

      for (const res of [add, create, remove]) expect(res.status).toBe(200);
      expect(graphqlInputs()).toEqual([
        { id: "gid://gitlab/WorkItem/1001", hierarchyWidget: { childrenIds: ["gid://gitlab/WorkItem/1002"] } },
        {
          namespacePath: "g/p1",
          title: "Do it",
          workItemTypeId: "gid://gitlab/WorkItems::Type/5",
          hierarchyWidget: { parentId: "gid://gitlab/WorkItem/1001" },
        },
        { id: "gid://gitlab/WorkItem/1002", hierarchyWidget: { parentId: null } },
      ]);
    });

    it("shows the mutation's error message", async () => {
      await withWorkItems(["Cannot assign a work item that is an ancestor of this item."]);
      const res = await h.request(`${ISSUE}/children`, { method: "POST", json: { child_iid: 2 }, headers });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ detail: "Cannot assign a work item that is an ancestor of this item." });
    });

    it("rejects bad link and child bodies and ids with a 422, without calling GitLab", async () => {
      await harness();
      for (const [method, path, json] of [
        ["POST", `${ISSUE}/links`, { target_project_id: 0, target_issue_iid: 2, link_type: "relates_to" }],
        ["POST", `${ISSUE}/links`, { target_project_id: 1, target_issue_iid: "2", link_type: "relates_to" }],
        ["POST", `${ISSUE}/links`, { target_project_id: 1, target_issue_iid: 2, link_type: "duplicates" }],
        ["POST", `${ISSUE}/links`, { target_project_id: 1, target_issue_iid: 2 }],
        ["DELETE", `${ISSUE}/links/0`, undefined],
        ["DELETE", `${ISSUE}/links/abc`, undefined],
        ["POST", `${ISSUE}/children`, { child_iid: 0 }],
        ["POST", `${ISSUE}/children`, {}],
        ["POST", `${ISSUE}/children/new`, { title: "   " }],
        ["POST", `${ISSUE}/children/new`, { title: "x".repeat(256) }],
        ["POST", `${ISSUE}/children/new`, { title: 5 }],
        ["DELETE", `${ISSUE}/children/-1`, undefined],
      ] as const) {
        const res = await h.request(path, { method, json, headers });
        expect(res.status, `${method} ${path} ${JSON.stringify(json)}`).toBe(422);
      }
      expect(h.gitlab.requests).toEqual([]);
    });
  });

  it("saves the description when updated_at is the one the user loaded", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/description`, {
      method: "PUT",
      json: { description: "New **text**", updated_at: "2025-01-02T10:00:00.123Z" },
      headers,
    });
    expect(res.status).toBe(200);
    expect(puts().map((r) => r.body)).toEqual([{ description: "New **text**" }]);
  });

  it("answers 409 and writes nothing when GitLab's updated_at differs", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/description`, {
      method: "PUT",
      json: { description: "Mine", updated_at: "2025-01-02T09:59:59.000Z" },
      headers,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ detail: STALE });
    expect(puts()).toEqual([]);
  });

  describe("with the value the editor started from", () => {
    const FIELD_CHANGED = "This field was changed in GitLab since you opened it.";
    const ADA = { id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: "https://x/ada" };

    it("writes when the field still has that value, without sending expected_* on to GitLab", async () => {
      await harness();
      const sent: [string, unknown][] = [
        ["assignees", { assignee_ids: [6], expected_assignee_ids: [5] }],
        ["milestone", { milestone_id: null, expected_milestone_id: 31 }],
        ["due-date", { due_date: "2025-03-04", expected_due_date: null }],
        ["title", { title: "New", expected_title: "T" }],
        ["weight", { weight: 3, expected_weight: null }],
      ];
      for (const [route, json] of sent) {
        const res = await h.request(`${ISSUE}/${route}`, { method: "PUT", json, headers });
        expect(res.status, route).toBe(200);
      }
      expect(puts().map((r) => r.body)).toEqual([
        { assignee_ids: [6] },
        { milestone_id: 0 },
        { due_date: "2025-03-04" },
        { title: "New" },
        { weight: 3 },
      ]);
    });

    it.each([
      ["assignees", { assignee_ids: [6], expected_assignee_ids: [7] }, { field: "assignees", current: [ADA] }],
      ["milestone", { milestone_id: null, expected_milestone_id: null }, { field: "milestone", current: { id: 31, title: "v1" } }],
      ["due-date", { due_date: null, expected_due_date: "2030-01-01" }, { field: "due_date", current: null }],
      ["title", { title: "New", expected_title: "Old" }, { field: "title", current: "T" }],
      ["weight", { weight: 3, expected_weight: 1 }, { field: "weight", current: null }],
    ])("answers 409 with the current %s value and writes nothing", async (route, json, conflict) => {
      await harness();
      const res = await h.request(`${ISSUE}/${route}`, { method: "PUT", json, headers });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ detail: { message: FIELD_CHANGED, conflict } });
      expect(puts()).toEqual([]);
    });

    it("writes without reading the issue when no expected value is sent", async () => {
      await harness();
      await h.request(`${ISSUE}/title`, { method: "PUT", json: { title: "New" }, headers });
      expect(h.gitlab.requests[0]?.method).toBe("PUT");
    });

    it.each([
      ["assignees", { assignee_ids: [6], expected_assignee_ids: "5" }],
      ["assignees", { assignee_ids: [6], expected_assignee_ids: [0] }],
      ["milestone", { milestone_id: null, expected_milestone_id: 0 }],
      ["due-date", { due_date: null, expected_due_date: "2025-02-30" }],
      ["title", { title: "New", expected_title: " " }],
      ["weight", { weight: 1, expected_weight: -1 }],
    ])("rejects a bad expected value for %s with a 422 before calling GitLab", async (route, json) => {
      await harness();
      const res = await h.request(`${ISSUE}/${route}`, { method: "PUT", json, headers });
      expect(res.status).toBe(422);
      expect(h.gitlab.requests).toEqual([]);
    });
  });

  it("maps a GitLab rejection of the write", async () => {
    await harness();
    const base = h.gitlab.override;
    h.gitlab.override = (r) => (r.method === "PUT" ? Response.json({ message: "no" }, { status: 403 }) : base?.(r));
    const res = await h.request(`${ISSUE}/milestone`, { method: "PUT", json: { milestone_id: 31 }, headers });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "GitLab denied this action for your account." });
  });
});

describe("reactions and suggestions", () => {
  const headers = { [TOKEN]: "pat" };
  const toggled = () =>
    h.gitlab.requests
      .filter((r) => r.path === "/api/graphql" && String(r.body?.query).includes("awardEmojiToggle"))
      .map((r) => r.body?.variables);

  async function withToggle(errors: string[] = []) {
    await harness();
    const base = h.gitlab.override;
    h.gitlab.override = (request) => {
      if (request.path === "/api/graphql" && String(request.body?.query).includes("awardEmojiToggle")) {
        return Response.json({ data: { awardEmojiToggle: { errors } } });
      }
      if (request.path === "/api/v4/projects/1/issues/1/notes/42") return Response.json({ id: 42 });
      if (request.path === "/api/v4/projects/1/issues/1/notes/9") return Response.json({ message: "404 Not found" }, { status: 404 });
      return base?.(request);
    };
  }

  it("toggles an emoji on the issue with its Issue gid and on a note with its Note gid, and returns the refreshed detail", async () => {
    await withToggle();
    const onIssue = await h.request(`${ISSUE}/reactions`, { method: "POST", json: { name: "rocket" }, headers });
    const onNote = await h.request(`${ISSUE}/reactions`, { method: "POST", json: { name: "+1", note_id: 42 }, headers });

    expect(onIssue.status).toBe(200);
    expect(await onIssue.json()).toMatchObject({ iid: 1, server_write_enabled: false, reactions: [], current_username: null });
    expect(onNote.status).toBe(200);
    expect(toggled()).toEqual([
      { input: { awardableId: "gid://gitlab/Issue/1001", name: "rocket" } },
      { input: { awardableId: "gid://gitlab/Note/42", name: "+1" } },
    ]);
  });

  it("answers 404 for a note the issue does not have, without toggling anything", async () => {
    await withToggle();
    const res = await h.request(`${ISSUE}/reactions`, { method: "POST", json: { name: "rocket", note_id: 9 }, headers });
    expect(res.status).toBe(404);
    expect(toggled()).toEqual([]);
  });

  it("shows GitLab's refusal as 422 with its message", async () => {
    await withToggle(["nope is not a valid emoji name"]);
    const res = await h.request(`${ISSUE}/reactions`, { method: "POST", json: { name: "nope" }, headers });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: "nope is not a valid emoji name" });
  });

  it.each([
    ["no name", {}],
    ["a name that is not a string", { name: 5 }],
    ["an upper case name", { name: "Rocket" }],
    ["a name with a colon", { name: ":rocket:" }],
    ["a name over 64 characters", { name: "a".repeat(65) }],
    ["a note_id of zero", { name: "rocket", note_id: 0 }],
    ["a note_id that is a string", { name: "rocket", note_id: "3" }],
    ["a null note_id", { name: "rocket", note_id: null }],
  ])("rejects %s with 422, without calling GitLab", async (_name, json) => {
    await withToggle();
    const res = await h.request(`${ISSUE}/reactions`, { method: "POST", json, headers });
    expect(res.status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("repeats the host check's message for a bad name", async () => {
    await withToggle();
    const res = await h.request(`${ISSUE}/reactions`, { method: "POST", json: { name: "Rocket" }, headers });
    const detail = ((await res.json()) as { detail: { msg: string }[] }).detail;
    expect(detail[0]?.msg).toBe('Value error, The emoji name must be 1 to 64 lowercase letters, digits, "_", "+" or "-".');
  });

  it("searches open merge requests and returns their iid, title and draft flag", async () => {
    await harness();
    const base = h.gitlab.override;
    h.gitlab.override = (request) =>
      request.path === "/api/v4/projects/1/merge_requests"
        ? Response.json([{ id: 9, iid: 7, title: "Draft: Dark mode", draft: true, state: "opened" }])
        : base?.(request);

    const res = await h.request(`${PROJECT}/merge-requests?query=dark`, { headers });

    expect(await res.json()).toEqual([{ iid: 7, title: "Draft: Dark mode", draft: true }]);
    const sent = h.gitlab.requests.find((r) => r.path.endsWith("/merge_requests"));
    expect(Object.fromEntries(sent?.params ?? [])).toMatchObject({ state: "opened", per_page: "8", order_by: "updated_at", search: "dark" });
  });

  it("lists group epics, and says unavailable when GitLab refuses them", async () => {
    await harness();
    const base = h.gitlab.override;
    let status = 200;
    h.gitlab.override = (request) => {
      if (request.path === "/api/v4/projects/1") return Response.json({ id: 1, namespace: { id: 70, kind: "group" } });
      if (request.path === "/api/v4/groups/70/epics") {
        return status === 200 ? Response.json([{ iid: 3, title: "Epic", group_id: 70 }]) : Response.json({ message: "403 Forbidden" }, { status });
      }
      return base?.(request);
    };

    expect(await (await h.request(`${PROJECT}/epics?query=ep`, { headers })).json()).toEqual({
      available: true,
      epics: [{ iid: 3, title: "Epic" }],
    });
    status = 403;
    expect(await (await h.request(`${PROJECT}/epics?query=ep`, { headers })).json()).toEqual({ available: false, epics: [] });
  });

  it("rejects an over-long search text with 422", async () => {
    await harness();
    for (const path of ["merge-requests", "epics"]) {
      expect((await h.request(`${PROJECT}/${path}?query=${"x".repeat(101)}`, { headers })).status).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });
});

describe("validation", () => {
  const headers = { [TOKEN]: "pat" };
  const loc = async (res: Response) => ((await res.json()) as { detail: { loc: unknown[] }[] }).detail[0]?.loc;

  it.each([
    ["not a list", { assignee_ids: 5 }, ["body", "assignee_ids"]],
    ["a non-integer", { assignee_ids: ["5"] }, ["body", "assignee_ids", 0]],
    ["zero", { assignee_ids: [0] }, ["body", "assignee_ids", 0]],
    ["a missing field", {}, ["body", "assignee_ids"]],
  ])("rejects assignee_ids that are %s", async (_name, json, expected) => {
    await harness();
    const res = await h.request(`${ISSUE}/assignees`, { method: "PUT", json, headers });
    expect(res.status).toBe(422);
    expect(await loc(res)).toEqual(expected);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects repeated and too many assignees", async () => {
    await harness();
    for (const ids of [[5, 5], Array.from({ length: 101 }, (_, i) => i + 1)]) {
      const res = await h.request(`${ISSUE}/assignees`, { method: "PUT", json: { assignee_ids: ids }, headers });
      expect(res.status).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects a milestone_id that is neither null nor a positive integer", async () => {
    await harness();
    for (const value of [0, -2, "3", 1.5]) {
      const res = await h.request(`${ISSUE}/milestone`, { method: "PUT", json: { milestone_id: value }, headers });
      expect(res.status, String(value)).toBe(422);
    }
    expect((await h.request(`${ISSUE}/milestone`, { method: "PUT", json: {}, headers })).status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects a state_event that is not close or reopen", async () => {
    await harness();
    for (const value of ["closed", "", 1, null]) {
      const res = await h.request(`${ISSUE}/state`, { method: "PUT", json: { state_event: value }, headers });
      expect(res.status, String(value)).toBe(422);
    }
    expect((await h.request(`${ISSUE}/state`, { method: "PUT", json: {}, headers })).status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects a due_date that is not a real YYYY-MM-DD date or null", async () => {
    await harness();
    for (const value of ["2025-02-30", "2025-3-4", "03/04/2025", "", 20250304]) {
      const res = await h.request(`${ISSUE}/due-date`, { method: "PUT", json: { due_date: value }, headers });
      expect(res.status, String(value)).toBe(422);
    }
    expect((await h.request(`${ISSUE}/due-date`, { method: "PUT", json: {}, headers })).status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects a weight that is not a non-negative integer or null", async () => {
    await harness();
    for (const value of [-1, 1.5, "3"]) {
      const res = await h.request(`${ISSUE}/weight`, { method: "PUT", json: { weight: value }, headers });
      expect(res.status, String(value)).toBe(422);
    }
    expect((await h.request(`${ISSUE}/weight`, { method: "PUT", json: {}, headers })).status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects a bad description body", async () => {
    await harness();
    const stamp = "2025-01-02T10:00:00.123Z";
    const bad: unknown[] = [
      { updated_at: stamp },
      { description: 5, updated_at: stamp },
      { description: "x" },
      { description: "x", updated_at: "yesterday" },
      { description: "x".repeat(1_048_577), updated_at: stamp },
    ];
    for (const json of bad) {
      const res = await h.request(`${ISSUE}/description`, { method: "PUT", json, headers });
      expect(res.status).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("accepts an empty description, to clear it", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/description`, {
      method: "PUT",
      json: { description: "", updated_at: "2025-01-02T10:00:00.123Z" },
      headers,
    });
    expect(res.status).toBe(200);
  });

  it("rejects a missing Markdown text, an over-long search and non-numeric ids", async () => {
    await harness();
    expect((await h.request(`${PROJECT}/markdown`, { method: "POST", json: {}, headers })).status).toBe(422);
    expect((await h.request(`${PROJECT}/members?query=${"x".repeat(101)}`, { headers })).status).toBe(422);
    const res = await h.request("/api/gitlab/projects/abc/milestones", { headers });
    expect(res.status).toBe(422);
    expect(await loc(res)).toEqual(["path", "project_id"]);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("accepts two labels of one scope in the add list and sends them as given", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/labels`, { method: "PUT", json: { add: ["type::bug", "type::feature"] }, headers });
    expect(res.status).toBe(200);
    expect(h.gitlab.requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([
      { add_labels: "type::bug,type::feature" },
    ]);
  });

  it.each([
    ["text/plain", '{"assignee_ids":[5]}'],
    ["application/x-www-form-urlencoded", "assignee_ids=5"],
  ])("answers 422 for a %s body on every write route, without calling GitLab", async (contentType, text) => {
    await harness();
    for (const [method, path] of [
      ["PUT", `${ISSUE}/assignees`],
      ["PUT", `${ISSUE}/milestone`],
      ["PUT", `${ISSUE}/state`],
      ["PUT", `${ISSUE}/due-date`],
      ["PUT", `${ISSUE}/title`],
      ["PUT", `${ISSUE}/weight`],
      ["POST", `${ISSUE}/links`],
      ["POST", `${ISSUE}/children`],
      ["POST", `${ISSUE}/children/new`],
      ["PUT", `${ISSUE}/description`],
      ["POST", `${ISSUE}/reactions`],
      ["POST", `${PROJECT}/markdown`],
    ] as const) {
      const res = await h.request(path, { method, body: text, headers: { ...headers, "Content-Type": contentType } });
      expect(res.status, `${method} ${path}`).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("refuses other methods with 405", async () => {
    await harness();
    const res = await h.request(`${ISSUE}/assignees`, { method: "POST", json: { assignee_ids: [] }, headers });
    expect(res.status).toBe(405);
  });
});

describe("new issues and issue templates", () => {
  const headers = { [TOKEN]: "pat" };
  const CREATED = { id: 2001, iid: 20, project_id: 1, web_url: "https://gitlab.example.com/g/p1/-/issues/20", title: "T" };
  const posts = () => h.gitlab.requests.filter((r) => r.method === "POST");

  async function withTemplates() {
    await harness();
    const base = h.gitlab.override;
    h.gitlab.override = (request) => {
      if (request.method === "POST" && request.path === "/api/v4/projects/1/issues") return Response.json(CREATED, { status: 201 });
      if (request.path === "/api/v4/projects/1/templates/issues") return Response.json([{ key: "Default", name: "Default" }]);
      if (request.path === "/api/v4/projects/1/templates/issues/Bug%20report") {
        return Response.json({ name: "Bug report", content: "## Bug" });
      }
      return base?.(request);
    };
  }

  it("lists the templates and reads one, with the user's token", async () => {
    await withTemplates();
    const list = await h.request(`${PROJECT}/templates/issues`, { headers });
    expect(await list.json()).toEqual([{ key: "Default", name: "Default" }]);
    const one = await h.request(`${PROJECT}/templates/issues/Bug%20report`, { headers });
    expect(await one.json()).toEqual({ content: "## Bug" });
    expect(h.gitlab.requests.map((r) => r.headers.Authorization)).toEqual(["Bearer pat", "Bearer pat"]);
  });

  it("rejects a blank or too long template key without calling GitLab", async () => {
    await withTemplates();
    for (const key of ["%20", "x".repeat(256)]) {
      const res = await h.request(`${PROJECT}/templates/issues/${key}`, { headers });
      expect(res.status, key).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("creates an issue with trimmed title and only the fields that are set", async () => {
    await withTemplates();
    const minimal = await h.request(`${PROJECT}/issues`, { method: "POST", json: { title: "  New issue " }, headers });
    expect(minimal.status).toBe(200);
    expect(await minimal.json()).toEqual({ id: 2001, iid: 20, project_id: 1, web_url: CREATED.web_url });
    await h.request(`${PROJECT}/issues`, {
      method: "POST",
      json: {
        title: "Full",
        description: "Text",
        labels: ["bug", "type::feature"],
        assignee_ids: [5],
        milestone_id: 31,
        due_date: "2030-05-06",
        weight: 3,
      },
      headers,
    });
    expect(posts().map((r) => r.body)).toEqual([
      { title: "New issue" },
      {
        title: "Full",
        description: "Text",
        labels: "bug,type::feature",
        assignee_ids: [5],
        milestone_id: 31,
        due_date: "2030-05-06",
        weight: 3,
      },
    ]);
  });

  it("passes GitLab's refusal on as 422 with its message", async () => {
    await withTemplates();
    h.gitlab.override = () => Response.json({ message: "Milestone is not a valid milestone" }, { status: 400 });
    const res = await h.request(`${PROJECT}/issues`, { method: "POST", json: { title: "T" }, headers });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: "Milestone is not a valid milestone" });
  });

  it.each([
    ["no title", {}],
    ["a blank title", { title: "   " }],
    ["a title over 255 characters", { title: "x".repeat(256) }],
    ["a title that is not a string", { title: 5 }],
    ["a description that is not a string", { title: "T", description: 5 }],
    ["a description over the limit", { title: "T", description: "x".repeat(1_048_577) }],
    ["labels that are not a list", { title: "T", labels: "bug" }],
    ["a label that is not a string", { title: "T", labels: [5] }],
    ["an assignee id of zero", { title: "T", assignee_ids: [0] }],
    ["a duplicate assignee", { title: "T", assignee_ids: [5, 5] }],
    ["a milestone id of zero", { title: "T", milestone_id: 0 }],
    ["an impossible due date", { title: "T", due_date: "2025-02-30" }],
    ["an empty due date", { title: "T", due_date: "" }],
    ["a negative weight", { title: "T", weight: -1 }],
    ["a fractional weight", { title: "T", weight: 1.5 }],
  ])("rejects %s with 422, without calling GitLab", async (_name, json) => {
    await withTemplates();
    const res = await h.request(`${PROJECT}/issues`, { method: "POST", json, headers });
    expect(res.status).toBe(422);
    expect(h.gitlab.requests).toEqual([]);
  });
});
