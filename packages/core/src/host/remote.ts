/**
 * Handlers for a Remote profile: each call is forwarded to an Insights for GitLab
 * server with the host's `fetch`, so a webview needs no CORS access. This
 * module keeps the admin session cookie in memory only; a host whose `fetch`
 * has its own cookie store (the Tauri HTTP client) may persist it. Arguments
 * are checked here as well, so a bad id or name never becomes part of a
 * request URL.
 */

import type { HttpFetcher } from "../adapters.js";
import { toBase64 } from "./binary.js";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SEARCH_LENGTH,
  boundedText,
  commentBody,
  discussionId,
  expectedArg,
  httpUrl,
  idList,
  issueSearchText,
  issueTitle,
  linkType,
  newIssueArg,
  notesCursor,
  optionalDate,
  optionalId,
  optionalToken,
  optionalWeight,
  positiveId,
  reactionName,
  reactionTarget,
  ruleBodyArg,
  snippetIds,
  stateEvent,
  stringList,
  templateKey,
  text,
  timestamp,
  uploadFilename,
  uploadSecret,
} from "./checks.js";
import { HostError, invalidArgument } from "./errors.js";
import {
  INVALID_NAME_MESSAGE,
  NAME_PATTERN,
  TEMPLATE_VERSION_ID,
  VERSION_ID_PATTERN,
  VERSION_NOT_FOUND_MESSAGE,
} from "../rules/store.js";
import type { RuleSetProblem } from "../rules/store.js";
import type { IssueConflict, IssueMember } from "../gitlab/types.js";
import type { TransportHandlers } from "./types.js";

/** The `GET /api/health` `api_version` this client speaks. */
export const SUPPORTED_API_VERSION = "1";

const ADMIN_COOKIE = "insights_admin_session";

/** A failed field validator prefixes its message with "Value error, "; the UI shows the bare message. */
const VALIDATION_PREFIX = /^Value error, /;

export interface RemoteHandlerOptions {
  /** Server base URL, e.g. `https://insights.example.com`; must be http(s). */
  baseUrl: string;
  fetch: HttpFetcher;
  /** Sent as `X-GitLab-Token` for issue calls when the webview sends none; null when none is saved. */
  token: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function memberFrom(value: unknown): IssueMember | undefined {
  if (!isRecord(value)) return undefined;
  const { id, name, username, avatar_url: avatar, web_url: url } = value;
  if (typeof id !== "number" || !Number.isInteger(id) || typeof name !== "string" || typeof username !== "string") {
    return undefined;
  }
  if ((typeof avatar !== "string" && avatar !== null) || (typeof url !== "string" && url !== null)) return undefined;
  return { id, name, username, avatar_url: avatar, web_url: url };
}

/**
 * The `conflict` of a 409 detail, checked field by field; anything else (an unknown field,
 * a `current` of the wrong type) is undefined, so the error stays an ordinary one.
 */
function conflictFrom(value: unknown): IssueConflict | undefined {
  if (!isRecord(value)) return undefined;
  const { field, current } = value;
  switch (field) {
    case "assignees": {
      if (!Array.isArray(current)) return undefined;
      const members = current.map(memberFrom);
      return members.every((m) => m !== undefined) ? { field, current: members } : undefined;
    }
    case "milestone":
      if (current === null) return { field, current };
      return isRecord(current) && typeof current.id === "number" && Number.isInteger(current.id) && typeof current.title === "string"
        ? { field, current: { id: current.id, title: current.title } }
        : undefined;
    case "due_date":
      return typeof current === "string" || current === null ? { field, current } : undefined;
    case "weight":
      return typeof current === "number" || current === null ? { field, current } : undefined;
    case "title":
      return typeof current === "string" ? { field, current } : undefined;
    default:
      return undefined;
  }
}

async function errorFromResponse(response: Response): Promise<HostError> {
  let message = `Request failed (${response.status})`;
  let problems: RuleSetProblem[] | undefined;
  let conflict: IssueConflict | undefined;
  try {
    const body = (await response.json()) as {
      detail?:
        | string
        | { msg?: unknown }[]
        | { message?: string; problems?: RuleSetProblem[]; conflict?: unknown };
    };
    if (typeof body.detail === "string" && body.detail) {
      message = body.detail;
    } else if (Array.isArray(body.detail)) {
      const first: unknown = body.detail[0];
      const msg = typeof first === "object" && first !== null ? (first as { msg?: unknown }).msg : undefined;
      if (typeof msg === "string" && msg) message = msg.replace(VALIDATION_PREFIX, "");
    } else if (body.detail && typeof body.detail === "object") {
      if (body.detail.message) message = body.detail.message;
      if (Array.isArray(body.detail.problems)) problems = body.detail.problems;
      conflict = conflictFrom(body.detail.conflict);
    }
  } catch {
    // keep the status message for a non-JSON body
  }
  return new HostError(response.status, message, problems, conflict);
}

/**
 * The `Set-Cookie` values a response exposes. Hosts differ: Node and current
 * browsers have `getSetCookie()`, older WebViews only `get("set-cookie")`, and
 * a browser-style `Response` may hide the header altogether. Whatever is hidden
 * stays with the host's own cookie store (the Tauri HTTP client keeps one), so
 * returning nothing is not an error.
 */
function setCookieValues(headers: Headers): string[] {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const single = headers.get("set-cookie");
  return single === null ? [] : [single];
}

/** The admin cookie value in a response; "" when the server cleared it, null when untouched. */
function adminCookieFrom(response: Response): string | null {
  for (const header of setCookieValues(response.headers)) {
    const [pair = "", ...attributes] = header.split(";").map((part) => part.trim());
    const eq = pair.indexOf("=");
    if (pair.slice(0, eq) !== ADMIN_COOKIE) continue;
    const value = pair.slice(eq + 1).replace(/^"|"$/g, "");
    return attributes.some((a) => /^max-age=0$/i.test(a)) ? "" : value;
  }
  return null;
}

class RemoteServer {
  private adminCookie: string | null = null;
  private compatible: Promise<void> | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: HttpFetcher,
    private readonly token: string | null,
  ) {}

  /** Refuses a server whose `/api/health` does not report API version 1; a failed check is retried. */
  private ensureCompatible(): Promise<void> {
    if (this.compatible === null) {
      const check = this.checkHealth();
      this.compatible = check;
      check.catch(() => {
        if (this.compatible === check) this.compatible = null;
      });
    }
    return this.compatible;
  }

  private async checkHealth(): Promise<void> {
    const response = await this.fetchOrExplain(`${this.baseUrl}/api/health`);
    let apiVersion: unknown;
    if (response.ok) {
      try {
        apiVersion = ((await response.json()) as { api_version?: unknown }).api_version;
      } catch {
        apiVersion = undefined;
      }
    }
    if (apiVersion === undefined) {
      throw new HostError(
        502,
        `${this.baseUrl} does not report an API version at /api/health. ` +
          "Update the server to an Insights for GitLab release that does, or check the URL.",
      );
    }
    if (String(apiVersion) !== SUPPORTED_API_VERSION) {
      throw new HostError(
        502,
        `The Insights for GitLab server at ${this.baseUrl} uses API version ${String(apiVersion)}, ` +
          `but this client supports version ${SUPPORTED_API_VERSION}. Update the client or the server.`,
      );
    }
  }

  private async fetchOrExplain(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.fetcher(url, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new HostError(502, `Cannot reach the Insights for GitLab server at ${this.baseUrl}: ${reason}`);
    }
  }

  /** `userToken` is the webview's token; the profile token is the fallback. Neither is ever logged. */
  async send(
    path: string,
    init: RequestInit = {},
    gitlabToken?: { user: string | null },
  ): Promise<Response> {
    await this.ensureCompatible();
    const token = gitlabToken === undefined ? null : (gitlabToken.user?.trim() || this.token);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.adminCookie ? { Cookie: `${ADMIN_COOKIE}=${this.adminCookie}` } : {}),
      ...(token ? { "X-GitLab-Token": token } : {}),
    };
    const response = await this.fetchOrExplain(`${this.baseUrl}${path}`, { ...init, headers });
    const cookie = adminCookieFrom(response);
    if (cookie !== null) this.adminCookie = cookie === "" ? null : cookie;
    if (!response.ok) throw await errorFromResponse(response);
    return response;
  }

  async json<T>(path: string, init: RequestInit = {}, gitlabToken?: { user: string | null }): Promise<T> {
    return (await (await this.send(path, init, gitlabToken)).json()) as T;
  }
}

/** A rule set name the store would accept; `.`, `..`, separators, and escapes never reach a URL. */
function ruleName(name: unknown): string {
  const checked = text(name, "The rule set name");
  if (!NAME_PATTERN.test(checked)) {
    throw invalidArgument(INVALID_NAME_MESSAGE);
  }
  return checked;
}

/** A malformed id never reaches a URL; the answer is the one the server gives for an id that is not there. */
function versionId(id: unknown): string {
  const checked = text(id, "The version id");
  if (checked !== TEMPLATE_VERSION_ID && !VERSION_ID_PATTERN.test(checked)) {
    throw new HostError(404, VERSION_NOT_FOUND_MESSAGE);
  }
  return checked;
}

function rulePath(name: unknown): string {
  return `/api/admin/rules/${ruleName(name)}`;
}

function issuePath(projectId: unknown, iid: unknown): string {
  return `/api/gitlab/projects/${positiveId(projectId, "The project id")}/issues/${positiveId(iid, "The issue iid")}`;
}

export function createRemoteHandlers(options: RemoteHandlerOptions): TransportHandlers {
  const server = new RemoteServer(httpUrl(options.baseUrl, "The server URL"), options.fetch, options.token);
  const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
  const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });
  const user = (userToken: unknown): { user: string | null } => ({ user: optionalToken(userToken) });
  const gitlab = (projectId: unknown): string =>
    `/api/gitlab/projects/${positiveId(projectId, "The project id")}`;

  const handlers: TransportHandlers = {
    fetchDashboard: () => server.json("/api/dashboard"),
    fetchSyncSchedulerStatus: () => server.json("/api/sync/status"),
    searchIssueText: (query) =>
      server.json(`/api/dashboard/search?q=${encodeURIComponent(issueSearchText(query, "The search text"))}`),
    searchIssueTextIds: (query) =>
      server.json(
        `/api/dashboard/search?q=${encodeURIComponent(issueSearchText(query, "The search text"))}&snippets=false`,
      ),
    fetchIssueTextSnippets: (query, ids) =>
      server.json(
        `/api/dashboard/search/snippets?q=${encodeURIComponent(issueSearchText(query, "The search text"))}&ids=${snippetIds(ids, "The issue ids").join(",")}`,
      ),
    fetchAdminStatus: () => server.json("/api/admin/status"),
    adminLogin: (password) =>
      server.json("/api/admin/login", post({ password: text(password, "The password") })),
    adminLogout: () => server.json("/api/admin/logout", { method: "POST" }),
    runCollector: () => server.json("/api/admin/run/collector", { method: "POST" }),
    runProcessor: () => server.json("/api/admin/run/processor", { method: "POST" }),
    clearDashboardCache: () => server.json("/api/admin/clear-cache", { method: "POST" }),
    fetchRules: () => server.json("/api/rules"),
    saveRuleSet: (name, revision, rule) =>
      server.json(rulePath(name), put({ revision: text(revision, "The revision"), rule: ruleBodyArg(rule) })),
    previewRuleSet: (name, rule) =>
      server.json(`${rulePath(name)}/preview`, post({ rule: ruleBodyArg(rule) })),
    createRuleSet: (rule) => server.json("/api/admin/rules", post({ rule: ruleBodyArg(rule) })),
    deleteRuleSet: (name, revision) =>
      server.json(`${rulePath(name)}?revision=${encodeURIComponent(text(revision, "The revision"))}`, {
        method: "DELETE",
      }),
    fetchRuleVersions: (name) => server.json(`${rulePath(name)}/versions`),
    fetchRuleVersion: (name, id) =>
      server.json(`${rulePath(name)}/versions/${versionId(id)}`),
    fetchRuleText: (name) => server.json(`/api/rules/${ruleName(name)}/text`),
    saveRuleText: (name, revision, content) =>
      server.json(
        `${rulePath(name)}/text`,
        put({ revision: text(revision, "The revision"), text: text(content, "The rule text") }),
      ),
    importRuleText: (name, content) =>
      server.json(`${rulePath(name)}/import`, post({ text: text(content, "The rule text") })),
    previewRuleImport: (name, content) =>
      server.json(`${rulePath(name)}/import/preview`, post({ text: text(content, "The rule text") })),
    fetchGitLabUser: (userToken) => server.json("/api/gitlab/user", {}, user(userToken)),
    fetchIssueDetail: (projectId, iid, userToken) =>
      server.json(issuePath(projectId, iid), {}, user(userToken)),
    fetchIssueUpload: async (projectId, secret, filename, userToken) => {
      const path = `${gitlab(projectId)}/uploads/${uploadSecret(secret)}/${encodeURIComponent(uploadFilename(filename))}`;
      const response = await server.send(path, {}, user(userToken));
      return {
        base64: toBase64(new Uint8Array(await response.arrayBuffer())),
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
      };
    },
    fetchProjectLabels: (projectId, userToken) =>
      server.json(`${gitlab(projectId)}/labels`, {}, user(userToken)),
    postIssueNote: (projectId, iid, body, userToken) =>
      server.json(`${issuePath(projectId, iid)}/notes`, post({ body: text(body, "The comment") }), user(userToken)),
    fetchIssueNotesBefore: (projectId, iid, cursor, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/notes?before=${encodeURIComponent(notesCursor(cursor, "The cursor"))}`,
        {},
        user(userToken),
      ),
    replyToIssueNote: (projectId, iid, thread, body, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/discussions/${discussionId(thread, "The discussion id")}/notes`,
        post({ body: commentBody(body, "The comment") }),
        user(userToken),
      ),
    updateIssueNote: (projectId, iid, noteId, body, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/notes/${positiveId(noteId, "The note id")}`,
        put({ body: commentBody(body, "The comment") }),
        user(userToken),
      ),
    deleteIssueNote: (projectId, iid, noteId, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/notes/${positiveId(noteId, "The note id")}`,
        { method: "DELETE" },
        user(userToken),
      ),
    toggleReaction: (projectId, iid, target, name, userToken) => {
      const awardable = reactionTarget(target, "The reaction target");
      return server.json(
        `${issuePath(projectId, iid)}/reactions`,
        post({
          name: reactionName(name, "The emoji name"),
          ...(awardable.kind === "note" ? { note_id: awardable.note_id } : {}),
        }),
        user(userToken),
      );
    },
    updateIssueLabels: (projectId, iid, add, remove, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/labels`,
        put({ add: stringList(add, "The labels to add"), remove: stringList(remove, "The labels to remove") }),
        user(userToken),
      ),
    fetchIssueEditState: (projectId, iid, userToken) =>
      server.json(`${issuePath(projectId, iid)}/edit`, {}, user(userToken)),
    fetchProjectMembers: (projectId, query, userToken) =>
      server.json(
        `${gitlab(projectId)}/members?query=${encodeURIComponent(boundedText(query, "The search text", MAX_SEARCH_LENGTH))}`,
        {},
        user(userToken),
      ),
    fetchProjectMilestones: (projectId, userToken) =>
      server.json(`${gitlab(projectId)}/milestones`, {}, user(userToken)),
    fetchIssueTemplates: (projectId, userToken) =>
      server.json(`${gitlab(projectId)}/templates/issues`, {}, user(userToken)),
    fetchIssueTemplate: (projectId, key, userToken) =>
      server.json(
        `${gitlab(projectId)}/templates/issues/${encodeURIComponent(templateKey(key, "The template key"))}`,
        {},
        user(userToken),
      ),
    createIssue: (projectId, fields, userToken) =>
      server.json(`${gitlab(projectId)}/issues`, post(newIssueArg(fields)), user(userToken)),
    fetchProjectMergeRequests: (projectId, query, userToken) =>
      server.json(
        `${gitlab(projectId)}/merge-requests?query=${encodeURIComponent(boundedText(query, "The search text", MAX_SEARCH_LENGTH))}`,
        {},
        user(userToken),
      ),
    fetchGroupEpics: (projectId, query, userToken) =>
      server.json(
        `${gitlab(projectId)}/epics?query=${encodeURIComponent(boundedText(query, "The search text", MAX_SEARCH_LENGTH))}`,
        {},
        user(userToken),
      ),
    fetchMe: (userToken) => server.json("/api/gitlab/me", {}, user(userToken)),
    fetchTodos: (userToken) => server.json("/api/gitlab/todos", {}, user(userToken)),
    markTodoDone: (id, userToken) =>
      server.json(`/api/gitlab/todos/${positiveId(id, "The to-do id")}/done`, { method: "POST" }, user(userToken)),
    previewIssueMarkdown: (projectId, markdown, userToken) =>
      server.json(
        `${gitlab(projectId)}/markdown`,
        post({ text: boundedText(markdown, "The text", MAX_DESCRIPTION_LENGTH) }),
        user(userToken),
      ),
    updateIssueAssignees: (projectId, iid, assigneeIds, expected, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/assignees`,
        put({
          assignee_ids: idList(assigneeIds, "The assignees"),
          expected_assignee_ids: expectedArg(expected, (value) => idList(value, "The expected assignees"))?.value,
        }),
        user(userToken),
      ),
    updateIssueMilestone: (projectId, iid, milestoneId, expected, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/milestone`,
        put({
          milestone_id: optionalId(milestoneId, "The milestone id"),
          expected_milestone_id: expectedArg(expected, (value) => optionalId(value, "The expected milestone id"))?.value,
        }),
        user(userToken),
      ),
    updateIssueState: (projectId, iid, event, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/state`,
        put({ state_event: stateEvent(event, "The state event") }),
        user(userToken),
      ),
    updateIssueDueDate: (projectId, iid, dueDate, expected, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/due-date`,
        put({
          due_date: optionalDate(dueDate, "The due date"),
          expected_due_date: expectedArg(expected, (value) => optionalDate(value, "The expected due date"))?.value,
        }),
        user(userToken),
      ),
    updateIssueTitle: (projectId, iid, title, expected, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/title`,
        put({
          title: issueTitle(title, "The title"),
          expected_title: expectedArg(expected, (value) => issueTitle(value, "The expected title"))?.value,
        }),
        user(userToken),
      ),
    updateIssueWeight: (projectId, iid, weight, expected, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/weight`,
        put({
          weight: optionalWeight(weight, "The weight"),
          expected_weight: expectedArg(expected, (value) => optionalWeight(value, "The expected weight"))?.value,
        }),
        user(userToken),
      ),
    addIssueLink: (projectId, iid, targetProjectId, targetIid, type, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/links`,
        post({
          target_project_id: positiveId(targetProjectId, "The target project id"),
          target_issue_iid: positiveId(targetIid, "The target issue iid"),
          link_type: linkType(type, "The link type"),
        }),
        user(userToken),
      ),
    removeIssueLink: (projectId, iid, issueLinkId, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/links/${positiveId(issueLinkId, "The link id")}`,
        { method: "DELETE" },
        user(userToken),
      ),
    addChildItem: (projectId, iid, childIid, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/children`,
        post({ child_iid: positiveId(childIid, "The child issue iid") }),
        user(userToken),
      ),
    createChildTask: (projectId, iid, title, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/children/new`,
        post({ title: issueTitle(title, "The title") }),
        user(userToken),
      ),
    removeChildItem: (projectId, iid, childIid, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/children/${positiveId(childIid, "The child issue iid")}`,
        { method: "DELETE" },
        user(userToken),
      ),
    updateIssueDescription: (projectId, iid, description, updatedAt, userToken) =>
      server.json(
        `${issuePath(projectId, iid)}/description`,
        put({
          description: boundedText(description, "The description", MAX_DESCRIPTION_LENGTH),
          updated_at: timestamp(updatedAt, "The updated_at timestamp"),
        }),
        user(userToken),
      ),
    syncProject: (projectId, userToken) =>
      server.json(`${gitlab(projectId)}/sync`, { method: "POST" }, user(userToken)),
  };

  // Argument checks throw while the request is built; callers get a rejected promise either way.
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (...params: unknown[]) => (handler as (...args: unknown[]) => unknown)(...params),
    ]),
  ) as unknown as TransportHandlers;
}

