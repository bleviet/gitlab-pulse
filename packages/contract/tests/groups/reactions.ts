import { describe, expect, it } from "vitest";

import { OTHER_USER_TOKEN, USER_TOKEN } from "../../src/dataset.js";
import { asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { arr, epicSuggestions, issueDetail, mergeRequestSuggestion } from "../../src/shapes.js";

const TOKEN = "X-GitLab-Token";
const user = { [TOKEN]: USER_TOKEN };
const ISSUE = "/api/gitlab/projects/99/issues/3";
const PROJECT = "/api/gitlab/projects/99";

interface Reaction {
  name: string;
  emoji: string;
  count: number;
  users: string[];
  mine: boolean;
}

const reactionsOf = (body: unknown): Reaction[] => asObject(body).reactions as Reaction[];
const noteReactions = (body: unknown, author: string): Reaction[] =>
  (asObject(body).notes as { author: { username: string } | null; reactions: Reaction[] }[]).find(
    (n) => n.author?.username === author,
  )?.reactions ?? [];

/** Reactions on the issue and its comments, and the `!` and `&` suggestions. */
export function reactionsAndSuggestions(ctx: () => Ctx): void {
  describe("reactions", () => {
    it("lists the awards of the issue and of each note, grouped by emoji in the order they were given", async () => {
      const { anon } = ctx();
      const reply = await anon.get(ISSUE, { headers: user });
      expectReply(reply, 200, issueDetail);
      expect(asObject(reply.json).current_username).toBe("alice");
      expect(reactionsOf(reply.json)).toEqual([
        { name: "thumbsup", emoji: "\u{1F44D}", count: 2, users: ["bob", "carol"], mine: false },
        { name: "heart", emoji: "❤️", count: 1, users: ["carol"], mine: false },
      ]);
      expect(noteReactions(reply.json, "carol")).toEqual([
        { name: "tada", emoji: "\u{1F389}", count: 1, users: ["bob"], mine: false },
        { name: "thumbsup", emoji: "\u{1F44D}", count: 1, users: ["alice"], mine: true },
      ]);
    });

    it("marks the awards of the token's user, whoever that is", async () => {
      const reply = await ctx().anon.get(ISSUE, { headers: { [TOKEN]: OTHER_USER_TOKEN } });
      expect(asObject(reply.json).current_username).toBe("bob");
      expect(reactionsOf(reply.json).map((r) => [r.name, r.mine])).toEqual([
        ["thumbsup", true],
        ["heart", false],
      ]);
    });

    it("toggles an emoji on the issue and on a note with the user's token, and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const issue = mock.issue(99, 3);
      const carols = issue.notes.find((n) => n.authorUsername === "carol");
      const since = mock.requests.length;

      const added = await anon.post(`${ISSUE}/reactions`, { name: "rocket" }, { headers: user });
      expectReply(added, 200, issueDetail);
      expect(reactionsOf(added.json).at(-1)).toEqual({ name: "rocket", emoji: "\u{1F680}", count: 1, users: ["alice"], mine: true });

      const noted = await anon.post(`${ISSUE}/reactions`, { name: "thumbsup", note_id: carols?.id }, { headers: user });
      expectReply(noted, 200, issueDetail);
      expect(noteReactions(noted.json, "carol").map((r) => r.name)).toEqual(["tada"]);

      const removed = await anon.post(`${ISSUE}/reactions`, { name: "rocket" }, { headers: user });
      expect(reactionsOf(removed.json).map((r) => r.name)).toEqual(["thumbsup", "heart"]);
      expectReply(await anon.post(`${ISSUE}/reactions`, { name: "thumbsup", note_id: carols?.id }, { headers: user }), 200, issueDetail);
      expect(carols?.awards).toEqual([
        { name: "tada", username: "bob" },
        { name: "thumbsup", username: "alice" },
      ]);

      const mutations = mock.requests.slice(since).filter((r) => r.path === "/api/graphql" && JSON.stringify(r.body).includes("awardEmojiToggle"));
      expect(mutations.map((r) => [r.token, (asObject(r.body).variables as { input: unknown }).input])).toEqual([
        [USER_TOKEN, { awardableId: `gid://gitlab/Issue/${issue.id}`, name: "rocket" }],
        [USER_TOKEN, { awardableId: `gid://gitlab/Note/${carols?.id}`, name: "thumbsup" }],
        [USER_TOKEN, { awardableId: `gid://gitlab/Issue/${issue.id}`, name: "rocket" }],
        [USER_TOKEN, { awardableId: `gid://gitlab/Note/${carols?.id}`, name: "thumbsup" }],
      ]);
    });

    it("rejects a bad emoji name or note id with 422 before any GitLab request", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      for (const body of [{}, { name: "Not Valid" }, { name: "" }, { name: "a".repeat(65) }, { name: "rocket", note_id: 0 }, { name: "rocket", note_id: "3" }]) {
        const reply = await anon.post(`${ISSUE}/reactions`, body, { headers: user });
        expect(reply.status, JSON.stringify(body)).toBe(422);
      }
      expect(mock.requests.length).toBe(since);
    });

    it("passes on GitLab's 404 for an unknown issue, an unknown note or a note of another issue, and its refusal of an unknown emoji", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const elsewhere = mock.issue(99, 2).notes.find((n) => !n.system)?.id;
      expectDetail(await anon.post("/api/gitlab/projects/99/issues/999/reactions", { name: "rocket" }, { headers: user }), 404, "Not found in GitLab.");
      for (const note_id of [987654, elsewhere]) {
        expectDetail(await anon.post(`${ISSUE}/reactions`, { name: "rocket", note_id }, { headers: user }), 404, "Not found in GitLab.");
      }
      expect(mock.requests.slice(since).filter((r) => JSON.stringify(r.body).includes("awardEmojiToggle"))).toEqual([]);
      expectDetail(await anon.post(`${ISSUE}/reactions`, { name: "no_such_emoji" }, { headers: user }), 422, "no_such_emoji is not a valid emoji name");
    });

    it("shows no issue reactions, but the detail and the note reactions, when the work item widgets cannot be read", async () => {
      const { anon, mock } = ctx();
      mock.failWorkItemWidgets = true;
      try {
        const reply = await anon.get(ISSUE, { headers: user });
        expectReply(reply, 200, issueDetail);
        expect(reactionsOf(reply.json)).toEqual([]);
        expect(asObject(reply.json)).toMatchObject({ development: null, participants: null, current_username: "alice" });
        expect(noteReactions(reply.json, "carol").map((r) => r.name)).toEqual(["tada", "thumbsup"]);
      } finally {
        mock.failWorkItemWidgets = false;
      }
    });
  });

  describe("merge request and epic suggestions", () => {
    it("lists open merge requests matching the text, newest first, with the draft flag", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const all = await anon.get(`${PROJECT}/merge-requests?query=`, { headers: user });
      expectReply(all, 200, arr(mergeRequestSuggestion));
      expect(all.json).toEqual([
        { iid: 17, title: "Refactor the auth module", draft: false },
        { iid: 16, title: "Add dark mode toggle", draft: false },
        { iid: 15, title: "Draft: harden the session store", draft: true },
      ]);
      const found = await anon.get(`${PROJECT}/merge-requests?query=DARK`, { headers: user });
      expect((found.json as { iid: number }[]).map((mr) => mr.iid)).toEqual([16]);

      const listings = mock.requests.slice(since).filter((r) => r.path.endsWith("/merge_requests"));
      expect(listings.map((r) => [r.token, r.params.get("state"), r.params.get("per_page"), r.params.get("order_by"), r.params.get("search")])).toEqual([
        [USER_TOKEN, "opened", "8", "updated_at", null],
        [USER_TOKEN, "opened", "8", "updated_at", "DARK"],
      ]);
    });

    it("also matches the iid when the text is digits, ahead of the title matches", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get(`${PROJECT}/merge-requests?query=15`, { headers: user });
      expect(reply.json).toEqual([{ iid: 15, title: "Draft: harden the session store", draft: true }]);
      const listings = mock.requests.slice(since).filter((r) => r.path.endsWith("/merge_requests"));
      expect(listings.map((r) => [r.params.getAll("iids[]"), r.params.get("search")])).toEqual([
        [["15"], null],
        [[], "15"],
      ]);
    });

    it("lists the open epics of the project's group and says when GitLab has none to offer", async () => {
      const { anon, mock } = ctx();
      const all = await anon.get(`${PROJECT}/epics?query=`, { headers: user });
      expectReply(all, 200, epicSuggestions);
      expect(all.json).toEqual({
        available: true,
        epics: [
          { iid: 1, title: "Checkout redesign" },
          { iid: 2, title: "Platform migration" },
        ],
      });
      expect(mock.requests.filter((r) => r.path === "/api/v4/groups/7/epics").at(-1)?.params.get("state")).toBe("opened");
      expect((await anon.get(`${PROJECT}/epics?query=plat`, { headers: user })).json).toEqual({
        available: true,
        epics: [{ iid: 2, title: "Platform migration" }],
      });

      mock.epicsLicensed = false;
      try {
        const free = await anon.get(`${PROJECT}/epics?query=`, { headers: user });
        expectReply(free, 200, epicSuggestions);
        expect(free.json).toEqual({ available: false, epics: [] });
      } finally {
        mock.epicsLicensed = true;
      }
    });

    it("has no epics for a project in a user namespace and does not ask GitLab for them", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const reply = await anon.get("/api/gitlab/projects/103/epics?query=", { headers: user });
      expect(reply.json).toEqual({ available: false, epics: [] });
      expect(mock.requests.slice(since).filter((r) => r.path.includes("/groups/"))).toEqual([]);
    });

    it("passes on GitLab's 404 and 403 for the project itself, and rejects a search over 100 characters", async () => {
      const { anon } = ctx();
      expectDetail(await anon.get("/api/gitlab/projects/998/epics?query=", { headers: user }), 404, "Not found in GitLab.");
      expectDetail(await anon.get("/api/gitlab/projects/104/merge-requests?query=", { headers: user }), 403, "GitLab denied this action for your account.");
      for (const path of ["merge-requests", "epics"]) {
        expect((await anon.get(`${PROJECT}/${path}?query=${"x".repeat(101)}`, { headers: user })).status).toBe(422);
      }
    });
  });
}
