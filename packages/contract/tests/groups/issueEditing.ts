import { describe, expect, it } from "vitest";

import { USER_TOKEN } from "../../src/dataset.js";
import { asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { arr, issueDetail, issueEditState, issueMember, issueMilestone, obj, str, validationError } from "../../src/shapes.js";

const TOKEN = "X-GitLab-Token";
const user = { [TOKEN]: USER_TOKEN };
const NEED_TOKEN = "A personal GitLab access token is required for this action.";
const STALE = "This issue was changed in GitLab since you opened it. Reload to see the latest version.";
const ISSUE = "/api/gitlab/projects/99/issues/3";
const PROJECT = "/api/gitlab/projects/99";

/** Editing assignees, milestone, state, due date, weight and description with the user's own token. */
export function issueEditing(ctx: () => Ctx): void {
  describe("issue editing", () => {
    it("requires a user token on every route and never uses the server token", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const requests: [string, string, unknown][] = [
        ["GET", `${ISSUE}/edit`, undefined],
        ["GET", `${PROJECT}/members?query=a`, undefined],
        ["GET", `${PROJECT}/milestones`, undefined],
        ["POST", `${PROJECT}/markdown`, { text: "x" }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [2] }],
        ["PUT", `${ISSUE}/milestone`, { milestone_id: null }],
        ["PUT", `${ISSUE}/state`, { state_event: "close" }],
        ["PUT", `${ISSUE}/due-date`, { due_date: null }],
        ["PUT", `${ISSUE}/weight`, { weight: null }],
        ["PUT", `${ISSUE}/description`, { description: "x", updated_at: "2025-01-01T00:00:00Z" }],
      ];
      for (const [method, path, json] of requests) {
        expectDetail(await anon.request(method, path, { json }), 401, NEED_TOKEN);
      }
      expect(mock.requests.length).toBe(since);
    });

    it("reads the edit state, searches members and lists milestones", async () => {
      const { anon, mock } = ctx();
      const state = await anon.get(`${ISSUE}/edit`, { headers: user });
      expectReply(state, 200, issueEditState);
      expect(asObject(state.json).description).toBe(mock.issue(99, 3).description ?? "");

      const members = await anon.get(`${PROJECT}/members?query=ali`, { headers: user });
      expectReply(members, 200, arr(issueMember));
      expect((members.json as { username: string }[]).map((m) => m.username)).toEqual(["alice"]);
      expect(mock.requests.filter((r) => r.path.endsWith("/members/all")).at(-1)?.params.get("query")).toBe("ali");

      const milestones = await anon.get(`${PROJECT}/milestones`, { headers: user });
      expectReply(milestones, 200, arr(issueMilestone));
      expect((milestones.json as { state: string }[]).map((m) => m.state)).toEqual(["active", "closed"]);
    });

    it("reports the due date and whether the issue has a weight", async () => {
      const { anon, mock } = ctx();
      const paid = await anon.get(`${ISSUE}/edit`, { headers: user });
      expectReply(paid, 200, issueEditState);
      expect(asObject(paid.json)).toMatchObject({ due_date: null, weight: null, weight_available: true });
      expect(mock.issue(99, 3).weight).toBeNull();

      const free = await anon.get(`${PROJECT}/issues/1/edit`, { headers: user });
      expectReply(free, 200, issueEditState);
      expect(asObject(free.json)).toMatchObject({ weight: null, weight_available: false });
    });

    it("closes and reopens the issue, sets and clears the due date and weight, and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectReply(await anon.put(`${ISSUE}/state`, { state_event: "close" }, { headers: user }), 200, issueDetail);
      expect(mock.issue(99, 3).state).toBe("closed");
      expectReply(await anon.put(`${ISSUE}/state`, { state_event: "reopen" }, { headers: user }), 200, issueDetail);
      expect(mock.issue(99, 3).state).toBe("opened");

      expectReply(await anon.put(`${ISSUE}/due-date`, { due_date: "2030-05-06" }, { headers: user }), 200, issueDetail);
      expect(asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).due_date).toBe("2030-05-06");
      expectReply(await anon.put(`${ISSUE}/due-date`, { due_date: null }, { headers: user }), 200, issueDetail);
      expect(asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).due_date).toBeNull();

      expectReply(await anon.put(`${ISSUE}/weight`, { weight: 0 }, { headers: user }), 200, issueDetail);
      expect(asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).weight).toBe(0);
      expectReply(await anon.put(`${ISSUE}/weight`, { weight: 8 }, { headers: user }), 200, issueDetail);
      expect(asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).weight).toBe(8);
      expectReply(await anon.put(`${ISSUE}/weight`, { weight: null }, { headers: user }), 200, issueDetail);
      expect(asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).weight).toBeNull();

      const puts = mock.requests.slice(since).filter((r) => r.method === "PUT");
      expect(puts.map((r) => [r.token, r.body])).toEqual([
        [USER_TOKEN, { state_event: "close" }],
        [USER_TOKEN, { state_event: "reopen" }],
        [USER_TOKEN, { due_date: "2030-05-06" }],
        [USER_TOKEN, { due_date: null }],
        [USER_TOKEN, { weight: 0 }],
        [USER_TOKEN, { weight: 8 }],
        [USER_TOKEN, { weight: null }],
      ]);
    });

    it("renders Markdown in the project's context", async () => {
      const { anon, mock } = ctx();
      const reply = await anon.post(`${PROJECT}/markdown`, { text: "**hi**" }, { headers: user });
      expectReply(reply, 200, obj({ html: str }));
      expect(mock.requests.filter((r) => r.path === "/api/v4/markdown").at(-1)?.body).toEqual({
        text: "**hi**",
        gfm: true,
        project: "acme/web",
      });
    });

    it("sends assignee_ids, milestone_id and the description, and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      expectReply(await anon.put(`${ISSUE}/assignees`, { assignee_ids: [3] }, { headers: user }), 200, issueDetail);
      expectReply(await anon.put(`${ISSUE}/milestone`, { milestone_id: 5001 }, { headers: user }), 200, issueDetail);
      expectReply(await anon.put(`${ISSUE}/milestone`, { milestone_id: null }, { headers: user }), 200, issueDetail);
      const loaded = asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).updated_at;
      const saved = await anon.put(
        `${ISSUE}/description`,
        { description: "Edited **text**", updated_at: loaded },
        { headers: user },
      );
      expectReply(saved, 200, issueDetail);
      expect(asObject(saved.json).description_html).toBe("<p>Edited **text**</p>");

      const puts = mock.requests.slice(since).filter((r) => r.method === "PUT");
      expect(puts.map((r) => [r.token, r.body])).toEqual([
        [USER_TOKEN, { assignee_ids: [3] }],
        [USER_TOKEN, { milestone_id: 5001 }],
        [USER_TOKEN, { milestone_id: 0 }],
        [USER_TOKEN, { description: "Edited **text**" }],
      ]);
    });

    it("answers 409 and writes nothing when the issue changed since it was loaded", async () => {
      const { anon, mock } = ctx();
      const loaded = asObject((await anon.get(`${ISSUE}/edit`, { headers: user })).json).updated_at;
      mock.updateIssue(99, 3, { title: "Changed elsewhere" });
      const since = mock.requests.length;
      expectDetail(
        await anon.put(`${ISSUE}/description`, { description: "Mine", updated_at: loaded }, { headers: user }),
        409,
        STALE,
      );
      expect(mock.requests.slice(since).filter((r) => r.method === "PUT")).toEqual([]);
    });

    it("validates request bodies with a 422 before calling GitLab", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      for (const [method, path, json] of [
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: "2" }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [0] }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [2, 2] }],
        ["PUT", `${ISSUE}/milestone`, { milestone_id: 0 }],
        ["PUT", `${ISSUE}/state`, { state_event: "closed" }],
        ["PUT", `${ISSUE}/due-date`, { due_date: "2025-02-30" }],
        ["PUT", `${ISSUE}/due-date`, { due_date: "" }],
        ["PUT", `${ISSUE}/weight`, { weight: -1 }],
        ["PUT", `${ISSUE}/weight`, { weight: 1.5 }],
        ["PUT", `${ISSUE}/description`, { description: "x" }],
        ["PUT", `${ISSUE}/description`, { description: "x", updated_at: "yesterday" }],
        ["POST", `${PROJECT}/markdown`, {}],
      ] as const) {
        expectReply(await anon.request(method, path, { json, headers: user }), 422, validationError);
      }
      expect(mock.requests.length).toBe(since);
    });

    it("maps a missing issue to 404", async () => {
      expectDetail(await ctx().anon.get("/api/gitlab/projects/99/issues/999/edit", { headers: user }), 404, "Not found in GitLab.");
    });
  });
}
