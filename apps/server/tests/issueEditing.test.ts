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
    ["POST", `${PROJECT}/markdown`, { text: "x" }],
    ["PUT", `${ISSUE}/assignees`, { assignee_ids: [5] }],
    ["PUT", `${ISSUE}/milestone`, { milestone_id: null }],
    ["PUT", `${ISSUE}/state`, { state_event: "close" }],
    ["PUT", `${ISSUE}/due-date`, { due_date: null }],
    ["PUT", `${ISSUE}/weight`, { weight: null }],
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
    expect(h.gitlab.requests.map((r) => r.path).slice(-2)).toEqual([
      "/api/graphql",
      "/api/v4/projects/1/issues/1/links",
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

  it("sets, zeroes and clears the weight", async () => {
    await harness();
    for (const weight of [5, 0, null]) {
      const res = await h.request(`${ISSUE}/weight`, { method: "PUT", json: { weight }, headers });
      expect(res.status).toBe(200);
    }
    expect(puts().map((r) => r.body)).toEqual([{ weight: 5 }, { weight: 0 }, { weight: null }]);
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

  it("maps a GitLab rejection of the write", async () => {
    await harness();
    const base = h.gitlab.override;
    h.gitlab.override = (r) => (r.method === "PUT" ? Response.json({ message: "no" }, { status: 403 }) : base?.(r));
    const res = await h.request(`${ISSUE}/milestone`, { method: "PUT", json: { milestone_id: 31 }, headers });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "GitLab denied this action for your account." });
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
      ["PUT", `${ISSUE}/weight`],
      ["PUT", `${ISSUE}/description`],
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
