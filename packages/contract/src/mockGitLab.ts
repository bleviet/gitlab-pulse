/**
 * A real HTTP server that implements the GitLab REST v4 and GraphQL endpoints
 * the TypeScript `GitLabClient` (sync and the live drawer operations) uses,
 * backed by the in-memory dataset.
 */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { buildDataset } from "./dataset.js";
import type {
  MockDataset,
  MockAward,
  MockEvent,
  MockIssue,
  MockLabel,
  MockMergeRequest,
  MockMilestone,
  MockNote,
  MockProject,
  MockTodo,
  MockUser,
} from "./dataset.js";

type JsonObject = Record<string, unknown>;

export interface LoggedRequest {
  method: string;
  path: string;
  params: URLSearchParams;
  /** Token from `Authorization: Bearer` or `PRIVATE-TOKEN`, if any. */
  token: string | null;
  /** `bearer`, `private-token`, or null when unauthenticated. */
  authScheme: "bearer" | "private-token" | null;
  body: unknown;
}

interface Reply {
  status: number;
  body?: unknown;
  raw?: Buffer;
  headers?: Record<string, string>;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({
  status,
  body,
  headers,
});

const NOT_FOUND = (what = "404 Not Found"): Reply => json(404, { message: what });
const UNAUTHORIZED: Reply = json(401, { message: "401 Unauthorized" });

/** The emoji GitLab's names stand for; a name outside this list is refused as unknown. */
const EMOJI: Readonly<Record<string, string>> = {
  thumbsup: "\u{1F44D}",
  thumbsdown: "\u{1F44E}",
  smile: "\u{1F604}",
  tada: "\u{1F389}",
  confused: "\u{1F615}",
  heart: "\u2764\uFE0F",
  rocket: "\u{1F680}",
  eyes: "\u{1F440}",
};

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Second-precision timestamp, as GraphQL `Time` serializes it. */
const gqlTime = (iso: string): string => iso.replace(/\.\d{3}Z$/, "Z");

function etagOf(body: unknown): string {
  return `W/"${createHash("sha1").update(JSON.stringify(body)).digest("hex")}"`;
}

export interface IssuePatch {
  title?: string;
  description?: string | null;
  labels?: string[];
  state?: "opened" | "closed";
  assigneeUsername?: string | null;
  milestoneId?: number | null;
  dueDate?: string | null;
  weight?: number | null;
}

export class MockGitLab {
  readonly requests: LoggedRequest[] = [];
  readonly dataset: MockDataset;
  private readonly server: Server;
  private clockMs: number;
  private noteSeq = 5000;
  private linkSeq = 900_000_000;
  /** When true, `blocks` and `is_blocked_by` links are refused as on GitLab Free. */
  freeTier = false;
  /** When false, the group epics API answers 403 as on GitLab Free. */
  epicsLicensed = true;
  /** When true, the work item widgets query fails as on a GitLab without work items. */
  failWorkItemWidgets = false;

  private constructor(dataset: MockDataset, server: Server) {
    this.dataset = dataset;
    this.server = server;
    // Mutations are stamped after everything in the dataset, one minute apart.
    this.clockMs = dataset.anchor - 2 * 3_600_000;
  }

  /** Starts the server on a random localhost port. */
  static async start(anchor?: number): Promise<MockGitLab> {
    const dataset = buildDataset(anchor);
    const server = createServer();
    const mock = new MockGitLab(dataset, server);
    server.on("request", (req, res) => {
      void mock.handle(req, res).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        mock.send(res, json(500, { message: `mock failure: ${message}` }));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    return mock;
  }

  get url(): string {
    const address = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  // ---- Test helpers -----------------------------------------------------------

  project(id: number): MockProject {
    const project = this.dataset.projects.find((p) => p.id === id);
    if (!project) throw new Error(`mock project ${id} does not exist`);
    return project;
  }

  issue(projectId: number, iid: number): MockIssue {
    const issue = this.project(projectId).issues.find((i) => i.iid === iid);
    if (!issue) throw new Error(`mock issue ${projectId}#${iid} does not exist`);
    return issue;
  }

  /** Advances the mock clock and returns the new instant as an ISO string. */
  tick(): string {
    this.clockMs += 60_000;
    return new Date(this.clockMs).toISOString();
  }

  /** Applies a patch and stamps `updated_at` with the next clock tick. */
  updateIssue(projectId: number, iid: number, patch: IssuePatch): MockIssue {
    const issue = this.issue(projectId, iid);
    const now = this.tick();
    if (patch.title !== undefined) issue.title = patch.title;
    if (patch.description !== undefined) issue.description = patch.description;
    if (patch.labels !== undefined) issue.labels = [...patch.labels];
    if (patch.assigneeUsername !== undefined) issue.assigneeUsername = patch.assigneeUsername;
    if (patch.milestoneId !== undefined) issue.milestoneId = patch.milestoneId;
    if (patch.dueDate !== undefined) issue.dueDate = patch.dueDate;
    if (patch.weight !== undefined) issue.weight = patch.weight;
    if (patch.state !== undefined && patch.state !== issue.state) {
      issue.state = patch.state;
      issue.closedAt = patch.state === "closed" ? now : null;
    }
    issue.updatedAt = now;
    return issue;
  }

  /** Removes an issue as if it was deleted in GitLab. */
  deleteIssue(projectId: number, iid: number): void {
    const project = this.project(projectId);
    const index = project.issues.findIndex((i) => i.iid === iid);
    if (index < 0) throw new Error(`mock issue ${projectId}#${iid} does not exist`);
    project.issues.splice(index, 1);
    for (const other of project.issues) {
      other.childIids = other.childIids.filter((child) => child !== iid);
      if (other.parentIid === iid) other.parentIid = null;
    }
  }

  requestsTo(pattern: RegExp): LoggedRequest[] {
    return this.requests.filter((r) => pattern.test(r.path));
  }

  clearRequests(): void {
    this.requests.length = 0;
  }

  // ---- HTTP plumbing -----------------------------------------------------------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.url);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        this.send(res, json(400, { message: "400 Bad request - invalid JSON" }));
        return;
      }
    }
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
    const privateToken = req.headers["private-token"];
    const token = bearer ?? (typeof privateToken === "string" ? privateToken : null);
    const logged: LoggedRequest = {
      method: req.method ?? "GET",
      path: url.pathname,
      params: url.searchParams,
      token,
      authScheme: bearer !== null ? "bearer" : token !== null ? "private-token" : null,
      body,
    };
    this.requests.push(logged);
    this.send(res, this.route(logged, req, url));
  }

  private send(res: ServerResponse, reply: Reply): void {
    if (res.headersSent) return;
    const headers: Record<string, string> = { ...reply.headers };
    let payload: Buffer | string = "";
    if (reply.raw !== undefined) {
      payload = reply.raw;
    } else if (reply.body !== undefined) {
      payload = JSON.stringify(reply.body);
      headers["Content-Type"] ??= "application/json";
    }
    res.writeHead(reply.status, headers);
    res.end(payload);
  }

  private userFor(token: string | null): MockUser | null {
    const username = token ? this.dataset.tokens.get(token) : undefined;
    return this.dataset.users.find((u) => u.username === username) ?? null;
  }

  private route(request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    const user = this.userFor(request.token);
    if (!user) return UNAUTHORIZED;
    if (request.path === "/api/graphql" && request.method === "POST") return this.graphql(request, user);
    if (request.path === "/api/v4/user" && request.method === "GET") {
      return json(200, this.restUser(user));
    }
    if (request.path === "/api/v4/personal_access_tokens/self" && request.method === "GET") {
      const scopes = request.token ? this.dataset.tokenScopes.get(request.token) : undefined;
      return scopes ? json(200, { scopes }) : NOT_FOUND();
    }
    if (request.method === "GET" && request.path === "/api/v4/issues") return this.listMyIssues(request, req, url, user);
    if (request.method === "GET" && request.path === "/api/v4/merge_requests") return this.listMyMergeRequests(request, req, url, user);
    if (request.method === "GET" && request.path === "/api/v4/todos") return this.listTodos(request, req, url, user);
    const todoDone = /^\/api\/v4\/todos\/(\d+)\/mark_as_done$/.exec(request.path);
    if (todoDone?.[1] && request.method === "POST") return this.markTodoDone(Number(todoDone[1]), request, user);
    if (request.path === "/api/v4/markdown" && request.method === "POST") return this.markdown(request);
    const epics = /^\/api\/v4\/groups\/(\d+)\/epics$/.exec(request.path);
    if (epics?.[1] && request.method === "GET") return this.listEpics(Number(epics[1]), request);
    const match = /^\/api\/v4\/projects\/(\d+)(?:\/(.*))?$/.exec(request.path);
    if (!match?.[1]) return NOT_FOUND();
    const project = this.dataset.projects.find((p) => p.id === Number(match[1]));
    if (!project) return NOT_FOUND("404 Project Not Found");
    if (project.failStatus !== null) {
      return json(project.failStatus, { message: `${project.failStatus} forced failure` });
    }
    if (project.onlyUsers && !project.onlyUsers.includes(user.username)) {
      return NOT_FOUND("404 Project Not Found");
    }
    return this.projectRoute(project, match[2] ?? "", request, user, req, url);
  }

  private projectRoute(
    project: MockProject,
    rest: string,
    request: LoggedRequest,
    user: MockUser,
    req: IncomingMessage,
    url: URL,
  ): Reply {
    const method = request.method;
    if (rest === "" && method === "GET") return json(200, this.restProject(project));
    if (rest === "issues" && method === "GET") return this.listIssues(project, request, req, url);
    if (rest === "milestones" && method === "GET") return this.listMilestones(project, request, req, url);
    if (rest === "labels" && method === "GET") return this.listLabels(project, request, req, url);
    if (rest === "issues" && method === "POST") return this.postIssue(project, request, user);
    if (rest === "templates/issues" && method === "GET") {
      return this.paginate(project, project.issueTemplates.map(({ key, name }) => ({ key, name })), req, url);
    }
    const template = /^templates\/issues\/(.+)$/.exec(rest);
    if (template?.[1] && method === "GET") {
      const found = project.issueTemplates.find((t) => t.key === decodeURIComponent(template[1] ?? ""));
      return found ? json(200, { name: found.name, content: found.content }) : NOT_FOUND("404 Template Not Found");
    }
    if (rest === "merge_requests" && method === "GET") return this.listMergeRequests(project, request, req, url);
    if (rest === "members/all" && method === "GET") return this.listMembers(project, request, req, url);

    const linkDelete = /^issues\/(\d+)\/links\/(\d+)$/.exec(rest);
    if (linkDelete?.[1] && linkDelete[2] && method === "DELETE") {
      const issue = project.issues.find((i) => i.iid === Number(linkDelete[1]));
      if (!issue) return NOT_FOUND("404 Not found");
      return this.deleteLink(project, issue, Number(linkDelete[2]));
    }

    const eventsMatch = /^issues\/(\d+)\/resource_(label|milestone|state)_events$/.exec(rest);
    if (eventsMatch?.[1] && method === "GET") {
      const issue = project.issues.find((i) => i.iid === Number(eventsMatch[1]));
      if (!issue) return NOT_FOUND("404 Not found");
      return json(200, issue.events.filter((e) => e.kind === eventsMatch[2]).map((e) => this.restEvent(project, e)));
    }

    const replyMatch = /^issues\/(\d+)\/discussions\/([^/]+)\/notes$/.exec(rest);
    if (replyMatch?.[1] && replyMatch[2] && method === "POST") {
      const issue = project.issues.find((i) => i.iid === Number(replyMatch[1]));
      if (!issue) return NOT_FOUND("404 Not found");
      return this.postReply(issue, replyMatch[2], request, user);
    }

    const noteMatch = /^issues\/(\d+)\/notes\/(\d+)$/.exec(rest);
    if (noteMatch?.[1] && noteMatch[2] && (method === "GET" || method === "PUT" || method === "DELETE")) {
      const issue = project.issues.find((i) => i.iid === Number(noteMatch[1]));
      if (!issue) return NOT_FOUND("404 Not found");
      if (method === "GET") {
        const found = issue.notes.find((n) => n.id === Number(noteMatch[2]));
        return found ? json(200, this.restNote(found)) : NOT_FOUND("404 Note Not Found");
      }
      return method === "PUT"
        ? this.putNote(issue, Number(noteMatch[2]), request, user)
        : this.deleteNote(issue, Number(noteMatch[2]), user);
    }

    const issueMatch = /^issues\/(\d+)(?:\/(notes|links))?$/.exec(rest);
    if (issueMatch?.[1]) {
      const issue = project.issues.find((i) => i.iid === Number(issueMatch[1]));
      if (!issue) return NOT_FOUND("404 Not found");
      if (!issueMatch[2]) {
        if (method === "GET") return json(200, this.restIssue(project, issue));
        if (method === "PUT") return this.putIssue(project, issue, request);
      } else if (issueMatch[2] === "links") {
        if (method === "GET") return json(200, this.restLinks(issue));
        if (method === "POST") return this.postLink(project, issue, request);
      } else {
        if (method === "GET") {
          return json(200, issue.notes.map((note) => this.restNote(note)));
        }
        if (method === "POST") return this.postNote(issue, request, user);
      }
    }

    const upload = /^uploads\/([^/]+)\/(.+)$/.exec(rest);
    if (upload?.[1] && upload[2] && method === "GET") {
      const filename = decodeURIComponent(upload[2]);
      const found = project.uploads.find((u) => u.secret === upload[1] && u.filename === filename);
      if (!found) return NOT_FOUND("404 File Not Found");
      return { status: 200, raw: found.content, headers: { "Content-Type": found.contentType } };
    }
    return NOT_FOUND();
  }

  // ---- REST: serialization ------------------------------------------------------

  private restUser(user: MockUser): JsonObject {
    return {
      id: user.id,
      username: user.username,
      name: user.name,
      state: "active",
      avatar_url: user.avatarPath,
      web_url: `${this.url}/${user.username}`,
    };
  }

  private restProject(project: MockProject): JsonObject {
    return {
      id: project.id,
      name: project.name,
      path: project.path.split("/").pop(),
      path_with_namespace: project.path,
      namespace: { id: project.namespace.id, kind: project.namespace.kind },
      web_url: `${this.url}/${project.path}`,
    };
  }

  private labelFor(project: MockProject, name: string): MockLabel | undefined {
    return project.labels.find((label) => label.name === name);
  }

  private milestoneFor(project: MockProject, id: number | null): MockMilestone | null {
    return id === null ? null : (project.milestones.find((m) => m.id === id) ?? null);
  }

  private restMilestone(project: MockProject, milestone: MockMilestone): JsonObject {
    return {
      id: milestone.id,
      iid: milestone.iid,
      project_id: project.id,
      title: milestone.title,
      description: milestone.description,
      state: milestone.state,
      due_date: milestone.dueDate,
      start_date: milestone.startDate,
      created_at: milestone.createdAt,
      updated_at: milestone.updatedAt,
      web_url: `${this.url}/${project.path}/-/milestones/${milestone.iid}`,
    };
  }

  private restIssue(project: MockProject, issue: MockIssue): JsonObject {
    const assignee = this.dataset.users.find((u) => u.username === issue.assigneeUsername);
    const author = this.dataset.users.find((u) => u.username === issue.authorUsername);
    const milestone = this.milestoneFor(project, issue.milestoneId);
    return {
      id: issue.id,
      iid: issue.iid,
      project_id: project.id,
      title: issue.title,
      description: issue.description,
      state: issue.state,
      created_at: issue.createdAt,
      updated_at: issue.updatedAt,
      closed_at: issue.closedAt,
      labels: issue.labels,
      milestone: milestone ? this.restMilestone(project, milestone) : null,
      due_date: issue.dueDate,
      ...(issue.weight === undefined ? {} : { weight: issue.weight }),
      assignees: assignee ? [this.restUser(assignee)] : [],
      assignee: assignee ? this.restUser(assignee) : null,
      author: author ? this.restUser(author) : null,
      confidential: issue.confidential,
      web_url: `${this.url}/${project.path}/-/issues/${issue.iid}`,
    };
  }

  private restLinks(issue: MockIssue): JsonObject[] {
    const links: JsonObject[] = [];
    issue.links.forEach((link) => {
      const target = this.dataset.projects.find((p) => p.id === link.projectId);
      const linked = target?.issues.find((i) => i.iid === link.iid);
      if (!target || !linked) return;
      links.push({
        ...this.restIssue(target, linked),
        references: { short: `#${linked.iid}`, relative: `#${linked.iid}`, full: `${target.path}#${linked.iid}` },
        issue_link_id: link.id,
        link_type: link.linkType,
      });
    });
    return links;
  }

  private restEvent(project: MockProject, event: MockEvent): JsonObject {
    const user = this.dataset.users.find((u) => u.username === event.username);
    const base = { id: event.id, created_at: event.createdAt, user: user ? this.restUser(user) : null };
    if (event.kind === "label") {
      const label = this.labelFor(project, event.labelName);
      return {
        ...base,
        action: event.action,
        label: label ? { id: label.id, name: label.name, color: label.color, text_color: label.textColor } : null,
      };
    }
    if (event.kind === "milestone") {
      const milestone = this.milestoneFor(project, event.milestoneId);
      return {
        ...base,
        action: event.action,
        milestone: milestone ? { id: milestone.id, iid: milestone.iid, title: milestone.title } : null,
      };
    }
    const iid = event.mergeRequestIid;
    return {
      ...base,
      state: event.state,
      source_merge_request: iid === undefined ? null : { iid, reference: `!${iid}` },
    };
  }

  private restNote(note: MockNote): JsonObject {
    const author = this.dataset.users.find((u) => u.username === note.authorUsername);
    return {
      id: note.id,
      body: note.body,
      author: author ? this.restUser(author) : null,
      created_at: note.createdAt,
      system: note.system,
      internal: note.internal,
    };
  }

  // ---- REST: lists -------------------------------------------------------------

  /** Paginates `items` with the headers GitLab sends. */
  private paginate(
    project: Pick<MockProject, "maxPerPage">,
    items: readonly unknown[],
    req: IncomingMessage,
    url: URL,
    etag = false,
  ): Reply {
    const requested = Number(url.searchParams.get("per_page") ?? "20");
    const perPage = Math.max(1, Math.min(Number.isFinite(requested) ? requested : 20, project.maxPerPage));
    const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
    const totalPages = Math.max(1, Math.ceil(items.length / perPage));
    const slice = items.slice((page - 1) * perPage, page * perPage);
    const link = (target: number, rel: string): string => {
      const next = new URL(url.toString());
      next.searchParams.set("page", String(target));
      next.searchParams.set("per_page", String(perPage));
      return `<${next.toString()}>; rel="${rel}"`;
    };
    const links = [link(1, "first"), link(totalPages, "last")];
    if (page < totalPages) links.unshift(link(page + 1, "next"));
    if (page > 1) links.push(link(page - 1, "prev"));
    const headers: Record<string, string> = {
      "X-Page": String(page),
      "X-Per-Page": String(perPage),
      "X-Total": String(items.length),
      "X-Total-Pages": String(totalPages),
      "X-Next-Page": page < totalPages ? String(page + 1) : "",
      "X-Prev-Page": page > 1 ? String(page - 1) : "",
      Link: links.join(", "),
    };
    if (etag) {
      const tag = etagOf(slice);
      headers.ETag = tag;
      if (page === 1 && req.headers["if-none-match"] === tag) return { status: 304, headers };
    }
    return json(200, slice, headers);
  }

  private listIssues(project: MockProject, request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    const params = request.params;
    let issues = [...project.issues];
    const state = params.get("state");
    if (state === "opened" || state === "closed") issues = issues.filter((i) => i.state === state);
    const updatedAfter = params.get("updated_after");
    if (updatedAfter) {
      const threshold = Date.parse(updatedAfter);
      if (Number.isNaN(threshold)) return json(400, { error: "updated_after is invalid" });
      issues = issues.filter((i) => Date.parse(i.updatedAt) >= threshold);
    }
    const iids = params.getAll("iids[]");
    if (iids.length > 0) issues = issues.filter((i) => iids.includes(String(i.iid)));
    const orderBy = params.get("order_by") === "created_at" ? "createdAt" : "updatedAt";
    const direction = params.get("sort") === "asc" ? 1 : -1;
    issues.sort((a, b) => {
      const diff = Date.parse(a[orderBy]) - Date.parse(b[orderBy]);
      return (diff !== 0 ? diff : a.id - b.id) * direction;
    });
    return this.paginate(
      project,
      issues.map((issue) => this.restIssue(project, issue)),
      req,
      url,
    );
  }

  private listMilestones(project: MockProject, request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    if (request.params.has("include_ancestors") && request.params.has("include_parent_milestones")) {
      // Real GitLab rejects the old and the new parameter together.
      return json(400, { error: "include_ancestors, include_parent_milestones are mutually exclusive" });
    }
    const state = request.params.get("state");
    const milestones = project.milestones
      .filter((m) => state === null || m.state === state)
      .map((m) => this.restMilestone(project, m));
    return this.paginate(project, milestones, req, url, true);
  }

  private listLabels(project: MockProject, _request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    const labels = project.labels.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color,
      text_color: label.textColor,
      description: label.description,
    }));
    return this.paginate(project, labels, req, url, true);
  }

  /** Open merge requests by default; `search` matches the title, `iids[]` the iid, both like GitLab's filters. */
  private listMergeRequests(project: MockProject, request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    const { params } = request;
    const state = params.get("state");
    const search = (params.get("search") ?? "").toLowerCase();
    const iids = params.getAll("iids[]");
    const found = project.mergeRequests
      .filter((mr) => state === null || mr.state === state)
      .filter((mr) => iids.length === 0 || iids.includes(String(mr.iid)))
      .filter((mr) => mr.title.toLowerCase().includes(search))
      .sort((a, b) => b.iid - a.iid)
      .map((mr) => ({
        id: project.id * 100 + mr.iid,
        iid: mr.iid,
        project_id: project.id,
        title: mr.title,
        state: mr.state,
        draft: mr.draft,
        web_url: `${this.url}/${project.path}/-/merge_requests/${mr.iid}`,
        source_branch: mr.sourceBranch,
        target_branch: mr.targetBranch,
      }));
    return this.paginate(project, found, req, url);
  }

  /** Projects `user` can read, as the global lists see them. */
  private readableProjects(user: MockUser): MockProject[] {
    return this.dataset.projects.filter(
      (p) => p.failStatus === null && (p.onlyUsers === null || p.onlyUsers.includes(user.username)),
    );
  }

  /** `GET /issues?scope=assigned_to_me`: the open issues assigned to the token's user, newest update first. */
  private listMyIssues(request: LoggedRequest, req: IncomingMessage, url: URL, user: MockUser): Reply {
    if (request.params.get("scope") !== "assigned_to_me") return json(400, { error: "scope is not supported by the mock" });
    const state = request.params.get("state");
    const rows = this.readableProjects(user)
      .flatMap((project) => project.issues.map((issue) => ({ project, issue })))
      .filter(({ issue }) => issue.assigneeUsername === user.username && (state === null || issue.state === state))
      .sort((a, b) => b.issue.updatedAt.localeCompare(a.issue.updatedAt))
      .map(({ project, issue }) => ({
        ...this.restIssue(project, issue),
        references: { short: `#${issue.iid}`, relative: `#${issue.iid}`, full: `${project.path}#${issue.iid}` },
      }));
    return this.paginate({ maxPerPage: 100 }, rows, req, url);
  }

  /** `GET /merge_requests`: `scope=assigned_to_me`, or `scope=all` with `reviewer_id`. */
  private listMyMergeRequests(request: LoggedRequest, req: IncomingMessage, url: URL, user: MockUser): Reply {
    const { params } = request;
    const state = params.get("state");
    const reviewerId = params.get("reviewer_id");
    const reviewer = reviewerId === null ? null : this.dataset.users.find((u) => u.id === Number(reviewerId));
    if (reviewerId === null && params.get("scope") !== "assigned_to_me") return json(400, { error: "scope is not supported by the mock" });
    const rows = this.readableProjects(user)
      .flatMap((project) => project.mergeRequests.map((mr) => ({ project, mr })))
      .filter(({ mr }) => state === null || mr.state === state)
      .filter(({ mr }) =>
        reviewer === null
          ? mr.assigneeUsername === user.username
          : reviewer !== undefined && (mr.reviewerUsernames ?? []).includes(reviewer.username),
      )
      .sort((a, b) => b.mr.iid - a.mr.iid)
      .map(({ project, mr }) => ({
        id: project.id * 100 + mr.iid,
        iid: mr.iid,
        project_id: project.id,
        title: mr.title,
        state: mr.state,
        draft: mr.draft,
        web_url: `${this.url}/${project.path}/-/merge_requests/${mr.iid}`,
        references: { short: `!${mr.iid}`, relative: `!${mr.iid}`, full: `${project.path}!${mr.iid}` },
        updated_at: new Date(this.dataset.anchor - mr.iid * 3_600_000).toISOString(),
      }));
    return this.paginate({ maxPerPage: 100 }, rows, req, url);
  }

  private todoJson(todo: MockTodo): JsonObject | null {
    const project = this.dataset.projects.find((p) => p.id === todo.projectId);
    const author = this.dataset.users.find((u) => u.username === todo.authorUsername);
    if (!project || !author) return null;
    const issue = project.issues.find((i) => i.iid === todo.targetIid);
    const mr = project.mergeRequests.find((m) => m.iid === todo.targetIid);
    const target =
      todo.targetType === "Issue"
        ? issue && { id: issue.id, iid: issue.iid, title: issue.title }
        : mr && { id: project.id * 100 + mr.iid, iid: mr.iid, title: mr.title };
    if (!target) return null;
    const kind = todo.targetType === "Issue" ? "issues" : "merge_requests";
    return {
      id: todo.id,
      project: { id: project.id, name: project.name, path_with_namespace: project.path },
      author: this.restUser(author),
      action_name: todo.actionName,
      target_type: todo.targetType,
      target,
      target_url: `${this.url}/${project.path}/-/${kind}/${todo.targetIid}`,
      body: target.title,
      state: todo.state,
      created_at: todo.createdAt,
    };
  }

  /** `GET /todos?state=pending`: the token's user's to-dos, newest first. */
  private listTodos(request: LoggedRequest, req: IncomingMessage, url: URL, user: MockUser): Reply {
    const state = request.params.get("state") ?? "pending";
    const rows = this.dataset.todos
      .filter((t) => t.username === user.username && t.state === state)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .flatMap((t) => this.todoJson(t) ?? []);
    return this.paginate({ maxPerPage: 100 }, rows, req, url);
  }

  /** Marking done needs the `api` scope: a `read_api` token is refused with 403 as on GitLab. */
  private markTodoDone(id: number, request: LoggedRequest, user: MockUser): Reply {
    const scopes = request.token ? this.dataset.tokenScopes.get(request.token) : undefined;
    if (scopes && !scopes.includes("api")) return json(403, { message: "403 Forbidden" });
    const todo = this.dataset.todos.find((t) => t.id === id && t.username === user.username);
    if (!todo) return NOT_FOUND("404 Not Found");
    todo.state = "done";
    return json(200, this.todoJson(todo) ?? { id, state: "done" });
  }

  /** The group's epics as GitLab Premium lists them; Free (`epicsLicensed` false) refuses with 403. */
  private listEpics(groupId: number, request: LoggedRequest): Reply {
    if (!this.dataset.projects.some((p) => p.namespace.kind === "group" && p.namespace.id === groupId)) {
      return NOT_FOUND("404 Group Not Found");
    }
    if (!this.epicsLicensed) return json(403, { message: "403 Forbidden" });
    const state = request.params.get("state");
    const search = (request.params.get("search") ?? "").toLowerCase();
    const requested = Number(request.params.get("per_page") ?? "20");
    const epics = this.dataset.epics
      .filter((e) => e.groupId === groupId && (state === null || e.state === state))
      .filter((e) => e.title.toLowerCase().includes(search))
      .slice(0, Number.isFinite(requested) ? requested : 20)
      .map((e) => ({ id: groupId * 100 + e.iid, iid: e.iid, group_id: groupId, title: e.title, state: e.state }));
    return json(200, epics);
  }

  /** Every mock user is an active member; `query` matches name and username like GitLab. */
  private listMembers(project: MockProject, request: LoggedRequest, req: IncomingMessage, url: URL): Reply {
    const query = (request.params.get("query") ?? "").toLowerCase();
    const members = this.dataset.users
      .filter((u) => `${u.name} ${u.username}`.toLowerCase().includes(query))
      .map((u) => ({ ...this.restUser(u), access_level: 30 }));
    return this.paginate(project, members, req, url);
  }

  // ---- REST: writes --------------------------------------------------------------

  /** Stands in for GitLab's renderer: the text escaped in a paragraph, tagged with the project context. */
  private markdown(request: LoggedRequest): Reply {
    const body = isObject(request.body) ? request.body : {};
    if (typeof body.text !== "string") return json(400, { error: "text is missing" });
    const escaped = body.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return json(201, { html: `<p data-gfm="${String(body.gfm)}" data-project="${String(body.project)}">${escaped}</p>` });
  }

  private postNote(issue: MockIssue, request: LoggedRequest, user: MockUser): Reply {
    const body = isObject(request.body) ? request.body.body : undefined;
    if (typeof body !== "string" || !body.trim()) {
      return json(400, { error: "body is missing" });
    }
    const id = this.noteSeq++;
    const note: MockNote = {
      id,
      discussionId: createHash("sha1").update(`posted-discussion-${id}`).digest("hex"),
      body,
      bodyHtml: `<p>${body}</p>`,
      system: false,
      internal: false,
      createdAt: this.tick().replace(/\.\d{3}Z$/, "Z"),
      authorUsername: user.username,
      awards: [],
    };
    issue.notes.push(note);
    issue.updatedAt = this.tick();
    return json(201, this.restNote(note));
  }

  /** A reply joins the thread of an existing note; an unknown discussion id is a 404. */
  private postReply(issue: MockIssue, discussionId: string, request: LoggedRequest, user: MockUser): Reply {
    const thread = issue.notes.find((n) => n.discussionId === discussionId);
    if (!thread) return NOT_FOUND("404 Discussion Not Found");
    const body = isObject(request.body) ? request.body.body : undefined;
    if (typeof body !== "string" || !body.trim()) return json(400, { error: "body is missing" });
    const note: MockNote = {
      id: this.noteSeq++,
      discussionId,
      body,
      bodyHtml: `<p>${body}</p>`,
      system: false,
      internal: thread.internal,
      createdAt: this.tick().replace(/\.\d{3}Z$/, "Z"),
      authorUsername: user.username,
      awards: [],
    };
    issue.notes.push(note);
    issue.updatedAt = this.tick();
    return json(201, this.restNote(note));
  }

  /** Only the author may change a note, and never a system note, as `adminNote` says in GraphQL. */
  private editableNote(issue: MockIssue, noteId: number, user: MockUser): MockNote | Reply {
    const note = issue.notes.find((n) => n.id === noteId);
    if (!note) return NOT_FOUND("404 Note Not Found");
    return this.mayEdit(note, user) ? note : json(403, { message: "403 Forbidden" });
  }

  private mayEdit(note: MockNote, user: MockUser): boolean {
    return !note.system && note.authorUsername === user.username;
  }

  private putNote(issue: MockIssue, noteId: number, request: LoggedRequest, user: MockUser): Reply {
    const note = this.editableNote(issue, noteId, user);
    if ("status" in note) return note;
    const body = isObject(request.body) ? request.body.body : undefined;
    if (typeof body !== "string" || !body.trim()) return json(400, { error: "body is missing" });
    note.body = body;
    note.bodyHtml = `<p>${body}</p>`;
    issue.updatedAt = this.tick();
    return json(200, this.restNote(note));
  }

  private deleteNote(issue: MockIssue, noteId: number, user: MockUser): Reply {
    const note = this.editableNote(issue, noteId, user);
    if ("status" in note) return note;
    issue.notes.splice(issue.notes.indexOf(note), 1);
    issue.updatedAt = this.tick();
    return { status: 204 };
  }

  /**
   * `assignee_ids` keeps only the first user, as GitLab Free does; `milestone_id` 0 clears the
   * milestone; `description` replaces the text; `state_event` closes or reopens; `due_date` null or ""
   * clears the date; `weight` is applied only to issues that have the paid-tier key.
   */
  private putIssue(project: MockProject, issue: MockIssue, request: LoggedRequest): Reply {
    const body = isObject(request.body) ? request.body : {};
    const split = (value: unknown): string[] =>
      typeof value === "string" ? value.split(",").filter(Boolean) : [];
    const remove = new Set(split(body.remove_labels));
    const labels = issue.labels.filter((label) => !remove.has(label));
    for (const label of split(body.add_labels)) if (!labels.includes(label)) labels.push(label);
    const patch: IssuePatch = { labels };
    const assigneeIds = body.assignee_ids;
    if (Array.isArray(assigneeIds)) {
      patch.assigneeUsername = this.dataset.users.find((u) => u.id === assigneeIds[0])?.username ?? null;
    }
    if (typeof body.milestone_id === "number") {
      patch.milestoneId = body.milestone_id === 0 ? null : body.milestone_id;
    }
    if (typeof body.description === "string") patch.description = body.description;
    if (typeof body.title === "string") patch.title = body.title;
    if (body.state_event === "close") patch.state = "closed";
    if (body.state_event === "reopen") patch.state = "opened";
    if (body.due_date === null || body.due_date === "") patch.dueDate = null;
    else if (typeof body.due_date === "string") patch.dueDate = body.due_date;
    if (issue.weight !== undefined && (body.weight === null || typeof body.weight === "number")) {
      patch.weight = body.weight;
    }
    this.updateIssue(project.id, issue.iid, patch);
    return json(200, this.restIssue(project, issue));
  }

  /**
   * Creates an issue as the user. `labels` is a comma-separated list, a missing title is a 400 and an
   * unknown `milestone_id` a 400 with a message; `weight` is kept only where issues have the paid-tier key.
   */
  private postIssue(project: MockProject, request: LoggedRequest, user: MockUser): Reply {
    const body = isObject(request.body) ? request.body : {};
    if (typeof body.title !== "string" || body.title.trim() === "") return json(400, { error: "title is missing" });
    const milestoneId = typeof body.milestone_id === "number" ? body.milestone_id : null;
    if (milestoneId !== null && !this.milestoneFor(project, milestoneId)) {
      return json(400, { message: "Milestone is not a valid milestone" });
    }
    const assigneeIds = Array.isArray(body.assignee_ids) ? body.assignee_ids : [];
    const iid = Math.max(0, ...project.issues.map((i) => i.iid)) + 1;
    const now = this.tick();
    const paid = project.issues.some((i) => i.weight !== undefined);
    const issue: MockIssue = {
      id: project.id * 1000 + iid,
      iid,
      projectId: project.id,
      title: body.title,
      description: typeof body.description === "string" ? body.description : null,
      state: "opened",
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      labels: typeof body.labels === "string" ? body.labels.split(",").filter(Boolean) : [],
      assigneeUsername: this.dataset.users.find((u) => u.id === assigneeIds[0])?.username ?? null,
      milestoneId,
      dueDate: typeof body.due_date === "string" ? body.due_date : null,
      ...(paid ? { weight: typeof body.weight === "number" ? body.weight : null } : {}),
      confidential: false,
      authorUsername: user.username,
      workItemType: "Issue",
      parentIid: null,
      childIids: [],
      notes: [],
      awards: [],
      events: [],
      notesTruncated: false,
      development: { closingMergeRequests: [], relatedMergeRequests: [], relatedBranches: [] },
      links: [],
    };
    project.issues.push(issue);
    return json(201, this.restIssue(project, issue));
  }

  /** Links in both directions, like GitLab: the target lists the inverse type under the same link id. */
  private postLink(project: MockProject, issue: MockIssue, request: LoggedRequest): Reply {
    const body = isObject(request.body) ? request.body : {};
    const type = body.link_type ?? "relates_to";
    if (type !== "relates_to" && type !== "blocks" && type !== "is_blocked_by") {
      return json(400, { error: "link_type does not have a valid value" });
    }
    if (this.freeTier && type !== "relates_to") {
      return json(403, { message: "Blocked issues not available for current license" });
    }
    const targetProject = this.dataset.projects.find((p) => p.id === body.target_project_id);
    const target = targetProject?.issues.find((i) => i.iid === body.target_issue_iid);
    if (!target || !targetProject) return NOT_FOUND("404 Not found");
    if (target === issue || issue.links.some((l) => l.projectId === target.projectId && l.iid === target.iid)) {
      return json(409, { message: "Issue(s) already assigned" });
    }
    const id = this.linkSeq++;
    const inverse = { relates_to: "relates_to", blocks: "is_blocked_by", is_blocked_by: "blocks" } as const;
    issue.links.push({ id, projectId: target.projectId, iid: target.iid, linkType: type });
    target.links.push({ id, projectId: issue.projectId, iid: issue.iid, linkType: inverse[type] });
    issue.updatedAt = this.tick();
    return json(201, {
      source_issue: this.restIssue(project, issue),
      target_issue: this.restIssue(targetProject, target),
      link_type: type,
    });
  }

  private deleteLink(project: MockProject, issue: MockIssue, linkId: number): Reply {
    const link = issue.links.find((l) => l.id === linkId);
    if (!link) return NOT_FOUND("404 Not found");
    for (const other of this.dataset.projects.flatMap((p) => p.issues)) {
      other.links = other.links.filter((l) => l.id !== linkId);
    }
    issue.updatedAt = this.tick();
    return json(200, { source_issue: this.restIssue(project, issue), link_type: link.linkType });
  }

  // ---- GraphQL -------------------------------------------------------------------

  private graphql(request: LoggedRequest, user: MockUser): Reply {
    const body = isObject(request.body) ? request.body : {};
    const query = typeof body.query === "string" ? body.query : "";
    const variables = isObject(body.variables) ? body.variables : {};
    if (query.includes("awardEmojiToggle(")) return this.gqlAwardEmojiToggle(variables, user);
    if (query.includes("workItemUpdate(")) return this.gqlWorkItemUpdate(variables, user);
    if (query.includes("workItemCreate(")) return this.gqlWorkItemCreate(variables, user);
    if (query.includes("workItemTypes(")) return this.gqlWorkItemTypes(variables, user);
    if (query.includes("WorkItemWidgetDevelopment")) return this.gqlDevelopment(variables, user);
    if (query.includes("workItems(")) return this.gqlHierarchy(variables, user);
    if (query.includes("issues(first: 100, after")) return this.gqlSweep(variables, user);
    if (/\bp0: project\(/.test(query)) return this.gqlPreflight(variables, user);
    if (query.includes("notes(last: 100, before")) return this.gqlNotesBefore(variables, user);
    if (query.includes("projects(ids:")) return this.gqlIssueDetail(query, variables, user);
    return json(200, { errors: [{ message: "mock: unsupported query" }] });
  }

  private readableProject(path: unknown, user: MockUser): MockProject | null {
    const project = this.dataset.projects.find((p) => p.path === path);
    if (!project || project.failStatus !== null) return null;
    if (project.onlyUsers && !project.onlyUsers.includes(user.username)) return null;
    return project;
  }

  /** The issue a `gid://gitlab/WorkItem/<id>` names; a work item has the id of its issue. */
  private issueByGid(gid: unknown): MockIssue | null {
    const id = typeof gid === "string" ? /^gid:\/\/gitlab\/WorkItem\/(\d+)$/.exec(gid)?.[1] : undefined;
    return this.dataset.projects.flatMap((p) => p.issues).find((i) => String(i.id) === id) ?? null;
  }

  private gqlMutation(field: string, errors: string[]): Reply {
    return json(200, { data: { [field]: { workItem: null, errors } } });
  }

  private setParent(child: MockIssue, parent: MockIssue | null): void {
    const siblings = this.project(child.projectId).issues;
    if (child.parentIid !== null) {
      const old = siblings.find((i) => i.iid === child.parentIid);
      if (old) old.childIids = old.childIids.filter((iid) => iid !== child.iid);
    }
    child.parentIid = parent?.iid ?? null;
    if (parent) parent.childIids.push(child.iid);
    child.updatedAt = this.tick();
    if (parent) parent.updatedAt = child.updatedAt;
  }

  /**
   * Adds the user's award or, when it is there, takes it away. An unknown awardable (or one the user
   * cannot see) is a top-level GraphQL error, as `ResourceNotAvailable` is; an unknown emoji name is
   * a payload error. A reaction does not move `updated_at`.
   */
  private gqlAwardEmojiToggle(variables: JsonObject, user: MockUser): Reply {
    const input = isObject(variables.input) ? variables.input : {};
    const gid = typeof input.awardableId === "string" ? input.awardableId : "";
    const [, kind, id] = /^gid:\/\/gitlab\/(Issue|Note)\/(\d+)$/.exec(gid) ?? [];
    const visible = this.dataset.projects.filter((p) => this.readableProject(p.path, user) !== null);
    const issues = visible.flatMap((p) => p.issues);
    const awardable =
      kind === "Issue"
        ? issues.find((i) => String(i.id) === id)
        : issues.flatMap((i) => i.notes).find((n) => String(n.id) === id && !n.system);
    if (awardable === undefined) {
      return json(200, {
        data: { awardEmojiToggle: null },
        errors: [{ message: "The resource that you are attempting to access does not exist or you don't have permission to perform this action" }],
      });
    }
    const name = input.name;
    if (typeof name !== "string" || !(name in EMOJI)) {
      return json(200, { data: { awardEmojiToggle: { errors: [`${String(name)} is not a valid emoji name`] } } });
    }
    const index = awardable.awards.findIndex((a) => a.name === name && a.username === user.username);
    if (index >= 0) awardable.awards.splice(index, 1);
    else awardable.awards.push({ name, username: user.username });
    return json(200, { data: { awardEmojiToggle: { errors: [] } } });
  }

  private gqlWorkItemUpdate(variables: JsonObject, user: MockUser): Reply {
    const input = isObject(variables.input) ? variables.input : {};
    const widget = isObject(input.hierarchyWidget) ? input.hierarchyWidget : {};
    const target = this.issueByGid(input.id);
    if (!target || !this.readableProject(this.project(target.projectId).path, user)) {
      return this.gqlMutation("workItemUpdate", ["No object found matching the given ID."]);
    }
    if (Array.isArray(widget.childrenIds)) {
      const children = widget.childrenIds.map((gid) => this.issueByGid(gid));
      for (const child of children) {
        if (!child) return this.gqlMutation("workItemUpdate", ["No object found matching the given ID."]);
        if (child.projectId !== target.projectId) {
          return this.gqlMutation("workItemUpdate", ["Cannot assign a child from another project in this mock."]);
        }
        if (child.workItemType !== "Task") {
          return this.gqlMutation("workItemUpdate", [
            `#${child.iid} cannot be added: it's not allowed to add this type of parent item`,
          ]);
        }
      }
      for (const child of children) if (child) this.setParent(child, target);
    } else if ("parentId" in widget && widget.parentId === null) {
      this.setParent(target, null);
    }
    return json(200, { data: { workItemUpdate: { errors: [] } } });
  }

  private gqlWorkItemCreate(variables: JsonObject, user: MockUser): Reply {
    const input = isObject(variables.input) ? variables.input : {};
    const widget = isObject(input.hierarchyWidget) ? input.hierarchyWidget : {};
    const project = this.readableProject(input.namespacePath, user);
    if (!project) return this.gqlMutation("workItemCreate", ["The resource that you are attempting to access does not exist or you don't have permission to perform this action"]);
    if (typeof input.title !== "string" || input.title.trim() === "") {
      return this.gqlMutation("workItemCreate", ["Title can't be blank"]);
    }
    const parent = widget.parentId === undefined ? null : this.issueByGid(widget.parentId);
    if (widget.parentId !== undefined && (!parent || parent.projectId !== project.id)) {
      return this.gqlMutation("workItemCreate", ["No object found matching the given ID."]);
    }
    const iid = Math.max(0, ...project.issues.map((i) => i.iid)) + 1;
    const now = this.tick();
    project.issues.push({
      id: project.id * 1000 + iid,
      iid,
      projectId: project.id,
      title: input.title,
      description: null,
      state: "opened",
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      labels: [],
      assigneeUsername: null,
      milestoneId: null,
      dueDate: null,
      confidential: false,
      authorUsername: user.username,
      workItemType: "Task",
      parentIid: null,
      childIids: [],
      notes: [],
      awards: [],
      events: [],
      notesTruncated: false,
      development: { closingMergeRequests: [], relatedMergeRequests: [], relatedBranches: [] },
      links: [],
    });
    const created = project.issues[project.issues.length - 1];
    if (created && parent) this.setParent(created, parent);
    return json(200, { data: { workItemCreate: { workItem: { id: `gid://gitlab/WorkItem/${project.id * 1000 + iid}` }, errors: [] } } });
  }

  private gqlWorkItemTypes(variables: JsonObject, user: MockUser): Reply {
    const project = this.readableProject(variables.fullPath, user);
    if (!project) return json(200, { data: { namespace: null } });
    return json(200, { data: { namespace: { workItemTypes: { nodes: [{ id: "gid://gitlab/WorkItems::Type/5" }] } } } });
  }

  private gqlHierarchy(variables: JsonObject, user: MockUser): Reply {
    const project = this.readableProject(variables.fullPath, user);
    if (!project) return json(200, { data: { project: null } });
    const iids = Array.isArray(variables.iids) ? variables.iids.map(String) : [];
    const nodes = project.issues
      .filter((issue) => iids.includes(String(issue.iid)))
      .map((issue) => ({
        iid: String(issue.iid),
        workItemType: { name: issue.workItemType },
        widgets: [
          {},
          {
            parent: issue.parentIid === null ? null : { iid: String(issue.parentIid) },
            children: { nodes: issue.childIids.map((iid) => ({ iid: String(iid) })) },
          },
        ],
      }));
    return json(200, { data: { project: { workItems: { nodes } } } });
  }

  private gqlSweep(variables: JsonObject, user: MockUser): Reply {
    const project = this.readableProject(variables.fullPath, user);
    if (!project) return json(200, { data: { project: null } });
    const start = typeof variables.after === "string" ? Number(variables.after) : 0;
    const ordered = [...project.issues].sort((a, b) => a.id - b.id);
    const page = ordered.slice(start, start + 100);
    const end = start + page.length;
    return json(200, {
      data: {
        project: {
          issues: {
            nodes: page.map((issue) => ({
              id: `gid://gitlab/Issue/${issue.id}`,
              iid: String(issue.iid),
              updatedAt: gqlTime(issue.updatedAt),
            })),
            pageInfo: { hasNextPage: end < ordered.length, endCursor: end < ordered.length ? String(end) : null },
          },
        },
      },
    });
  }

  private gqlPreflight(variables: JsonObject, user: MockUser): Reply {
    const data: JsonObject = {};
    for (const [alias, path] of Object.entries(variables)) {
      const project = this.readableProject(path, user);
      if (!project) {
        data[alias] = null;
        continue;
      }
      const latest = [...project.issues].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
      data[alias] = { issues: { nodes: latest ? [{ updatedAt: gqlTime(latest.updatedAt) }] : [] } };
    }
    return json(200, { data });
  }

  private gqlUser(username: string): JsonObject | null {
    const found = this.dataset.users.find((u) => u.username === username);
    if (!found) return null;
    return {
      name: found.name,
      username: found.username,
      avatarUrl: found.avatarPath,
      webUrl: `${this.url}/${found.username}`,
    };
  }

  /** The project and issue a `projects(ids:) { issue(iid:) }` query names; `issue` is null when it does not exist. */
  private issueOfQuery(
    variables: JsonObject,
    user: MockUser,
  ): { project: MockProject; issue: MockIssue | null } | null {
    const ids = Array.isArray(variables.ids) ? variables.ids.map(String) : [];
    const projectId = /^gid:\/\/gitlab\/Project\/(\d+)$/.exec(ids[0] ?? "")?.[1];
    const project = this.dataset.projects.find((p) => String(p.id) === projectId);
    const visible =
      project !== undefined &&
      project.failStatus === null &&
      (!project.onlyUsers || project.onlyUsers.includes(user.username));
    if (!visible) return null;
    return { project, issue: project.issues.find((i) => String(i.iid) === String(variables.iid)) ?? null };
  }

  private gqlAwards(awards: readonly MockAward[]): JsonObject {
    return {
      nodes: awards.map((award) => ({
        name: award.name,
        emoji: EMOJI[award.name] ?? "",
        user: this.gqlUser(award.username),
      })),
    };
  }

  private gqlNotes(notes: readonly MockNote[], user: MockUser, startIndex: number, truncated: boolean): JsonObject {
    return {
      pageInfo: {
        hasPreviousPage: truncated || startIndex > 0,
        startCursor: notes.length > 0 ? String(startIndex) : null,
      },
      nodes: notes.map((note) => ({
        id: note.system ? `gid://gitlab/LabelNote/${note.discussionId}` : `gid://gitlab/Note/${note.id}`,
        body: note.body,
        bodyHtml: note.bodyHtml,
        system: note.system,
        internal: note.internal,
        createdAt: note.createdAt,
        discussion: { id: `gid://gitlab/Discussion/${note.discussionId}` },
        userPermissions: { adminNote: this.mayEdit(note, user) },
        author: this.gqlUser(note.authorUsername),
        awardEmoji: this.gqlAwards(note.awards),
      })),
    };
  }

  /** Cursors are the index of a page's first note; a page holds at most 100 notes. */
  private gqlNotesBefore(variables: JsonObject, user: MockUser): Reply {
    const found = this.issueOfQuery(variables, user);
    if (!found) return json(200, { data: { projects: { nodes: [] } } });
    const { issue } = found;
    if (!issue) return json(200, { data: { projects: { nodes: [{ issue: null }] } } });
    const end = typeof variables.before === "string" && /^\d+$/.test(variables.before) ? Number(variables.before) : null;
    if (end === null) return json(200, { errors: [{ message: "mock: invalid cursor" }] });
    const start = Math.max(0, end - 100);
    return json(200, {
      data: {
        currentUser: { username: user.username },
        projects: {
          nodes: [{ issue: { confidential: issue.confidential, notes: this.gqlNotes(issue.notes.slice(start, end), user, start, false) } }],
        },
      },
    });
  }

  private gqlMergeRequest(project: MockProject, mr: MockMergeRequest): JsonObject {
    return {
      iid: String(mr.iid),
      title: mr.title,
      state: mr.state,
      draft: mr.draft,
      webUrl: `${this.url}/${project.path}/-/merge_requests/${mr.iid}`,
      reference: `!${mr.iid}`,
      fullReference: `${project.path}!${mr.iid}`,
      sourceBranch: mr.sourceBranch,
      targetBranch: mr.targetBranch,
      headPipeline: mr.pipelineStatus === null ? null : { status: mr.pipelineStatus },
    };
  }

  /** The development and participants widgets of `projects(ids:) { workItems(iid:) }`; the other widgets match no fragment and are `{}`. */
  private gqlDevelopment(variables: JsonObject, user: MockUser): Reply {
    const found = this.issueOfQuery(variables, user);
    if (!found) return json(200, { data: { projects: { nodes: [] } } });
    const { project, issue } = found;
    if (!issue) return json(200, { data: { projects: { nodes: [{ workItems: { nodes: [] } }] } } });
    if (this.failWorkItemWidgets) return json(200, { errors: [{ message: "mock: work item widgets unavailable" }] });
    const { development } = issue;
    const usernames = [
      issue.authorUsername,
      ...(issue.assigneeUsername ? [issue.assigneeUsername] : []),
      ...issue.notes.filter((n) => !n.system && !n.internal).map((n) => n.authorUsername),
    ];
    const participants = [...new Set(usernames)].flatMap((username) => {
      const user = this.gqlUser(username);
      return user ? [{ name: user.name, username: user.username, webUrl: user.webUrl }] : [];
    });
    const widgets = [
      {},
      {
        closingMergeRequests: {
          nodes: development.closingMergeRequests.map((mr) => ({ fromMrDescription: true, mergeRequest: this.gqlMergeRequest(project, mr) })),
        },
        relatedMergeRequests: { nodes: development.relatedMergeRequests.map((mr) => this.gqlMergeRequest(project, mr)) },
        relatedBranches: {
          nodes: development.relatedBranches.map((name) => ({ name, comparePath: `/${project.path}/-/compare/main...${name}` })),
        },
      },
      { participants: { nodes: participants } },
      { awardEmoji: this.gqlAwards(issue.awards) },
    ];
    return json(200, {
      data: { currentUser: { username: user.username }, projects: { nodes: [{ workItems: { nodes: [{ widgets }] } }] } },
    });
  }

  private gqlIssueDetail(query: string, variables: JsonObject, user: MockUser): Reply {
    // The `Issue` type has no `awardEmoji`; that is what a work item widget is for.
    const issueFields = query.slice(query.indexOf("issue(iid"), query.indexOf("notes("));
    if (issueFields.includes("awardEmoji")) {
      return json(200, { errors: [{ message: "Field 'awardEmoji' doesn't exist on type 'Issue'" }] });
    }
    const found = this.issueOfQuery(variables, user);
    if (!found) return json(200, { data: { projects: { nodes: [] } } });
    const { project, issue } = found;
    if (!issue) return json(200, { data: { projects: { nodes: [{ issue: null }] } } });
    const milestone = this.milestoneFor(project, issue.milestoneId);
    const start = Math.max(0, issue.notes.length - 100);
    return json(200, {
      data: {
        currentUser: { username: user.username },
        projects: {
          nodes: [
            {
              issue: {
                iid: String(issue.iid),
                title: issue.title,
                state: issue.state,
                webUrl: `${this.url}/${project.path}/-/issues/${issue.iid}`,
                confidential: issue.confidential,
                descriptionHtml: issue.description === null ? null : `<p>${issue.description}</p>`,
                createdAt: gqlTime(issue.createdAt),
                updatedAt: gqlTime(issue.updatedAt),
                closedAt: issue.closedAt === null ? null : gqlTime(issue.closedAt),
                author: this.gqlUser(issue.authorUsername),
                assignees: { nodes: issue.assigneeUsername ? [this.gqlUser(issue.assigneeUsername)] : [] },
                labels: {
                  nodes: issue.labels.map((name) => {
                    const label = this.labelFor(project, name);
                    return { title: name, color: label?.color ?? "#428bca", textColor: label?.textColor ?? "#FFFFFF" };
                  }),
                },
                milestone: milestone ? { title: milestone.title, dueDate: milestone.dueDate } : null,
                notes: this.gqlNotes(issue.notes.slice(start), user, start, issue.notesTruncated),
              },
            },
          ],
        },
      },
    });
  }
}
