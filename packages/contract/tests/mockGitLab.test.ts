/** The mock is part of the gate, so its GitLab semantics are checked on their own. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SERVER_TOKEN, USER_TOKEN } from "../src/dataset.js";
import { MockGitLab } from "../src/mockGitLab.js";

type Json = Record<string, unknown>;

let mock: MockGitLab;
beforeAll(async () => {
  mock = await MockGitLab.start();
});
afterAll(async () => {
  await mock.stop();
});

const call = (path: string, init: RequestInit = {}, token: string | null = SERVER_TOKEN): Promise<Response> =>
  fetch(`${mock.url}${path}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json", ...init.headers },
  });

const gql = async (query: string, variables: Json): Promise<Json> =>
  (await (await call("/api/graphql", { method: "POST", body: JSON.stringify({ query, variables }) })).json()) as Json;

describe("mock GitLab REST", () => {
  it("rejects missing and unknown tokens with 401, accepts PRIVATE-TOKEN", async () => {
    expect((await call("/api/v4/user", {}, null)).status).toBe(401);
    expect((await call("/api/v4/user", {}, "nope")).status).toBe(401);
    const response = await fetch(`${mock.url}/api/v4/user`, { headers: { "PRIVATE-TOKEN": USER_TOKEN } });
    expect(((await response.json()) as Json).username).toBe("alice");
  });

  it("paginates issues with the headers the TS client follows", async () => {
    const first = await call("/api/v4/projects/99/issues?per_page=100&order_by=updated_at&sort=asc&state=all");
    expect(first.headers.get("x-per-page")).toBe("5");
    expect(first.headers.get("x-total")).toBe("14");
    expect(first.headers.get("x-total-pages")).toBe("3");
    expect(first.headers.get("x-page")).toBe("1");
    expect(first.headers.get("x-next-page")).toBe("2");
    expect(first.headers.get("link")).toMatch(/<[^>]*page=2[^>]*>; rel="next"/);
    const rows = (await first.json()) as Json[];
    expect(rows).toHaveLength(5);
    const times = rows.map((row) => Date.parse(String(row.updated_at)));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const last = await call("/api/v4/projects/99/issues?per_page=100&page=3");
    expect(last.headers.get("x-next-page")).toBe("");
    expect(last.headers.get("link")).not.toMatch(/rel="next"/);
  });

  it("filters by updated_after (inclusive), iids[] and state", async () => {
    const all = (await (await call("/api/v4/projects/101/issues?per_page=100&order_by=updated_at&sort=asc")).json()) as Json[];
    const boundary = String(all[3]?.updated_at);
    const after = (await (await call(`/api/v4/projects/101/issues?per_page=100&updated_after=${encodeURIComponent(boundary)}`)).json()) as Json[];
    expect(after.some((row) => row.updated_at === boundary), "inclusive boundary").toBe(true);
    expect(after.every((row) => Date.parse(String(row.updated_at)) >= Date.parse(boundary))).toBe(true);
    const byIid = (await (await call("/api/v4/projects/101/issues?iids[]=2&iids[]=5")).json()) as Json[];
    expect(byIid.map((row) => row.iid).sort()).toEqual([2, 5]);
    const closed = (await (await call("/api/v4/projects/101/issues?state=closed&per_page=100")).json()) as Json[];
    expect(closed.map((row) => row.iid).sort((a, b) => Number(a) - Number(b))).toEqual([4, 10]);
  });

  it("serves labels and milestones with ETag and answers If-None-Match with 304", async () => {
    for (const path of ["/api/v4/projects/101/labels", "/api/v4/projects/101/milestones"]) {
      const first = await call(`${path}?per_page=100&page=1`);
      const etag = first.headers.get("etag");
      expect(etag, path).toBeTruthy();
      const again = await call(`${path}?per_page=100&page=1`, { headers: { "If-None-Match": etag ?? "" } });
      expect(again.status, path).toBe(304);
    }
    const active = (await (await call("/api/v4/projects/99/milestones?state=active")).json()) as Json[];
    expect(active.map((m) => m.title)).toEqual(["v1.0"]);
  });

  it("reports project, user, forced failures and hidden private projects", async () => {
    expect(((await (await call("/api/v4/projects/99")).json()) as Json).path_with_namespace).toBe("acme/web");
    expect((await call("/api/v4/projects/104")).status).toBe(403);
    expect((await call("/api/v4/projects/105")).status).toBe(500);
    expect((await call("/api/v4/projects/103")).status, "server token cannot see private project").toBe(404);
    expect((await call("/api/v4/projects/103", {}, USER_TOKEN)).status).toBe(200);
    expect((await call("/api/v4/projects/9999")).status).toBe(404);
  });

  it("writes notes and label changes", async () => {
    const note = await call("/api/v4/projects/101/issues/6/notes", { method: "POST", body: JSON.stringify({ body: "hello" }) }, USER_TOKEN);
    expect(note.status).toBe(201);
    expect(((await note.json()) as Json).body).toBe("hello");
    expect((await call("/api/v4/projects/101/issues/6/notes", { method: "POST", body: JSON.stringify({ body: " " }) })).status).toBe(400);
    const put = await call("/api/v4/projects/101/issues/6", {
      method: "PUT",
      body: JSON.stringify({ add_labels: "a,b", remove_labels: "workflow::architecture" }),
    });
    const labels = ((await put.json()) as Json).labels as string[];
    expect(labels).toEqual(expect.arrayContaining(["a", "b"]));
    expect(labels).not.toContain("workflow::architecture");
  });

  it("applies assignee_ids (the first user, as GitLab Free), milestone_id 0 and description", async () => {
    const put = (body: Json) =>
      call("/api/v4/projects/101/issues/6", { method: "PUT", body: JSON.stringify(body) }, USER_TOKEN).then(
        (r) => r.json() as Promise<Json>,
      );

    const assigned = await put({ assignee_ids: [3, 2] });
    expect((assigned.assignees as Json[]).map((a) => a.username)).toEqual(["bob"]);
    expect((await put({ assignee_ids: [] })).assignees).toEqual([]);

    const milestoneId = mock.project(101).milestones[0]?.id;
    expect(milestoneId).toBeDefined();
    expect(((await put({ milestone_id: milestoneId })).milestone as Json).id).toBe(milestoneId);
    expect((await put({ milestone_id: 0 })).milestone).toBeNull();

    const before = (await put({})).updated_at;
    const edited = await put({ description: "New text" });
    expect(edited.description).toBe("New text");
    expect(Date.parse(edited.updated_at as string)).toBeGreaterThan(Date.parse(before as string));
  });

  it("applies state_event, due_date and title, and weight only where the issue has the paid-tier key", async () => {
    const put = (iid: number, body: Json) =>
      call(`/api/v4/projects/99/issues/${iid}`, { method: "PUT", body: JSON.stringify(body) }, USER_TOKEN).then(
        (r) => r.json() as Promise<Json>,
      );

    const closed = await put(3, { state_event: "close" });
    expect(closed.state).toBe("closed");
    expect(closed.closed_at).not.toBeNull();
    const reopened = await put(3, { state_event: "reopen" });
    expect(reopened.state).toBe("opened");
    expect(reopened.closed_at).toBeNull();

    expect((await put(3, { due_date: "2030-05-06" })).due_date).toBe("2030-05-06");
    expect((await put(3, { due_date: null })).due_date).toBeNull();
    expect((await put(3, { due_date: "2030-05-06" })).due_date).toBe("2030-05-06");
    expect((await put(3, { due_date: "" })).due_date).toBeNull();

    expect((await put(3, { title: "Renamed" })).title).toBe("Renamed");

    expect((await put(3, { weight: 5 })).weight).toBe(5);
    expect((await put(3, { weight: null })).weight).toBeNull();
    const free = await put(1, { weight: 5 });
    expect(free).not.toHaveProperty("weight");
  });

  it("serves issue templates by key and creates an issue that the issue API then returns", async () => {
    const list = await call("/api/v4/projects/99/templates/issues", {}, USER_TOKEN);
    expect((await list.json()) as Json[]).toEqual([
      { key: "Bug report", name: "Bug report" },
      { key: "Default", name: "Default" },
    ]);
    const one = await call("/api/v4/projects/99/templates/issues/Bug%20report", {}, USER_TOKEN);
    expect(((await one.json()) as Json).content).toBe("## Summary\n\n## Steps to reproduce\n");
    expect((await call("/api/v4/projects/99/templates/issues/Nope", {}, USER_TOKEN)).status).toBe(404);

    const post = (body: Json) =>
      call("/api/v4/projects/99/issues", { method: "POST", body: JSON.stringify(body) }, USER_TOKEN);
    expect((await post({ title: " " })).status).toBe(400);
    const refused = await post({ title: "x", milestone_id: 987654 });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as Json).message).toBe("Milestone is not a valid milestone");

    const created = await post({ title: "Created", description: "Body", labels: "a,b", assignee_ids: [3], due_date: "2030-05-06" });
    expect(created.status).toBe(201);
    const issue = (await created.json()) as Json;
    try {
      expect(issue).toMatchObject({ title: "Created", description: "Body", labels: ["a", "b"], due_date: "2030-05-06", project_id: 99 });
      expect((issue.assignees as Json[]).map((a) => a.username)).toEqual(["bob"]);
      const read = await call(`/api/v4/projects/99/issues/${String(issue.iid)}`, {}, USER_TOKEN);
      expect(((await read.json()) as Json).id).toBe(issue.id);
    } finally {
      mock.deleteIssue(99, Number(issue.iid));
    }
  });

  it("searches members by name and username and renders Markdown", async () => {
    const members = await call("/api/v4/projects/99/members/all?query=CAR", {}, USER_TOKEN);
    expect(((await members.json()) as Json[]).map((m) => m.username)).toEqual(["carol"]);

    const html = await call("/api/v4/markdown", { method: "POST", body: JSON.stringify({ text: "a<b", gfm: true, project: "acme/web" }) }, USER_TOKEN);
    expect(html.status).toBe(201);
    expect(((await html.json()) as Json).html).toBe('<p data-gfm="true" data-project="acme/web">a&lt;b</p>');
    expect((await call("/api/v4/markdown", { method: "POST", body: "{}" }, USER_TOKEN)).status).toBe(400);
  });

  it("downloads uploads with their stored content type", async () => {
    const png = await call("/api/v4/projects/99/uploads/0123456789abcdef0123456789abcdef/screen.png");
    expect(png.headers.get("content-type")).toBe("application/octet-stream");
    expect([...Buffer.from(await png.arrayBuffer()).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect((await call("/api/v4/projects/99/uploads/0123456789abcdef0123456789abcdef/none.png")).status).toBe(404);
  });
});

describe("mock GitLab GraphQL", () => {
  it("answers the hierarchy query of both clients", async () => {
    const query = "query GetWorkItems($fullPath: ID!, $iids: [String!]) { project(fullPath: $fullPath) { workItems(iids: $iids, first: 100) { nodes { iid } } } }";
    const data = ((await gql(query, { fullPath: "acme/web", iids: ["1", "2"] })).data as Json).project as Json;
    const nodes = (data.workItems as Json).nodes as Json[];
    expect(nodes.map((n) => n.iid)).toEqual(["1", "2"]);
    const widget = (nodes[0]?.widgets as Json[])[1] as Json;
    expect(((widget.children as Json).nodes as Json[]).map((c) => c.iid)).toEqual(["2", "3", "4"]);
    expect(((nodes[1]?.widgets as Json[])[1] as Json).parent).toEqual({ iid: "1" });
  });

  it("answers the aliased pre-flight query with second-precision timestamps", async () => {
    const query = "query Preflight($p0: ID!, $p1: ID!) {\n  p0: project(fullPath: $p0) { issues(first: 1, sort: UPDATED_DESC) { nodes { updatedAt } } }\n  p1: project(fullPath: $p1) { issues(first: 1, sort: UPDATED_DESC) { nodes { updatedAt } } }\n}";
    const data = (await gql(query, { p0: "acme/web", p1: "acme/unknown" })).data as Json;
    const nodes = ((data.p0 as Json).issues as Json).nodes as Json[];
    expect(String(nodes[0]?.updatedAt)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(data.p1).toBeNull();
  });

  it("answers the ID sweep query with cursors", async () => {
    const query = "query IssueSweep($fullPath: ID!, $after: String) { project(fullPath: $fullPath) { issues(first: 100, after: $after) { nodes { id iid updatedAt } pageInfo { hasNextPage endCursor } } } }";
    const issues = (((await gql(query, { fullPath: "acme/web", after: null })).data as Json).project as Json).issues as Json;
    expect((issues.nodes as Json[])[0]).toMatchObject({ id: "gid://gitlab/Issue/99001", iid: "1" });
    expect(issues.pageInfo).toEqual({ hasNextPage: false, endCursor: null });
  });

  it("answers the issue detail query of the drawer", async () => {
    const query = "query($ids: [ID!], $iid: String!) { projects(ids: $ids) { nodes { issue(iid: $iid) { iid } } } }";
    const found = (await gql(query, { ids: ["gid://gitlab/Project/99"], iid: "2" })).data as Json;
    const issue = ((found.projects as Json).nodes as Json[])[0]?.issue as Json;
    expect(issue).toMatchObject({ iid: "2", title: "Fix crash on login", confidential: false });
    expect(((issue.notes as Json).nodes as Json[]).some((n) => n.internal === true)).toBe(true);
    const missing = (await gql(query, { ids: ["gid://gitlab/Project/99"], iid: "999" })).data as Json;
    expect(((missing.projects as Json).nodes as Json[])[0]).toEqual({ issue: null });
  });
});

describe("mock GitLab reactions, merge requests and epics", () => {
  const TOGGLE = "mutation AwardEmojiToggle($input: AwardEmojiToggleInput!) { awardEmojiToggle(input: $input) { errors } }";
  const toggle = async (awardableId: string, name: string, token = USER_TOKEN): Promise<Json> =>
    (await (await call("/api/graphql", { method: "POST", body: JSON.stringify({ query: TOGGLE, variables: { input: { awardableId, name } } }) }, token)).json()) as Json;

  it("adds the token user's award, then takes it away, without touching updated_at", async () => {
    const issue = mock.issue(99, 10);
    const stamp = issue.updatedAt;
    expect(await toggle(`gid://gitlab/Issue/${issue.id}`, "rocket")).toEqual({ data: { awardEmojiToggle: { errors: [] } } });
    expect(issue.awards).toEqual([{ name: "rocket", username: "alice" }]);
    await toggle(`gid://gitlab/Issue/${issue.id}`, "rocket", "other-user-token");
    expect(issue.awards.map((a) => a.username)).toEqual(["alice", "bob"]);
    await toggle(`gid://gitlab/Issue/${issue.id}`, "rocket");
    await toggle(`gid://gitlab/Issue/${issue.id}`, "rocket", "other-user-token");
    expect(issue.awards).toEqual([]);
    expect(issue.updatedAt).toBe(stamp);
  });

  it("refuses an unknown emoji in the payload and an unknown or invisible awardable at the top level", async () => {
    expect(await toggle("gid://gitlab/Issue/99010", "nope")).toEqual({
      data: { awardEmojiToggle: { errors: ["nope is not a valid emoji name"] } },
    });
    for (const gid of ["gid://gitlab/Issue/1", "gid://gitlab/Note/987654", "garbage"]) {
      expect((await toggle(gid, "rocket")).errors, gid).toHaveLength(1);
    }
    // Bob cannot read the private project, so its issue does not exist for him.
    expect((await toggle("gid://gitlab/Issue/103001", "rocket", "other-user-token")).errors).toHaveLength(1);
  });

  it("serves the issue's awards through the award emoji widget, and refuses `awardEmoji` on the Issue type", async () => {
    const ask = async (query: string): Promise<Json> =>
      (await (await call("/api/graphql", { method: "POST", body: JSON.stringify({ query, variables: { ids: ["gid://gitlab/Project/99"], iid: "3" } }) }, USER_TOKEN)).json()) as Json;
    const widgets = await ask(
      "query($ids: [ID!], $iid: String!) { currentUser { username } projects(ids: $ids) { nodes { workItems(iid: $iid) { nodes { widgets { ... on WorkItemWidgetDevelopment { relatedBranches { nodes { name } } } ... on WorkItemWidgetAwardEmoji { awardEmoji { nodes { name } } } } } } } } }",
    );
    const data = widgets.data as Json;
    expect(data.currentUser).toEqual({ username: "alice" });
    const found = ((((data.projects as Json).nodes as Json[])[0]?.workItems as Json).nodes as Json[])[0]?.widgets as Json[];
    const awards = found.find((w) => "awardEmoji" in w)?.awardEmoji as Json;
    expect((awards.nodes as Json[]).map((n) => [n.name, (n.user as Json).username])).toEqual([
      ["thumbsup", "bob"],
      ["heart", "carol"],
      ["thumbsup", "carol"],
    ]);

    const wrong = await ask("query($ids: [ID!], $iid: String!) { projects(ids: $ids) { nodes { issue(iid: $iid) { iid awardEmoji { nodes { name } } notes(last: 100) { nodes { id } } } } } }");
    expect(wrong.errors).toEqual([{ message: "Field 'awardEmoji' doesn't exist on type 'Issue'" }]);
  });

  it("serves a note's awards and the current user in the detail query", async () => {
    const query = "query($ids: [ID!], $iid: String!) { currentUser { username } projects(ids: $ids) { nodes { issue(iid: $iid) { iid notes(last: 100) { nodes { id awardEmoji { nodes { name } } } } } } } }";
    const answer = (await (await call("/api/graphql", { method: "POST", body: JSON.stringify({ query, variables: { ids: ["gid://gitlab/Project/99"], iid: "3" } }) }, USER_TOKEN)).json()) as { data: Json };
    expect(answer.data.currentUser).toEqual({ username: "alice" });
    const issue = ((answer.data.projects as Json).nodes as Json[])[0]?.issue as Json;
    const first = ((issue.notes as Json).nodes as Json[])[0] as Json;
    expect(((first.awardEmoji as Json).nodes as Json[]).map((n) => n.name)).toEqual(["tada", "thumbsup"]);
  });

  it("lists open merge requests by title or iid, newest first", async () => {
    const list = async (query: string): Promise<number[]> =>
      ((await (await call(`/api/v4/projects/99/merge_requests?${query}`)).json()) as Json[]).map((mr) => Number(mr.iid));
    expect(await list("state=opened")).toEqual([17, 16, 15]);
    expect(await list("state=opened&search=DARK")).toEqual([16]);
    expect(await list("state=opened&iids[]=15")).toEqual([15]);
    expect(await list("state=opened&iids[]=12")).toEqual([]);
    expect(await list("")).toEqual([17, 16, 15, 12]);
  });

  it("lists the open epics of a group, refuses them as GitLab Free does and has no such group for others", async () => {
    const epics = async (): Promise<Response> => call("/api/v4/groups/7/epics?state=opened&per_page=8&search=plat");
    expect(((await (await epics()).json()) as Json[]).map((e) => e.iid)).toEqual([2]);
    mock.epicsLicensed = false;
    try {
      expect((await epics()).status).toBe(403);
    } finally {
      mock.epicsLicensed = true;
    }
    expect((await call("/api/v4/groups/8/epics")).status).toBe(404);
    expect(((await (await call("/api/v4/projects/99")).json()) as Json).namespace).toEqual({ id: 7, kind: "group" });
    expect(((await (await call("/api/v4/projects/103", {}, USER_TOKEN)).json()) as Json).namespace).toEqual({ id: 8, kind: "user" });
  });
});

describe("mock GitLab mutation helpers", () => {
  it("updateIssue stamps a newer updated_at and tracks state", async () => {
    const before = Date.parse(mock.issue(101, 12).updatedAt);
    mock.updateIssue(101, 12, { title: "Renamed", state: "closed" });
    const issue = mock.issue(101, 12);
    expect(Date.parse(issue.updatedAt)).toBeGreaterThan(before);
    expect(issue).toMatchObject({ title: "Renamed", state: "closed" });
    expect(issue.closedAt).toBe(issue.updatedAt);
  });

  it("deleteIssue removes the issue everywhere and unlinks hierarchy", async () => {
    mock.deleteIssue(101, 2);
    expect((await call("/api/v4/projects/101/issues/2")).status).toBe(404);
    expect(mock.issue(101, 1).childIids).toEqual([3]);
    expect(() => mock.deleteIssue(101, 2)).toThrow();
  });
});
