import { afterEach, describe, expect, it } from "vitest";

import { DISCUSSION, PNG, SECRET, makeHarness, restIssue } from "./harness.js";
import type { Harness } from "./harness.js";

const DETAIL = "/api/gitlab/projects/1/issues/1";
const UPLOAD = `/api/gitlab/projects/1/uploads/${SECRET}/pic.png`;
const TOKEN = "X-GitLab-Token";

let h: Harness;
afterEach(() => h.cleanup());

const bodies = (res: Response) => res.json() as Promise<{ detail?: string; notes?: { body_html: string }[]; server_write_enabled?: boolean }>;

describe("read token fallback", () => {
  it("is 401 without any token", async () => {
    h = await makeHarness({ token: null });
    for (const path of [DETAIL, "/api/gitlab/projects/1/labels"]) {
      const res = await h.request(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "No GitLab token available." });
    }
  });

  it("uses the server token only for tracked projects, without internal notes", async () => {
    h = await makeHarness();
    const untracked = await h.request(DETAIL);
    expect(untracked.status).toBe(401);
    expect(await untracked.json()).toEqual({ detail: "A personal GitLab access token is required for this project." });
    expect((await h.request("/api/gitlab/projects/1/labels")).status).toBe(401);

    await h.syncProject();
    h.live.length = 0;
    const res = await h.request(DETAIL);
    expect(res.status).toBe(200);
    const body = await bodies(res);
    expect(body.notes?.map((n) => n.body_html)).toEqual(["<p>public</p>"]);
    expect(body.server_write_enabled).toBe(false);
    expect(h.live[0]?.headers.Authorization).toBe("Bearer server-token");

    const labels = await h.request("/api/gitlab/projects/1/labels");
    expect(await labels.json()).toEqual([{ name: "bug", color: "#f00", text_color: "#fff" }]);
  });

  it("prefers the user token, shows internal notes, and reads untracked projects", async () => {
    h = await makeHarness();
    const res = await h.request(DETAIL, { headers: { [TOKEN]: "user-pat" } });
    expect(res.status).toBe(200);
    expect((await bodies(res)).notes?.map((n) => n.body_html)).toEqual(["<p>public</p>", "<p>secret</p>"]);
    expect(h.live[0]?.headers.Authorization).toBe("Bearer user-pat");
  });

  it("treats a blank header token as absent", async () => {
    h = await makeHarness();
    await h.syncProject();
    h.live.length = 0;
    await h.request(DETAIL, { headers: { [TOKEN]: "   " } });
    expect(h.live[0]?.headers.Authorization).toBe("Bearer server-token");
  });

  it("uses GITLAB_DEFAULT_USER_TOKEN for reads and writes and flags the detail", async () => {
    h = await makeHarness({ defaultUserToken: "default-pat" });
    const detail = await h.request(DETAIL);
    expect((await bodies(detail)).server_write_enabled).toBe(true);
    expect(h.live[0]?.headers.Authorization).toBe("Bearer default-pat");
    const user = await h.request("/api/gitlab/user");
    expect(user.status).toBe(200);
    const note = await h.request(`${DETAIL}/notes`, { method: "POST", json: { body: "hi" } });
    expect(note.status).toBe(200);
    expect((await bodies(note)).server_write_enabled).toBe(true);
  });

  it("lets the header token override the default one", async () => {
    h = await makeHarness({ defaultUserToken: "default-pat" });
    await h.request(DETAIL, { headers: { [TOKEN]: "mine" } });
    expect(h.live[0]?.headers.Authorization).toBe("Bearer mine");
  });
});

describe("GET /api/gitlab/user and writes", () => {
  it("returns the profile for a user token", async () => {
    h = await makeHarness();
    const res = await h.request("/api/gitlab/user", { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "Root", username: "root", avatar_url: null, web_url: null, scopes: null });
  });

  it("adds the scopes GitLab reports for the token, null when it reports none", async () => {
    h = await makeHarness();
    const base = h.gitlab.override;
    h.gitlab.override = (request) =>
      request.path === "/api/v4/personal_access_tokens/self"
        ? Response.json({ scopes: ["read_api"] })
        : base?.(request);
    const known = await h.request("/api/gitlab/user", { headers: { [TOKEN]: "pat" } });
    expect(await known.json()).toMatchObject({ username: "root", scopes: ["read_api"] });

    h.gitlab.override = (request) =>
      request.path === "/api/v4/personal_access_tokens/self"
        ? Response.json({ message: "404 Not Found" }, { status: 404 })
        : base?.(request);
    const unknown = await h.request("/api/gitlab/user", { headers: { [TOKEN]: "pat" } });
    expect(await unknown.json()).toMatchObject({ scopes: null });
  });

  it("requires a user token even when a server token exists", async () => {
    h = await makeHarness();
    const requests: [string, string, unknown][] = [
      ["GET", "/api/gitlab/user", undefined],
      ["POST", `${DETAIL}/notes`, { body: "x" }],
      ["PUT", `${DETAIL}/labels`, { add: ["a"] }],
      ["POST", "/api/gitlab/projects/1/sync", undefined],
    ];
    for (const [method, path, json] of requests) {
      const res = await h.request(path, { method, json });
      expect(res.status, path).toBe(401);
      expect(await res.json()).toEqual({ detail: "A personal GitLab access token is required for this action." });
    }
  });

  it("posts a note and returns the refreshed detail with internal notes", async () => {
    h = await makeHarness();
    const res = await h.request(`${DETAIL}/notes`, { method: "POST", json: { body: "hello" }, headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect((await bodies(res)).notes).toHaveLength(2);
    const post = h.live.find((r) => r.method === "POST" && r.path.endsWith("/notes"));
    expect(post?.body).toEqual({ body: "hello" });
  });

  it("rejects blank notes and empty label changes with 422", async () => {
    h = await makeHarness();
    for (const body of ["", "   "]) {
      const res = await h.request(`${DETAIL}/notes`, { method: "POST", json: { body }, headers: { [TOKEN]: "pat" } });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { detail: { loc: unknown[] }[] }).detail[0]?.loc).toEqual(["body", "body"]);
    }
    const labels = await h.request(`${DETAIL}/labels`, { method: "PUT", json: {}, headers: { [TOKEN]: "pat" } });
    expect(labels.status).toBe(422);
  });

  it("sends add and remove labels", async () => {
    h = await makeHarness();
    const res = await h.request(`${DETAIL}/labels`, {
      method: "PUT",
      json: { add: ["a", "b"], remove: ["c"] },
      headers: { [TOKEN]: "pat" },
    });
    expect(res.status).toBe(200);
    const put = h.live.find((r) => r.method === "PUT");
    expect(put?.body).toEqual({ add_labels: "a,b", remove_labels: "c" });
  });
});

describe("comment threads, edits and older notes", () => {
  const user = { [TOKEN]: "pat" };
  const REPLY = `${DETAIL}/discussions/${DISCUSSION}/notes`;

  it("answers the detail's notes with their ids, raw text, edit permission and cursor", async () => {
    h = await makeHarness();
    const res = await h.request(DETAIL, { headers: user });
    const body = (await res.json()) as { notes: Record<string, unknown>[]; notes_cursor: string };
    expect(body.notes_cursor).toBe("cursor-1");
    expect(body.notes[0]).toMatchObject({
      id: "gid://gitlab/Note/1",
      note_id: 1,
      discussion_id: DISCUSSION,
      body: "public",
      can_edit: true,
    });
  });

  it("replies to a thread, edits and deletes a note, and returns the refreshed detail", async () => {
    h = await makeHarness();
    const reply = await h.request(REPLY, { method: "POST", json: { body: "re" }, headers: user });
    const edit = await h.request(`${DETAIL}/notes/1`, { method: "PUT", json: { body: "edited" }, headers: user });
    const del = await h.request(`${DETAIL}/notes/1`, { method: "DELETE", headers: user });

    for (const res of [reply, edit, del]) {
      expect(res.status).toBe(200);
      expect((await bodies(res)).notes).toHaveLength(2);
    }
    expect(h.live.filter((r) => r.method !== "GET" && r.path.includes("/notes")).map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", `/api/v4/projects/1/issues/1/discussions/${DISCUSSION}/notes`, { body: "re" }],
      ["PUT", "/api/v4/projects/1/issues/1/notes/1", { body: "edited" }],
      ["DELETE", "/api/v4/projects/1/issues/1/notes/1", null],
    ]);
  });

  it("requires a user token for the three writes and never uses the server token", async () => {
    h = await makeHarness();
    await h.syncProject();
    h.live.length = 0;
    for (const [method, path, json] of [
      ["POST", REPLY, { body: "x" }],
      ["PUT", `${DETAIL}/notes/1`, { body: "x" }],
      ["DELETE", `${DETAIL}/notes/1`, undefined],
    ] as const) {
      const res = await h.request(path, { method, json });
      expect(res.status, path).toBe(401);
      expect(await res.json()).toEqual({ detail: "A personal GitLab access token is required for this action." });
    }
    expect(h.live).toEqual([]);
  });

  it("validates the discussion id, note id and body with a 422 before calling GitLab", async () => {
    h = await makeHarness();
    for (const [method, path, json] of [
      ["POST", `${DETAIL}/discussions/short/notes`, { body: "x" }],
      ["POST", `${DETAIL}/discussions/${"A".repeat(40)}/notes`, { body: "x" }],
      ["POST", REPLY, { body: "  " }],
      ["POST", REPLY, {}],
      ["PUT", `${DETAIL}/notes/0`, { body: "x" }],
      ["PUT", `${DETAIL}/notes/abc`, { body: "x" }],
      ["PUT", `${DETAIL}/notes/1`, { body: "" }],
      ["DELETE", `${DETAIL}/notes/0`, undefined],
    ] as const) {
      const res = await h.request(path, { method, json, headers: user });
      expect(res.status, `${method} ${path}`).toBe(422);
    }
    expect(h.live).toEqual([]);
  });

  it("maps GitLab refusals of a note write to its pass-through status", async () => {
    h = await makeHarness();
    h.liveFail = { status: 403 };
    const res = await h.request(`${DETAIL}/notes/1`, { method: "DELETE", headers: user });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "GitLab denied this action for your account." });
  });

  it("reads the page before a cursor, hiding internal notes for the server token", async () => {
    h = await makeHarness();
    await h.syncProject();
    const before = h.gitlab.override;
    h.gitlab.override = (request) =>
      request.path === "/api/graphql" && request.body?.query?.includes("$before")
        ? Response.json({
            data: {
              projects: {
                nodes: [
                  {
                    issue: {
                      confidential: false,
                      notes: {
                        pageInfo: { hasPreviousPage: true, startCursor: "cursor-0" },
                        nodes: [
                          { id: "gid://gitlab/Note/7", body: "a", bodyHtml: "<p>a</p>", system: false, internal: false, createdAt: "2025-01-01T00:00:00Z", discussion: { id: `gid://gitlab/Discussion/${DISCUSSION}` }, userPermissions: { adminNote: false }, author: null },
                          { id: "gid://gitlab/Note/8", body: "b", bodyHtml: "<p>b</p>", system: false, internal: true, createdAt: "2025-01-02T00:00:00Z", discussion: { id: `gid://gitlab/Discussion/${DISCUSSION}` }, userPermissions: { adminNote: false }, author: null },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          })
        : before?.(request);

    const anonymous = await h.request(`${DETAIL}/notes?before=cursor-1`);
    expect(anonymous.status).toBe(200);
    const page = (await anonymous.json()) as { notes: { note_id: number }[]; notes_truncated: boolean; notes_cursor: string };
    expect(page.notes.map((n) => n.note_id)).toEqual([7]);
    expect([page.notes_truncated, page.notes_cursor]).toEqual([true, "cursor-0"]);

    const withUser = (await (await h.request(`${DETAIL}/notes?before=cursor-1`, { headers: user })).json()) as typeof page;
    expect(withUser.notes.map((n) => n.note_id)).toEqual([7, 8]);
  });

  it("rejects a missing or malformed cursor with a 422", async () => {
    h = await makeHarness();
    for (const query of ["", "?before=", "?before=a%20b", "?before=a/..%2Fb"]) {
      const res = await h.request(`${DETAIL}/notes${query}`, { headers: user });
      expect(res.status, query).toBe(422);
    }
    expect(h.live).toEqual([]);
  });
});

describe("GitLab error mapping", () => {
  it.each([
    [401, 401, "GitLab rejected the access token."],
    [403, 403, "GitLab denied this action for your account."],
    [404, 404, "Not found in GitLab."],
    [500, 502, "GitLab request failed."],
  ])("maps %i to %i", async (gitlabStatus, status, detail) => {
    h = await makeHarness();
    h.liveFail = { status: gitlabStatus };
    const res = await h.request(DETAIL, { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ detail });
  });

  it("answers a confidential issue with 403 unless a user token is used", async () => {
    h = await makeHarness();
    await h.syncProject();
    h.gitlab.override = (request) => {
      if (request.path.endsWith("/links")) return Response.json([]);
      return request.path === "/api/graphql" && request.body?.query?.includes("projects(ids")
        ? Response.json({
            data: { projects: { nodes: [{ issue: { iid: "1", title: "T", state: "opened", confidential: true, descriptionHtml: "", createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-01T00:00:00Z", notes: { nodes: [] } } }] } },
          })
        : undefined;
    };
    const denied = await h.request(DETAIL);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ detail: "Connect your GitLab account to view this confidential issue." });
    const allowed = await h.request(DETAIL, { headers: { [TOKEN]: "pat" } });
    expect(allowed.status).toBe(200);
  });

  it("rejects non-numeric ids with a 422 path error", async () => {
    h = await makeHarness();
    const res = await h.request("/api/gitlab/projects/abc/labels");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { detail: { loc: unknown[] }[] }).detail[0]?.loc).toEqual(["path", "project_id"]);
  });
});

describe("POST /api/gitlab/projects/{id}/sync", () => {
  it("404s for untracked projects and syncs tracked ones", async () => {
    h = await makeHarness();
    const missing = await h.request("/api/gitlab/projects/1/sync", { method: "POST", headers: { [TOKEN]: "pat" } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "Project is not tracked by Insights for GitLab." });

    await h.syncProject();
    const ok = await h.request("/api/gitlab/projects/1/sync", { method: "POST", headers: { [TOKEN]: "pat" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ success: true });
  });

  it("syncs only the requested project and never reconciles", async () => {
    h = await makeHarness({ projectIds: [1, 2] });
    h.gitlab.addProject(1, [restIssue(1, 1, "2025-01-01T10:00:00.000Z")]);
    h.gitlab.addProject(2, [restIssue(2, 1, "2025-01-01T10:00:00.000Z")]);
    await h.engine.sync();
    for (const id of [1, 2]) {
      h.gitlab.projects.get(id)?.issues.push(restIssue(id, 2, "2025-01-02T10:00:00.000Z"));
    }
    h.gitlab.requests.length = 0;

    const res = await h.request("/api/gitlab/projects/1/sync", { method: "POST", headers: { [TOKEN]: "pat" } });

    expect(await res.json()).toEqual({ success: true });
    expect(h.gitlab.issueListRequests(1)).toHaveLength(1);
    expect(h.gitlab.requests.filter((r) => r.path.includes("/projects/2"))).toEqual([]);
    expect(h.gitlab.graphqlRequests("Preflight").flatMap((r) => Object.values(r.body?.variables ?? {}))).toEqual(["g/p1"]);
    expect(h.gitlab.graphqlRequests("IssueSweep")).toHaveLength(0);
  });

  it("maps GitLab access errors before syncing", async () => {
    h = await makeHarness();
    await h.syncProject();
    h.gitlab.override = (r) => (r.path === "/api/v4/projects/1" ? Response.json({}, { status: 401 }) : undefined);
    const res = await h.request("/api/gitlab/projects/1/sync", { method: "POST", headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "GitLab rejected the access token." });
  });

  it("reports success false when the sync throws", async () => {
    h = await makeHarness();
    await h.syncProject();
    h.engine.sync = () => Promise.reject(new Error("boom"));
    const res = await h.request("/api/gitlab/projects/1/sync", { method: "POST", headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: false });
  });
});

describe("upload proxy", () => {
  const png = (name = "pic.png"): string => `/api/gitlab/projects/1/uploads/${SECRET}/${name}`;

  it("serves an image with the safe headers", async () => {
    h = await makeHarness();
    await h.syncProject();
    const res = await h.request(png());
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(res.headers.get("Content-Disposition")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("sniffs images from magic bytes when GitLab says octet-stream, ignoring the extension", async () => {
    h = await makeHarness();
    const cases: [number[], string][] = [
      [[0xff, 0xd8, 0xff, 0xe0], "image/jpeg"],
      [[...Buffer.from("GIF89a"), 0], "image/gif"],
      [[...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")], "image/webp"],
      [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "image/png"],
    ];
    for (const [bytes, expected] of cases) {
      h.upload = { body: Uint8Array.from(bytes), contentType: "application/octet-stream" };
      const res = await h.request(png("spoofed.txt"), { headers: { [TOKEN]: "pat" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe(expected);
    }
  });

  it("serves SVG as an attachment, also when GitLab says text/plain", async () => {
    h = await makeHarness();
    h.upload = { body: Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'), contentType: "text/plain" };
    const res = await h.request(png("logo.svg"), { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(res.headers.get("Content-Disposition")).toBe("attachment");
  });

  it("refuses non-image content with 415", async () => {
    h = await makeHarness();
    h.upload = { body: Buffer.from("<html>not an image</html>"), contentType: "text/html" };
    const res = await h.request(png("page.png"), { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ detail: "Only image uploads can be shown in Insights for GitLab." });
    h.upload = { body: Buffer.from("<svg onload='x'>"), contentType: "application/octet-stream" };
    expect((await h.request(png("x.png"), { headers: { [TOKEN]: "pat" } })).status).toBe(415);
  });

  it("requires a user token for untracked projects and rejects bad secrets", async () => {
    h = await makeHarness();
    expect((await h.request(png())).status).toBe(401);
    const bad = await h.request("/api/gitlab/projects/1/uploads/XYZ/pic.png");
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { detail: { type: string; loc: unknown[] }[] }).detail[0]).toMatchObject({
      type: "string_pattern_mismatch",
      loc: ["path", "secret"],
    });
  });

  it("maps a GitLab 404", async () => {
    h = await makeHarness();
    h.liveFail = { status: 404 };
    const res = await h.request(png(), { headers: { [TOKEN]: "pat" } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Not found in GitLab." });
  });
});
