import { describe, expect, it } from "vitest";

import { USER_TOKEN } from "../../src/dataset.js";
import { asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import type { IssuePatch } from "../../src/mockGitLab.js";
import {
  arr,
  createdIssue,
  issueDetail,
  issueEditState,
  issueMember,
  issueMilestone,
  issueTemplateRef,
  obj,
  str,
  validationError,
} from "../../src/shapes.js";

const TOKEN = "X-GitLab-Token";
const user = { [TOKEN]: USER_TOKEN };
const NEED_TOKEN = "A personal GitLab access token is required for this action.";
const STALE = "This issue was changed in GitLab since you opened it. Reload to see the latest version.";
const FIELD_CHANGED = "This field was changed in GitLab since you opened it.";
const ISSUE = "/api/gitlab/projects/99/issues/3";
const PROJECT = "/api/gitlab/projects/99";

/** What issue 99#3 looks like when the conflict tests start, whatever the earlier tests wrote. */
const STARTED: IssuePatch = {
  assigneeUsername: "alice",
  milestoneId: 5001,
  dueDate: null,
  weight: null,
  title: "Add dark mode",
};

/** One field's write, the value the editor started from, someone else's change, and what GitLab then has. */
interface FieldCase {
  route: string;
  body: Record<string, unknown>;
  expected: Record<string, unknown>;
  change: IssuePatch;
  conflict: { field: string; current: unknown };
  /** `expected` after "Apply mine anyway": the value GitLab reported. */
  anyway: Record<string, unknown>;
}

const FIELD_CASES: FieldCase[] = [
  {
    route: "assignees",
    body: { assignee_ids: [3] },
    expected: { expected_assignee_ids: [2] },
    change: { assigneeUsername: "carol" },
    conflict: { field: "assignees", current: [{ id: 4, username: "carol", name: "Carol Example" }] },
    anyway: { expected_assignee_ids: [4] },
  },
  {
    route: "milestone",
    body: { milestone_id: null },
    expected: { expected_milestone_id: 5001 },
    change: { milestoneId: 5002 },
    conflict: { field: "milestone", current: { id: 5002, title: "v0.9" } },
    anyway: { expected_milestone_id: 5002 },
  },
  {
    route: "due-date",
    body: { due_date: "2030-05-06" },
    expected: { expected_due_date: null },
    change: { dueDate: "2030-01-01" },
    conflict: { field: "due_date", current: "2030-01-01" },
    anyway: { expected_due_date: "2030-01-01" },
  },
  {
    route: "weight",
    body: { weight: 3 },
    expected: { expected_weight: null },
    change: { weight: 5 },
    conflict: { field: "weight", current: 5 },
    anyway: { expected_weight: 5 },
  },
  {
    route: "title",
    body: { title: "Mine" },
    expected: { expected_title: "Add dark mode" },
    change: { title: "Theirs" },
    conflict: { field: "title", current: "Theirs" },
    anyway: { expected_title: "Theirs" },
  },
];

/** Editing assignees, milestone, state, due date, title, weight and description with the user's own token. */
export function issueEditing(ctx: () => Ctx): void {
  describe("issue editing", () => {
    it("requires a user token on every route and never uses the server token", async () => {
      const { anon, mock } = ctx();
      const since = mock.requests.length;
      const requests: [string, string, unknown][] = [
        ["GET", `${ISSUE}/edit`, undefined],
        ["GET", `${PROJECT}/members?query=a`, undefined],
        ["GET", `${PROJECT}/milestones`, undefined],
        ["GET", `${PROJECT}/merge-requests?query=a`, undefined],
        ["GET", `${PROJECT}/epics?query=a`, undefined],
        ["POST", `${ISSUE}/reactions`, { name: "thumbsup" }],
        ["POST", `${PROJECT}/markdown`, { text: "x" }],
        ["POST", `${PROJECT}/issues`, { title: "x" }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [2] }],
        ["PUT", `${ISSUE}/milestone`, { milestone_id: null }],
        ["PUT", `${ISSUE}/state`, { state_event: "close" }],
        ["PUT", `${ISSUE}/due-date`, { due_date: null }],
        ["PUT", `${ISSUE}/title`, { title: "x" }],
        ["PUT", `${ISSUE}/weight`, { weight: null }],
        ["POST", `${ISSUE}/links`, { target_project_id: 99, target_issue_iid: 4, link_type: "relates_to" }],
        ["DELETE", `${ISSUE}/links/5`, undefined],
        ["POST", `${ISSUE}/children`, { child_iid: 8 }],
        ["POST", `${ISSUE}/children/new`, { title: "x" }],
        ["DELETE", `${ISSUE}/children/8`, undefined],
        ["PUT", `${ISSUE}/description`, { description: "x", updated_at: "2025-01-01T00:00:00Z" }],
        ["POST", `${ISSUE}/discussions/${"0".repeat(40)}/notes`, { body: "x" }],
        ["PUT", `${ISSUE}/notes/1`, { body: "x" }],
        ["DELETE", `${ISSUE}/notes/1`, undefined],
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

    it("lists the project's issue templates and reads one by its key", async () => {
      const { anon, mock } = ctx();
      const list = await anon.get(`${PROJECT}/templates/issues`, { headers: user });
      expectReply(list, 200, arr(issueTemplateRef));
      expect(list.json).toEqual([
        { key: "Bug report", name: "Bug report" },
        { key: "Default", name: "Default" },
      ]);
      const one = await anon.get(`${PROJECT}/templates/issues/Bug%20report`, { headers: user });
      expectReply(one, 200, obj({ content: str }));
      expect(asObject(one.json).content).toBe(mock.project(99).issueTemplates[0]?.content);
      expectDetail(await anon.get(`${PROJECT}/templates/issues/Nope`, { headers: user }), 404, "Not found in GitLab.");
    });

    it("creates an issue with the user's token and sends only the fields that are set", async () => {
      const { anon, mock } = ctx();
      const before = mock.project(99).issues.length;
      const since = mock.requests.length;
      const minimal = await anon.post(`${PROJECT}/issues`, { title: "  Contract issue " }, { headers: user });
      expectReply(minimal, 200, createdIssue);
      const full = await anon.post(
        `${PROJECT}/issues`,
        {
          title: "Full contract issue",
          description: "Text",
          labels: ["frontend", "type::bug"],
          assignee_ids: [3],
          milestone_id: 5001,
          due_date: "2030-05-06",
          weight: null,
        },
        { headers: user },
      );
      expectReply(full, 200, createdIssue);
      const created = mock.project(99).issues.slice(before);
      try {
        expect(created.map((i) => [i.iid, i.title, i.labels, i.milestoneId, i.dueDate])).toEqual([
          [asObject(minimal.json).iid, "Contract issue", [], null, null],
          [asObject(full.json).iid, "Full contract issue", ["frontend", "type::bug"], 5001, "2030-05-06"],
        ]);
        expect(asObject(full.json).project_id).toBe(99);
        const posts = mock.requests.slice(since).filter((r) => r.method === "POST");
        expect(posts.map((r) => [r.token, r.body])).toEqual([
          [USER_TOKEN, { title: "Contract issue" }],
          [
            USER_TOKEN,
            {
              title: "Full contract issue",
              description: "Text",
              labels: "frontend,type::bug",
              assignee_ids: [3],
              milestone_id: 5001,
              due_date: "2030-05-06",
            },
          ],
        ]);
      } finally {
        for (const issue of created) mock.deleteIssue(99, issue.iid);
      }
    });

    it("shows GitLab's refusal of a new issue as a 422 with its message", async () => {
      const { anon, mock } = ctx();
      const before = mock.project(99).issues.length;
      expectDetail(
        await anon.post(`${PROJECT}/issues`, { title: "x", milestone_id: 987654 }, { headers: user }),
        422,
        "Milestone is not a valid milestone",
      );
      expect(mock.project(99).issues).toHaveLength(before);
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

      const titled = await anon.put(`${ISSUE}/title`, { title: "  Renamed issue " }, { headers: user });
      expectReply(titled, 200, issueDetail);
      expect(asObject(titled.json).title).toBe("Renamed issue");
      expect(mock.issue(99, 3).title).toBe("Renamed issue");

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
        [USER_TOKEN, { title: "Renamed issue" }],
        [USER_TOKEN, { weight: 0 }],
        [USER_TOKEN, { weight: 8 }],
        [USER_TOKEN, { weight: null }],
      ]);
    });

    it("adds a link in both directions and removes it by its link id", async () => {
      const { anon, mock } = ctx();
      const added = await anon.post(
        `${ISSUE}/links`,
        { target_project_id: 99, target_issue_iid: 4, link_type: "blocks" },
        { headers: user },
      );
      expectReply(added, 200, issueDetail);
      const linked = (asObject(added.json).linked_items as { issue_link_id: number; iid: number; link_type: string }[]) ?? [];
      expect(linked).toMatchObject([{ iid: 4, link_type: "blocks" }]);
      expect(mock.issue(99, 4).links).toMatchObject([{ iid: 3, linkType: "is_blocked_by" }]);

      const linkId = linked[0]?.issue_link_id;
      const removed = await anon.request("DELETE", `${ISSUE}/links/${linkId}`, { headers: user });
      expectReply(removed, 200, issueDetail);
      expect(asObject(removed.json).linked_items).toEqual([]);
      expect(mock.issue(99, 4).links).toEqual([]);
    });

    it("shows GitLab's refusal of a link as a 422 with its message", async () => {
      const { anon, mock } = ctx();
      mock.freeTier = true;
      try {
        expectDetail(
          await anon.post(`${ISSUE}/links`, { target_project_id: 99, target_issue_iid: 4, link_type: "blocks" }, { headers: user }),
          422,
          "Blocked issues not available for current license",
        );
        expectReply(
          await anon.post(`${ISSUE}/links`, { target_project_id: 99, target_issue_iid: 4, link_type: "relates_to" }, { headers: user }),
          200,
          issueDetail,
        );
        expectDetail(
          await anon.post(`${ISSUE}/links`, { target_project_id: 99, target_issue_iid: 4, link_type: "relates_to" }, { headers: user }),
          422,
          "Issue(s) already assigned",
        );
      } finally {
        mock.freeTier = false;
        for (const issue of [mock.issue(99, 3), mock.issue(99, 4)]) issue.links = [];
      }
    });

    it("adds, creates and removes child items", async () => {
      const { anon, mock } = ctx();
      expectReply(await anon.post(`${ISSUE}/children`, { child_iid: 8 }, { headers: user }), 200, issueDetail);
      expect(mock.issue(99, 8).parentIid).toBe(3);
      expect(mock.issue(99, 3).childIids).toContain(8);
      expectReply(await anon.request("DELETE", `${ISSUE}/children/8`, { headers: user }), 200, issueDetail);
      expect(mock.issue(99, 8).parentIid).toBeNull();
      expect(mock.issue(99, 3).childIids).not.toContain(8);

      const since = mock.project(99).issues.length;
      expectReply(await anon.post(`${ISSUE}/children/new`, { title: "  Contract task " }, { headers: user }), 200, issueDetail);
      const created = mock.project(99).issues.slice(since);
      try {
        expect(created).toMatchObject([{ title: "Contract task", workItemType: "Task", parentIid: 3 }]);
      } finally {
        for (const issue of created) mock.deleteIssue(99, issue.iid);
      }
    });

    it("shows GitLab's message when the child is not a task", async () => {
      const { anon, mock } = ctx();
      const reply = await anon.post(`${ISSUE}/children`, { child_iid: 1 }, { headers: user });
      expectDetail(reply, 422, "#1 cannot be added: it's not allowed to add this type of parent item");
      expect(mock.issue(99, 1).parentIid).toBeNull();
    });

    it("replies to a thread, edits and deletes the user's own note, and returns the refreshed detail", async () => {
      const { anon, mock } = ctx();
      const issue = mock.issue(99, 3);
      const thread = issue.notes.find((n) => n.authorUsername === "carol");
      if (thread === undefined) throw new Error("the dataset has no note by carol on 99#3");
      const count = issue.notes.length;
      const since = mock.requests.length;
      try {
        const replied = await anon.post(`${ISSUE}/discussions/${thread.discussionId}/notes`, { body: "A reply" }, { headers: user });
        expectReply(replied, 200, issueDetail);
        const reply = issue.notes.at(-1);
        expect(reply).toMatchObject({ discussionId: thread.discussionId, body: "A reply", authorUsername: "alice" });
        const notes = asObject(replied.json).notes as { discussion_id: string; body: string; can_edit: boolean }[];
        expect(notes.filter((n) => n.discussion_id === thread.discussionId).map((n) => [n.body, n.can_edit])).toEqual([
          ["Mockups are ready.", false],
          ["A reply", true],
        ]);

        const edited = await anon.put(`${ISSUE}/notes/${reply?.id}`, { body: "An edited reply" }, { headers: user });
        expectReply(edited, 200, issueDetail);
        expect(reply?.body).toBe("An edited reply");
        expect((asObject(edited.json).notes as { body_html: string }[]).at(-1)?.body_html).toBe("<p>An edited reply</p>");

        const deleted = await anon.request("DELETE", `${ISSUE}/notes/${reply?.id}`, { headers: user });
        expectReply(deleted, 200, issueDetail);
        expect(issue.notes).toHaveLength(count);

        const writes = mock.requests.slice(since).filter((r) => r.method !== "GET" && r.path.includes("/notes"));
        expect(writes.map((r) => [r.method, r.token, r.body])).toEqual([
          ["POST", USER_TOKEN, { body: "A reply" }],
          ["PUT", USER_TOKEN, { body: "An edited reply" }],
          ["DELETE", USER_TOKEN, null],
        ]);
      } finally {
        issue.notes = issue.notes.slice(0, count);
      }
    });

    it("passes on GitLab's 403 for another user's note and 404 for an unknown note or discussion", async () => {
      const { anon, mock } = ctx();
      const issue = mock.issue(99, 3);
      const count = issue.notes.length;
      const carols = issue.notes.find((n) => n.authorUsername === "carol");
      const denied = "GitLab denied this action for your account.";
      expectDetail(await anon.put(`${ISSUE}/notes/${carols?.id}`, { body: "mine" }, { headers: user }), 403, denied);
      expectDetail(await anon.request("DELETE", `${ISSUE}/notes/${carols?.id}`, { headers: user }), 403, denied);
      expectDetail(await anon.put(`${ISSUE}/notes/987654`, { body: "x" }, { headers: user }), 404, "Not found in GitLab.");
      expectDetail(await anon.request("DELETE", `${ISSUE}/notes/987654`, { headers: user }), 404, "Not found in GitLab.");
      expectDetail(
        await anon.post(`${ISSUE}/discussions/${"0".repeat(40)}/notes`, { body: "x" }, { headers: user }),
        404,
        "Not found in GitLab.",
      );
      expect(carols?.body).toBe("Mockups are ready.");
      expect(issue.notes).toHaveLength(count);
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

    it.each(FIELD_CASES)(
      "answers 409 with the current $route value and writes nothing when it changed since the editor opened",
      async ({ route, body, expected, change, conflict, anyway }) => {
        const { anon, mock } = ctx();
        mock.updateIssue(99, 3, STARTED);
        mock.updateIssue(99, 3, change);
        const since = mock.requests.length;
        const refused = await anon.put(`${ISSUE}/${route}`, { ...body, ...expected }, { headers: user });
        expect(refused.status).toBe(409);
        expect(refused.json).toMatchObject({ detail: { message: FIELD_CHANGED, conflict } });
        expect(mock.requests.slice(since).filter((r) => r.method === "PUT")).toEqual([]);

        // "Apply mine anyway" sends the same value against what GitLab reported.
        expectReply(await anon.put(`${ISSUE}/${route}`, { ...body, ...anyway }, { headers: user }), 200, issueDetail);
        expect(mock.requests.slice(since).filter((r) => r.method === "PUT")).toHaveLength(1);
      },
    );

    it.each(FIELD_CASES)(
      "writes the $route value when the expected value still matches and when none is sent",
      async ({ route, body, expected }) => {
        const { anon, mock } = ctx();
        mock.updateIssue(99, 3, STARTED);
        const since = mock.requests.length;
        expectReply(await anon.put(`${ISSUE}/${route}`, { ...body, ...expected }, { headers: user }), 200, issueDetail);
        mock.updateIssue(99, 3, STARTED);
        expectReply(await anon.put(`${ISSUE}/${route}`, body, { headers: user }), 200, issueDetail);
        const puts = mock.requests.slice(since).filter((r) => r.method === "PUT");
        expect(puts).toHaveLength(2);
        for (const put of puts) expect(Object.keys(asObject(put.body)).filter((k) => k.startsWith("expected_"))).toEqual([]);
      },
    );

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
        ["PUT", `${ISSUE}/title`, { title: "" }],
        ["PUT", `${ISSUE}/title`, { title: "   " }],
        ["PUT", `${ISSUE}/title`, { title: "x".repeat(256) }],
        ["PUT", `${ISSUE}/title`, { title: 5 }],
        ["PUT", `${ISSUE}/title`, {}],
        ["PUT", `${ISSUE}/weight`, { weight: -1 }],
        ["PUT", `${ISSUE}/weight`, { weight: 1.5 }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [2], expected_assignee_ids: "2" }],
        ["PUT", `${ISSUE}/assignees`, { assignee_ids: [2], expected_assignee_ids: [0] }],
        ["PUT", `${ISSUE}/milestone`, { milestone_id: null, expected_milestone_id: 0 }],
        ["PUT", `${ISSUE}/due-date`, { due_date: null, expected_due_date: "2025-02-30" }],
        ["PUT", `${ISSUE}/title`, { title: "x", expected_title: "" }],
        ["PUT", `${ISSUE}/weight`, { weight: null, expected_weight: -1 }],
        ["POST", `${ISSUE}/links`, { target_project_id: 99, target_issue_iid: 4, link_type: "duplicates" }],
        ["POST", `${ISSUE}/links`, { target_project_id: 0, target_issue_iid: 4, link_type: "relates_to" }],
        ["DELETE", `${ISSUE}/links/0`, undefined],
        ["POST", `${ISSUE}/children`, { child_iid: 0 }],
        ["POST", `${ISSUE}/children/new`, { title: " " }],
        ["DELETE", `${ISSUE}/children/0`, undefined],
        ["PUT", `${ISSUE}/description`, { description: "x" }],
        ["PUT", `${ISSUE}/description`, { description: "x", updated_at: "yesterday" }],
        ["POST", `${PROJECT}/markdown`, {}],
        ["POST", `${PROJECT}/issues`, {}],
        ["POST", `${PROJECT}/issues`, { title: "  " }],
        ["POST", `${PROJECT}/issues`, { title: "x".repeat(256) }],
        ["POST", `${PROJECT}/issues`, { title: "x", description: 5 }],
        ["POST", `${PROJECT}/issues`, { title: "x", labels: "bug" }],
        ["POST", `${PROJECT}/issues`, { title: "x", assignee_ids: [0] }],
        ["POST", `${PROJECT}/issues`, { title: "x", milestone_id: 0 }],
        ["POST", `${PROJECT}/issues`, { title: "x", due_date: "2025-02-30" }],
        ["POST", `${PROJECT}/issues`, { title: "x", weight: -1 }],
        ["POST", `${ISSUE}/discussions/short/notes`, { body: "x" }],
        ["POST", `${ISSUE}/discussions/${"A".repeat(40)}/notes`, { body: "x" }],
        ["POST", `${ISSUE}/discussions/${"0".repeat(40)}/notes`, { body: "  " }],
        ["POST", `${ISSUE}/discussions/${"0".repeat(40)}/notes`, {}],
        ["PUT", `${ISSUE}/notes/0`, { body: "x" }],
        ["PUT", `${ISSUE}/notes/1`, { body: "" }],
        ["PUT", `${ISSUE}/notes/1`, {}],
        ["DELETE", `${ISSUE}/notes/0`, undefined],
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
