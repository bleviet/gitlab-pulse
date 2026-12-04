import { describe, expect, it } from "vitest";

import { OTHER_USER_TOKEN, SECRETS, SERVER_TOKEN, USER_TOKEN } from "../../src/dataset.js";
import { asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { rawRequest } from "../../src/http.js";
import { arr, bool, gitlabAccount, issueDetail, issueNotesPage, myWork, obj, okShape, str, validationError } from "../../src/shapes.js";

const TOKEN = "X-GitLab-Token";
const user = { [TOKEN]: USER_TOKEN };
const NEED_TOKEN = "A personal GitLab access token is required for this action.";
const NEED_TOKEN_FOR_PROJECT = "A personal GitLab access token is required for this project.";

interface DetailNote {
  id: string;
  note_id: number | null;
  discussion_id: string | null;
  body: string;
  can_edit: boolean;
  body_html: string;
  system: boolean;
  created_at: string;
}

const notesOf = (body: unknown): DetailNote[] => asObject(body).notes as DetailNote[];

/** Tokens the mock saw on the GraphQL requests since `since`. */
function graphqlTokens(ctx: Ctx, since: number): (string | null)[] {
  return ctx.mock.requests.slice(since).filter((r) => r.path === "/api/graphql").map((r) => r.token);
}

export function gitlabUserAndDetail(ctx: () => Ctx): void {
  describe("GET /api/gitlab/user", () => {
    it("requires a token", async () => {
      expectDetail(await ctx().anon.get("/api/gitlab/user"), 401, NEED_TOKEN);
      expectDetail(await ctx().anon.get("/api/gitlab/user", { headers: { [TOKEN]: "   " } }), 401, NEED_TOKEN);
    });

    it("validates the X-GitLab-Token header against GitLab", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/user", { headers: user });
      expectReply(reply, 200, gitlabAccount);
      expect(reply.json).toEqual({
        name: "Alice Example",
        username: "alice",
        avatar_url: `${mock.url}/uploads/-/system/user/avatar/2/alice.png`,
        web_url: `${mock.url}/alice`,
        scopes: ["api", "read_user"],
      });
      const seen = mock.requests.slice(since).filter((r) => r.path === "/api/v4/user");
      expect(seen.map((r) => [r.token, r.authScheme])).toEqual([[USER_TOKEN, "bearer"]]);
    });

    it("reports null scopes for a token GitLab does not describe", async () => {
      const reply = await ctx().anon.get("/api/gitlab/user", { headers: { [TOKEN]: OTHER_USER_TOKEN } });
      expectReply(reply, 200, gitlabAccount);
      expect(asObject(reply.json).scopes).toBeNull();
    });

    it("maps a GitLab 401 to 'GitLab rejected the access token.'", async () => {
      expectDetail(
        await ctx().anon.get("/api/gitlab/user", { headers: { [TOKEN]: "bad-token" } }),
        401,
        "GitLab rejected the access token.",
      );
    });
  });

  describe("GET /api/gitlab/projects/{id}/issues/{iid}", () => {
    it("returns the issue detail with the user's token, including internal notes", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/projects/99/issues/2", { headers: user });
      expectReply(reply, 200, issueDetail);
      const body = asObject(reply.json);
      expect(body).toMatchObject({
        project_id: 99,
        iid: 2,
        title: "Fix crash on login",
        state: "opened",
        web_url: `${mock.url}/acme/web/-/issues/2`,
        milestone: "v1.0",
        notes_truncated: false,
        server_write_enabled: false,
      });
      expect(body.author).toMatchObject({ username: "alice", avatar_url: `${mock.url}/uploads/-/system/user/avatar/2/alice.png` });
      expect(body.assignees).toMatchObject([{ username: "bob", avatar_url: null }]);
      expect(body.labels).toContainEqual({ name: "type::bug", color: "#d9534f", text_color: "#FFFFFF" });
      expect(body.linked_items).toEqual([
        {
          issue_link_id: 9900200,
          project_id: 99,
          iid: 4,
          title: "Refactor auth module",
          state: "opened",
          web_url: `${mock.url}/acme/web/-/issues/4`,
          reference: "acme/web#4",
          link_type: "is_blocked_by",
          assignee: null,
        },
        {
          issue_link_id: 9900201,
          project_id: 99,
          iid: 5,
          title: "Error handling on upload",
          state: "closed",
          web_url: `${mock.url}/acme/web/-/issues/5`,
          reference: "acme/web#5",
          link_type: "relates_to",
          assignee: { name: "Carol Example", username: "carol" },
        },
      ]);
      const mr = (iid: number, title: string, state: string, branch: string, pipeline: string | null, draft = false) => ({
        iid,
        title,
        state,
        draft,
        web_url: `${mock.url}/acme/web/-/merge_requests/${iid}`,
        reference: `!${iid}`,
        full_reference: `acme/web!${iid}`,
        source_branch: branch,
        target_branch: "main",
        pipeline_status: pipeline,
      });
      expect(body.development).toEqual({
        closing_merge_requests: [mr(12, "Fix the login crash", "merged", "2-fix-crash-login", "success")],
        related_merge_requests: [mr(15, "Draft: harden the session store", "opened", "session-hardening", null, true)],
        related_branches: [
          { name: "2-login-experiment", compare_url: `${mock.url}/acme/web/-/compare/main...2-login-experiment` },
        ],
      });
      expect(body.participants).toEqual([
        { name: "Alice Example", username: "alice", avatar_url: null, web_url: `${mock.url}/alice` },
        { name: "Bob Example", username: "bob", avatar_url: null, web_url: `${mock.url}/bob` },
      ]);
      const events = body.events as { kind: string; action?: string; state?: string; source?: string | null; label?: { name: string } | null; milestone?: { title: string } | null; user: { username: string } | null }[];
      expect(events.map((e) => [e.kind, e.action ?? e.state, e.label?.name ?? e.milestone?.title ?? e.source ?? null, e.user?.username])).toEqual([
        ["label", "add", "type::bug", "alice"],
        ["label", "add", "priority::1", "alice"],
        ["label", "remove", "frontend", "alice"],
        ["milestone", "add", "v1.0", "alice"],
        ["state", "closed", "!12", "bob"],
        ["state", "reopened", null, "bob"],
      ]);
      expect(notesOf(body).map((note) => note.body_html)).toEqual([
        "<p>Reproduced on staging.</p>",
        "<p>Internal: customer escalation, do not share.</p>",
        "<p>added ~type::bug label</p>",
      ]);
      const times = notesOf(body).map((note) => Date.parse(note.created_at));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(graphqlTokens(ctx(), since)).toEqual([USER_TOKEN, USER_TOKEN]);
    });

    it("returns empty development lists for an issue without merge requests or branches", async () => {
      const reply = await ctx().anon.get("/api/gitlab/projects/99/issues/3", { headers: user });
      expectReply(reply, 200, issueDetail);
      expect(asObject(reply.json).development).toEqual({
        closing_merge_requests: [],
        related_merge_requests: [],
        related_branches: [],
      });
      expect((asObject(reply.json).participants as { username: string }[]).map((p) => p.username)).toEqual(["alice", "carol"]);
    });

    it("falls back to the server token for tracked projects and hides internal notes", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/projects/99/issues/2");
      expectReply(reply, 200, issueDetail);
      expect(notesOf(reply.json).map((note) => note.body_html)).toEqual([
        "<p>Reproduced on staging.</p>",
        "<p>added ~type::bug label</p>",
      ]);
      expect(notesOf(reply.json).some((note) => note.system)).toBe(true);
      expect(graphqlTokens(ctx(), since)).toEqual([SERVER_TOKEN, SERVER_TOKEN]);
    });

    it("refuses confidential issues for the server token with 403", async () => {
      expectDetail(
        await ctx().anon.get("/api/gitlab/projects/99/issues/9"),
        403,
        "Connect your GitLab account to view this confidential issue.",
      );
    });

    it("shows confidential issues to a user token", async () => {
      const reply = await ctx().anon.get("/api/gitlab/projects/99/issues/9", { headers: user });
      expectReply(reply, 200, issueDetail);
      expect(reply.json).toMatchObject({ title: "Confidential: security audit", description_html: "<p>Findings are private.</p>" });
    });

    it("refuses the server token for projects Insights does not track", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectDetail(await anon.get("/api/gitlab/projects/103/issues/1"), 401, NEED_TOKEN_FOR_PROJECT);
      expect(mock.requests.length, "no request reaches GitLab").toBe(since);
    });

    it("serves untracked projects to a user token", async () => {
      const reply = await ctx().anon.get("/api/gitlab/projects/103/issues/1", { headers: user });
      expectReply(reply, 200, issueDetail);
      expect(reply.json).toMatchObject({ project_id: 103, iid: 1, title: "Secret roadmap" });
    });

    it("flags a truncated notes list", async () => {
      const reply = await ctx().anon.get("/api/gitlab/projects/99/issues/12", { headers: user });
      expect(asObject(reply.json).notes_truncated).toBe(true);
    });

    it("gives each note its REST ids, raw text and whether the token's user may edit it", async () => {
      const { anon, mock } = ctx();
      const own = notesOf((await anon.get("/api/gitlab/projects/99/issues/2", { headers: user })).json);
      expect(own.map((n) => [n.body, n.can_edit])).toEqual([
        ["Reproduced on staging.", true],
        ["Internal: customer escalation, do not share.", false],
        ["added ~type::bug label", false],
      ]);
      const [first] = mock.issue(99, 2).notes;
      expect(own[0]).toMatchObject({ id: `gid://gitlab/Note/${first?.id}`, note_id: first?.id, discussion_id: first?.discussionId });
      expect(own[0]?.discussion_id).toMatch(/^[0-9a-f]{40}$/);
      const system = own[2];
      expect(system).toMatchObject({ system: true, can_edit: false, note_id: null });
      expect(system?.id).toMatch(/^gid:\/\/gitlab\/LabelNote\/[0-9a-f]{40}$/);

      const other = notesOf((await anon.get("/api/gitlab/projects/99/issues/2", { headers: { [TOKEN]: "other-user-token" } })).json);
      expect(other.map((n) => n.can_edit)).toEqual([false, true, false]);
    });

    describe("older notes", () => {
      const ISSUE = "/api/gitlab/projects/99/issues/13";

      /** 230 notes on an issue that has none, removed again afterwards. */
      async function withManyNotes(run: (ids: number[]) => Promise<void>): Promise<void> {
        const { mock } = ctx();
        const issue = mock.issue(99, 13);
        const before = issue.notes;
        issue.notes = Array.from({ length: 230 }, (_, index) => ({
          id: 700_000 + index,
          discussionId: `${index}`.padStart(40, "0"),
          body: `note ${index}`,
          bodyHtml: `<p>note ${index}</p>`,
          system: false,
          internal: index === 5,
          createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString().replace(/\.\d{3}Z$/, "Z"),
          authorUsername: "alice",
          awards: [],
        }));
        try {
          await run(issue.notes.map((n) => n.id));
        } finally {
          issue.notes = before;
        }
      }

      it("pages back through the notes with the cursor, 100 at a time", async () => {
        await withManyNotes(async (ids) => {
          const { anon } = ctx();
          const detail = asObject((await anon.get(ISSUE, { headers: user })).json);
          expect(detail).toMatchObject({ notes_truncated: true, notes_cursor: "130" });
          expect(notesOf(detail).map((n) => n.note_id)).toEqual(ids.slice(130));

          const second = await anon.get(`${ISSUE}/notes?before=130`, { headers: user });
          expectReply(second, 200, issueNotesPage);
          expect(asObject(second.json)).toMatchObject({ notes_truncated: true, notes_cursor: "30" });
          expect(notesOf(second.json).map((n) => n.note_id)).toEqual(ids.slice(30, 130));

          const last = await anon.get(`${ISSUE}/notes?before=30`, { headers: user });
          expectReply(last, 200, issueNotesPage);
          expect(asObject(last.json)).toMatchObject({ notes_truncated: false, notes_cursor: "0" });
          expect(notesOf(last.json).map((n) => n.note_id)).toEqual(ids.slice(0, 30));
        });
      });

      it("hides internal notes from the server token and sends the cursor to GitLab as a variable", async () => {
        await withManyNotes(async (ids) => {
          const { anon, mock } = ctx();
          const since = mock.requests.length;
          const page = await anon.get(`${ISSUE}/notes?before=30`);
          expectReply(page, 200, issueNotesPage);
          expect(notesOf(page.json).map((n) => n.note_id)).toEqual(ids.slice(0, 30).filter((id) => id !== 700_005));
          const sent = mock.requests.slice(since).find((r) => r.path === "/api/graphql");
          expect(sent?.token).toBe(SERVER_TOKEN);
          expect((sent?.body as { variables: unknown }).variables).toEqual({ ids: ["gid://gitlab/Project/99"], iid: "13", before: "30" });
        });
      });

      it("answers an issue's first cursor with an empty last page", async () => {
        const reply = await ctx().anon.get("/api/gitlab/projects/99/issues/12/notes?before=0", { headers: user });
        expectReply(reply, 200, issueNotesPage);
        expect(reply.json).toEqual({ notes: [], notes_truncated: false, notes_cursor: null });
      });

      it("keeps the token and issue rules of the detail", async () => {
        const { anon } = ctx();
        expectDetail(await anon.get("/api/gitlab/projects/103/issues/1/notes?before=1"), 401, NEED_TOKEN_FOR_PROJECT);
        expectDetail(
          await anon.get("/api/gitlab/projects/99/issues/9/notes?before=1"),
          403,
          "Connect your GitLab account to view this confidential issue.",
        );
        expectDetail(await anon.get("/api/gitlab/projects/99/issues/999/notes?before=1", { headers: user }), 404, "Not found in GitLab.");
        expectDetail(
          await anon.get(`${ISSUE}/notes?before=1`, { headers: { [TOKEN]: "bad-token" } }),
          401,
          "GitLab rejected the access token.",
        );
      });

      it("rejects a missing or malformed cursor with a 422 before calling GitLab", async () => {
        const { anon, mock } = ctx();
        const since = mock.requests.length;
        for (const query of ["", "?before=", "?before=a%20b", "?before=..%2Fx"]) {
          expectReply(await anon.get(`${ISSUE}/notes${query}`, { headers: user }), 422, validationError);
        }
        expect(mock.requests.length).toBe(since);
      });
    });

    it("maps GitLab errors: 404 for unknown issues and projects, 401 for bad tokens", async () => {
      const { anon } = ctx();
      expectDetail(await anon.get("/api/gitlab/projects/99/issues/999", { headers: user }), 404, "Not found in GitLab.");
      expectDetail(await anon.get("/api/gitlab/projects/998/issues/1", { headers: user }), 404, "Not found in GitLab.");
      expectDetail(
        await anon.get("/api/gitlab/projects/99/issues/2", { headers: { [TOKEN]: "bad-token" } }),
        401,
        "GitLab rejected the access token.",
      );
    });

    it("rejects non-integer ids with a 422 validation error", async () => {
      const { anon } = ctx();
      expectReply(await anon.get("/api/gitlab/projects/abc/issues/1", { headers: user }), 422, validationError);
      expectReply(await anon.get("/api/gitlab/projects/99/issues/xyz", { headers: user }), 422, validationError);
    });
  });

  describe("GET /api/gitlab/projects/{id}/labels", () => {
    it("lists every label page of a tracked project with the server token", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/projects/99/labels");
      expectReply(reply, 200, arr(obj({ name: str, color: str, text_color: str })));
      const expected = mock.project(99).labels.map((l) => ({ name: l.name, color: l.color, text_color: l.textColor }));
      expect(expected.length).toBeGreaterThan(mock.project(99).maxPerPage);
      expect(reply.json).toEqual(expected);
      const calls = mock.requests.slice(since).filter((r) => r.path === "/api/v4/projects/99/labels");
      expect(calls.length, "label pages requested").toBeGreaterThan(1);
      expect(new Set(calls.map((r) => r.token))).toEqual(new Set([SERVER_TOKEN]));
    });

    it("uses the user token when given", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectReply(await anon.get("/api/gitlab/projects/103/labels", { headers: user }), 200);
      expect(new Set(mock.requests.slice(since).map((r) => r.token))).toEqual(new Set([USER_TOKEN]));
    });

    it("requires a user token for untracked projects", async () => {
      expectDetail(await ctx().anon.get("/api/gitlab/projects/103/labels"), 401, NEED_TOKEN_FOR_PROJECT);
    });

    it("maps GitLab 403, 404 and 5xx", async () => {
      const { anon } = ctx();
      expectDetail(
        await anon.get("/api/gitlab/projects/104/labels", { headers: user }),
        403,
        "GitLab denied this action for your account.",
      );
      expectDetail(await anon.get("/api/gitlab/projects/998/labels", { headers: user }), 404, "Not found in GitLab.");
      expectDetail(await anon.get("/api/gitlab/projects/105/labels", { headers: user }), 502, "GitLab request failed.");
    });
  });
}

interface UploadCase {
  file: string;
  secret: string;
  status: number;
  contentType?: string;
  attachment?: boolean;
  why: string;
}

const UPLOAD_CASES: UploadCase[] = [
  { file: "screen.png", secret: SECRETS.png, status: 200, contentType: "image/png", why: "PNG magic bytes, octet-stream upstream" },
  { file: "my%20pic.png", secret: SECRETS.png, status: 200, contentType: "image/png", why: "percent-encoded file name" },
  { file: "typed.png", secret: SECRETS.png, status: 200, contentType: "image/png", why: "image type already set upstream" },
  { file: "photo.jpg", secret: SECRETS.jpeg, status: 200, contentType: "image/jpeg", why: "JPEG magic bytes" },
  { file: "anim.gif", secret: SECRETS.gif, status: 200, contentType: "image/gif", why: "GIF magic bytes" },
  { file: "pic.webp", secret: SECRETS.webp, status: 200, contentType: "image/webp", why: "RIFF/WEBP magic bytes" },
  { file: "diagram.svg", secret: SECRETS.svg, status: 200, contentType: "image/svg+xml", attachment: true, why: "SVG served as text/plain upstream" },
  { file: "plain.svg", secret: SECRETS.svg, status: 200, contentType: "image/svg+xml", attachment: true, why: "SVG with xml prolog, octet-stream upstream" },
  { file: "actually-jpeg.png", secret: SECRETS.spoof, status: 200, contentType: "image/jpeg", why: ".png name, JPEG content" },
  { file: "actually-png.svg", secret: SECRETS.spoof, status: 200, contentType: "image/png", why: ".svg name, PNG content" },
  { file: "script.svg", secret: SECRETS.spoof, status: 415, why: ".svg name, HTML content" },
  { file: "notes.png", secret: SECRETS.spoof, status: 415, why: ".png name, text content" },
  { file: "page.png", secret: SECRETS.spoof, status: 415, why: "text/html upstream" },
  { file: "notes.txt", secret: SECRETS.spoof, status: 415, why: "text/plain upstream, not an SVG name" },
];

export function gitlabUploads(ctx: () => Ctx): void {
  describe("GET /api/gitlab/projects/{id}/uploads/{secret}/{filename}", () => {
    it.each(UPLOAD_CASES)("$file ($why) -> $status", async ({ file, secret, status, contentType, attachment }) => {
      const { anon, mock } = ctx();
      const reply = await anon.get(`/api/gitlab/projects/99/uploads/${secret}/${file}`);
      if (status === 415) {
        expectDetail(reply, 415, "Only image uploads can be shown in Insights for GitLab.");
        return;
      }
      expect(reply.status, reply.text.slice(0, 200)).toBe(200);
      expect(reply.headers.get("content-type")).toBe(contentType);
      expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
      expect(reply.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      expect(reply.headers.get("cache-control")).toBe("private, max-age=300");
      if (attachment) expect(reply.headers.get("content-disposition")).toBe("attachment");
      else expect(reply.headers.get("content-disposition")).toBeNull();
      const stored = mock.project(99).uploads.find((u) => u.secret === secret && encodeURIComponent(u.filename) === encodeURIComponent(decodeURIComponent(file)));
      expect(stored, "fixture exists in mock").toBeDefined();
      expect(reply.bytes.equals(stored?.content ?? Buffer.alloc(0))).toBe(true);
    });

    it("downloads with the server token for tracked projects and the user token otherwise", async () => {
      const { anon, mock } = ctx();
      const upload = (token: string | null): Promise<unknown> =>
        anon.get(`/api/gitlab/projects/99/uploads/${SECRETS.png}/screen.png`, { headers: token ? { [TOKEN]: token } : {} });
      let since = mock.requests.length;
      await upload(null);
      expect(mock.requests.slice(since).map((r) => [r.path, r.token])).toEqual([
        [`/api/v4/projects/99/uploads/${SECRETS.png}/screen.png`, SERVER_TOKEN],
      ]);
      since = mock.requests.length;
      await upload(USER_TOKEN);
      expect(mock.requests.slice(since).map((r) => r.token)).toEqual([USER_TOKEN]);
    });

    it("maps a missing upstream file to 404", async () => {
      expectDetail(
        await ctx().anon.get(`/api/gitlab/projects/99/uploads/${SECRETS.png}/missing.png`),
        404,
        "Not found in GitLab.",
      );
    });

    it("rejects malformed secrets with a 422 validation error", async () => {
      const reply = await ctx().anon.get("/api/gitlab/projects/99/uploads/not-a-secret/a.png");
      expectReply(reply, 422, validationError);
    });

    // URL normalization resolves `.` and `..` before routing, so these end in the unknown-API-path 404.
    const DOT_NAMES = ["..", "%2E%2E", "."];

    it.each(DOT_NAMES)("never forwards the file name %s to GitLab and answers 404", async (name) => {
      const { server, mock } = ctx();
      const since = mock.requests.length;
      const reply = await rawRequest(server.baseUrl, "GET", `/api/gitlab/projects/99/uploads/${SECRETS.png}/${name}`);
      expect(reply.status, reply.text.slice(0, 200)).toBe(404);
      expect(mock.requests.length).toBe(since);
    });

    it("refuses untracked projects without a user token", async () => {
      expectDetail(
        await ctx().anon.get(`/api/gitlab/projects/103/uploads/${SECRETS.png}/a.png`),
        401,
        NEED_TOKEN_FOR_PROJECT,
      );
    });
  });
}

export function gitlabWrites(ctx: () => Ctx): void {
  describe("POST /api/gitlab/projects/{id}/issues/{iid}/notes", () => {
    it("requires a user token even when a server token exists", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectDetail(await anon.post("/api/gitlab/projects/99/issues/3/notes", { body: "hi" }), 401, NEED_TOKEN);
      expect(mock.requests.length).toBe(since);
    });

    it("rejects blank comments with a 422 validation error", async () => {
      const reply = await ctx().anon.post("/api/gitlab/projects/99/issues/3/notes", { body: "  " }, { headers: user });
      expectReply(reply, 422, validationError);
      expect(JSON.stringify(reply.json)).toContain("Comment body must not be blank.");
    });

    it("adds the note in GitLab and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.post("/api/gitlab/projects/99/issues/3/notes", { body: "contract note" }, { headers: user });
      expectReply(reply, 200, issueDetail);
      expect(reply.json).toMatchObject({ iid: 3, server_write_enabled: false });
      expect(notesOf(reply.json).at(-1)?.body_html).toBe("<p>contract note</p>");
      const post = mock.requests.slice(since).find((r) => r.method === "POST" && r.path.endsWith("/issues/3/notes"));
      expect(post).toMatchObject({ token: USER_TOKEN, body: { body: "contract note" } });
    });

    it("maps a missing issue to 404", async () => {
      expectDetail(
        await ctx().anon.post("/api/gitlab/projects/99/issues/999/notes", { body: "x" }, { headers: user }),
        404,
        "Not found in GitLab.",
      );
    });
  });

  describe("PUT /api/gitlab/projects/{id}/issues/{iid}/labels", () => {
    it("requires a user token", async () => {
      expectDetail(await ctx().anon.put("/api/gitlab/projects/99/issues/3/labels", { add: ["x"] }), 401, NEED_TOKEN);
    });

    it("requires at least one label to add or remove", async () => {
      const reply = await ctx().anon.put("/api/gitlab/projects/99/issues/3/labels", { add: [], remove: [] }, { headers: user });
      expectReply(reply, 422, validationError);
      expect(JSON.stringify(reply.json)).toContain("Provide at least one label to add or remove.");
    });

    it("sends add_labels and remove_labels and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.put(
        "/api/gitlab/projects/99/issues/10/labels",
        { add: ["backend", "frontend"], remove: ["workflow::implementation"] },
        { headers: user },
      );
      expectReply(reply, 200, issueDetail);
      const names = (asObject(reply.json).labels as { name: string }[]).map((label) => label.name);
      expect(names).toContain("backend");
      expect(names).not.toContain("workflow::implementation");
      const put = mock.requests.slice(since).find((r) => r.method === "PUT");
      expect(put).toMatchObject({
        path: "/api/v4/projects/99/issues/10",
        token: USER_TOKEN,
        body: { add_labels: "backend,frontend", remove_labels: "workflow::implementation" },
      });
    });

    it("omits empty add or remove lists from the GitLab request", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectReply(await anon.put("/api/gitlab/projects/99/issues/10/labels", { remove: ["backend"] }, { headers: user }), 200);
      const put = mock.requests.slice(since).find((r) => r.method === "PUT");
      expect(put?.body).toEqual({ remove_labels: "backend" });
    });
  });

  describe("POST /api/gitlab/projects/{id}/sync", () => {
    it("requires a user token", async () => {
      expectDetail(await ctx().anon.post("/api/gitlab/projects/99/sync"), 401, NEED_TOKEN);
    });

    it("404s for projects Insights does not track", async () => {
      expectDetail(
        await ctx().anon.post("/api/gitlab/projects/103/sync", undefined, { headers: user }),
        404,
        "Project is not tracked by Insights for GitLab.",
      );
    });

    it("checks project access with the user's token", async () => {
      expectDetail(
        await ctx().anon.post("/api/gitlab/projects/99/sync", undefined, { headers: { [TOKEN]: "bad-token" } }),
        401,
        "GitLab rejected the access token.",
      );
    });

    it("re-syncs the project so the dashboard reflects an earlier write", async () => {
      const { anon, mock } = ctx();
      const dashboardIssue = async (): Promise<Record<string, unknown>> => {
        const issues = asObject((await anon.get("/api/dashboard")).json).issues as Record<string, unknown>[];
        const found = issues.find((issue) => issue.project_id === 99 && issue.iid === 10);
        if (!found) throw new Error("issue 99#10 missing");
        return found;
      };
      expect(mock.issue(99, 10).labels).not.toContain("workflow::implementation");
      const reply = await anon.post("/api/gitlab/projects/99/sync", undefined, { headers: user });
      expectReply(reply, 200, obj({ success: bool }));
      expect(reply.json).toEqual({ success: true });
      const labels = (await dashboardIssue()).labels as string[];
      expect(labels).toContain("frontend");
      expect(labels).not.toContain("workflow::implementation");
    });
  });
}

export function gitlabMyWork(ctx: () => Ctx): void {
  const own = { [TOKEN]: USER_TOKEN };

  describe("GET /api/gitlab/my-work", () => {
    it("requires the X-GitLab-Token header", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectDetail(await anon.get("/api/gitlab/my-work"), 401, NEED_TOKEN);
      expectDetail(await anon.get("/api/gitlab/my-work", { headers: { [TOKEN]: "   " } }), 401, NEED_TOKEN);
      expect(mock.requests.length).toBe(since);
    });

    it("maps a GitLab 401 to 'GitLab rejected the access token.'", async () => {
      expectDetail(await ctx().anon.get("/api/gitlab/my-work", { headers: { [TOKEN]: "bad-token" } }), 401, "GitLab rejected the access token.");
    });

    it("lists the user's work items, merge requests and pending to-dos, read with the user's token", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/my-work", { headers: own });
      expectReply(reply, 200, myWork);
      const body = reply.json as {
        user: { username: string };
        work_items: { items: { id: number; reference: string }[]; more: boolean };
        assigned_merge_requests: { items: { id: number; draft: boolean }[]; more: boolean };
        review_requests: { items: { id: number }[]; more: boolean };
        todos: { items: { id: number; target_id: number | null; project_path: string | null; author_name: string | null }[]; more: boolean };
      };
      expect(body.user.username).toBe("alice");
      expect(reply.headers.get("cache-control")).toBe("private, no-store");

      const readable = mock.dataset.projects.filter((p) => p.failStatus === null && (p.onlyUsers === null || p.onlyUsers.includes("alice")));
      const assigned = readable.flatMap((p) => p.issues.filter((i) => i.assigneeUsername === "alice" && i.state === "opened"));
      expect(assigned.length).toBeGreaterThan(0);
      expect(body.work_items.items.map((i) => i.id).sort()).toEqual(assigned.map((i) => i.id).sort());
      expect(body.work_items.items.every((i) => /^acme\/[a-z]+#\d+$/.test(i.reference))).toBe(true);
      expect(body.assigned_merge_requests.items.map((m) => [m.id, m.draft])).toEqual([
        [9916, false],
        [9915, true],
      ]);
      expect(body.review_requests.items.map((m) => m.id)).toEqual([9917]);
      expect(body.todos.items.map((t) => [t.id, t.target_id, t.project_path, t.author_name])).toEqual([
        [703, 9917, "acme/web", "Bob Example"],
        [702, 9916, "acme/web", "Carol Example"],
        [701, 99002, "acme/web", "Bob Example"],
      ]);
      expect([body.work_items.more, body.assigned_merge_requests.more, body.review_requests.more, body.todos.more]).toEqual([false, false, false, false]);

      const seen = mock.requests.slice(since);
      expect(new Set(seen.map((r) => r.token))).toEqual(new Set([USER_TOKEN]));
      expect(seen.find((r) => r.path === "/api/v4/todos")?.params.get("state")).toBe("pending");
      expect(seen.find((r) => r.path === "/api/v4/merge_requests" && r.params.has("reviewer_id"))?.params.get("reviewer_id")).toBe("2");
    });
  });

  describe("POST /api/gitlab/todos/{id}/done", () => {
    it("requires the X-GitLab-Token header and a positive integer id", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectDetail(await anon.post("/api/gitlab/todos/701/done"), 401, NEED_TOKEN);
      for (const id of ["0", "abc"]) {
        expectReply(await anon.post(`/api/gitlab/todos/${id}/done`, undefined, { headers: own }), 422, validationError);
      }
      expect(mock.requests.length).toBe(since);
    });

    it("passes GitLab's 403 for a token without the api scope on, and leaves the to-do pending", async () => {
      const { anon, mock } = ctx();
      expectDetail(
        await anon.post("/api/gitlab/todos/701/done", undefined, { headers: { [TOKEN]: SERVER_TOKEN } }),
        403,
        "GitLab denied this action for your account.",
      );
      expect(mock.dataset.todos.find((t) => t.id === 701)?.state).toBe("pending");
    });

    it("marks one to-do done with the user's token and drops it from the list", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.post("/api/gitlab/todos/701/done", undefined, { headers: own });
      expectReply(reply, 200, okShape);
      expect(reply.json).toEqual({ ok: true });
      const sent = mock.requests.slice(since).filter((r) => r.method === "POST");
      expect(sent.map((r) => [r.path, r.token])).toEqual([["/api/v4/todos/701/mark_as_done", USER_TOKEN]]);

      const list = await anon.get("/api/gitlab/my-work", { headers: own });
      expect((list.json as { todos: { items: { id: number }[] } }).todos.items.map((t) => t.id)).toEqual([703, 702]);
    });

    it("answers 404 for a to-do of someone else", async () => {
      expectDetail(await ctx().anon.post("/api/gitlab/todos/710/done", undefined, { headers: own }), 404, "Not found in GitLab.");
    });
  });
}
