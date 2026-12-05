import type {
  AdminJobResponse,
  AdminStatusResponse,
  CreatedIssue,
  DashboardPayload,
  GitLabAccount,
  GitLabUser,
  IssueConflict,
  IssueDetail,
  IssueEditState,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  IssueNotesPage,
  IssueTemplateRef,
  IssueTextIdsResponse,
  IssueTextSearchResponse,
  IssueTextSnippetsResponse,
  LinkType,
  MergeRequestSuggestion,
  MyTodoList,
  NewIssueFields,
  EpicSuggestions,
  ReactionTarget,
  ProjectSyncResponse,
  RuleDeleteResponse,
  RuleProblem,
  RulePreviewResponse,
  RuleSaveResponse,
  RuleSetBody,
  RuleSetsResponse,
  RuleTextResponse,
  RuleVersionResponse,
  RuleVersionsResponse,
  SyncSchedulerStatus,
  ThemeMode,
} from "./types";
import { getGitLabToken } from "./gitlabToken";

export class ApiError extends Error {
  readonly status: number;
  readonly problems: RuleProblem[];
  /** Set on the 409 of an issue write whose `expected` value no longer matches GitLab. */
  readonly conflict: IssueConflict | undefined;

  constructor(message: string, status: number, problems: RuleProblem[] = [], conflict?: IssueConflict) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.problems = problems;
    this.conflict = conflict;
  }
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
 * The `conflict` of a 409 error body, checked field by field; anything else (an unknown
 * field, a `current` of the wrong type) is undefined, so the error stays an ordinary one.
 */
export function parseIssueConflict(value: unknown): IssueConflict | undefined {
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

/** Push messages from a host shell to the UI. */
export type InsightsHostEvent =
  | { type: "sync"; state: "started" | "progress" | "completed" | "failed"; message?: string }
  | { type: "theme"; mode: ThemeMode }
  /** The host's active profile or its saved token changed; what the UI read for the old one is not this one's. */
  | { type: "profile" };

/** Every operation the UI needs from a data source (HTTP server, VS Code host, in-process engine). */
export interface InsightsTransport {
  fetchDashboard(): Promise<DashboardPayload>;
  fetchSyncSchedulerStatus(): Promise<SyncSchedulerStatus>;
  searchIssueText(query: string): Promise<IssueTextSearchResponse>;
  searchIssueTextIds(query: string): Promise<IssueTextIdsResponse>;
  fetchIssueTextSnippets(query: string, ids: number[]): Promise<IssueTextSnippetsResponse>;
  fetchAdminStatus(): Promise<AdminStatusResponse>;
  adminLogin(password: string): Promise<AdminStatusResponse>;
  adminLogout(): Promise<AdminStatusResponse>;
  runCollector(): Promise<AdminJobResponse>;
  runProcessor(): Promise<AdminJobResponse>;
  clearDashboardCache(): Promise<{ ok: boolean }>;
  fetchRules(): Promise<RuleSetsResponse>;
  saveRuleSet(name: string, revision: string, rule: RuleSetBody): Promise<RuleSaveResponse>;
  previewRuleSet(
    name: string,
    rule: RuleSetBody,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse>;
  createRuleSet(rule: RuleSetBody): Promise<RuleSaveResponse>;
  deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResponse>;
  fetchRuleVersions(name: string): Promise<RuleVersionsResponse>;
  fetchRuleVersion(name: string, id: string): Promise<RuleVersionResponse>;
  fetchRuleText(name: string): Promise<RuleTextResponse>;
  saveRuleText(name: string, revision: string, text: string): Promise<RuleSaveResponse>;
  importRuleText(name: string, text: string): Promise<RuleSaveResponse>;
  previewRuleImport(
    name: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse>;
  fetchGitLabUser(token?: string | null): Promise<GitLabAccount>;
  fetchIssueDetail(projectId: number, iid: number, signal?: AbortSignal): Promise<IssueDetail>;
  fetchIssueUpload(
    projectId: number,
    secret: string,
    filename: string,
    signal?: AbortSignal,
  ): Promise<Blob>;
  fetchProjectLabels(projectId: number): Promise<IssueLabel[]>;
  postIssueNote(projectId: number, iid: number, body: string): Promise<IssueDetail>;
  /** The page of notes before `cursor`, a `notes_cursor` from a detail or an earlier page. */
  fetchIssueNotesBefore(
    projectId: number,
    iid: number,
    cursor: string,
    signal?: AbortSignal,
  ): Promise<IssueNotesPage>;
  /** `discussionId` is the `discussion_id` of any note in the thread. */
  replyToIssueNote(
    projectId: number,
    iid: number,
    discussionId: string,
    body: string,
  ): Promise<IssueDetail>;
  updateIssueNote(projectId: number, iid: number, noteId: number, body: string): Promise<IssueDetail>;
  deleteIssueNote(projectId: number, iid: number, noteId: number): Promise<IssueDetail>;
  /** Toggles the connected user's `name` emoji (a GitLab emoji name) on the issue or one of its notes. */
  toggleReaction(projectId: number, iid: number, target: ReactionTarget, name: string): Promise<IssueDetail>;
  updateIssueLabels(
    projectId: number,
    iid: number,
    add: string[],
    remove: string[],
  ): Promise<IssueDetail>;
  /** The issue editors below exist on the Node server and its hosts only; other servers reject them. */
  fetchIssueEditState(projectId: number, iid: number): Promise<IssueEditState>;
  fetchProjectMembers(projectId: number, query: string): Promise<IssueMember[]>;
  fetchProjectMilestones(projectId: number): Promise<IssueMilestone[]>;
  fetchIssueTemplates(projectId: number): Promise<IssueTemplateRef[]>;
  fetchIssueTemplate(projectId: number, key: string): Promise<{ content: string }>;
  /** Creates an issue with the user's token; the Node server and its hosts only. */
  createIssue(projectId: number, fields: NewIssueFields): Promise<CreatedIssue>;
  fetchProjectMergeRequests(projectId: number, query: string): Promise<MergeRequestSuggestion[]>;
  fetchGroupEpics(projectId: number, query: string): Promise<EpicSuggestions>;
  /** The user the token belongs to; always read with the user's own token, never a shared one. */
  fetchMe(): Promise<GitLabUser>;
  /** The user's pending to-dos; always read with the user's own token, never a shared one. */
  fetchTodos(): Promise<MyTodoList>;
  markTodoDone(id: number): Promise<{ ok: boolean }>;
  previewIssueMarkdown(projectId: number, text: string): Promise<{ html: string }>;
  /**
   * The writes below that take `expected` check the one field against GitLab
   * first and fail with an `ApiError` 409 carrying `conflict`; `undefined`
   * skips the check, `null` is a real "none".
   */
  updateIssueAssignees(
    projectId: number,
    iid: number,
    assigneeIds: number[],
    expected?: number[],
  ): Promise<IssueDetail>;
  updateIssueMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: number | null,
  ): Promise<IssueDetail>;
  updateIssueState(projectId: number, iid: number, stateEvent: "close" | "reopen"): Promise<IssueDetail>;
  updateIssueDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: string | null,
  ): Promise<IssueDetail>;
  updateIssueTitle(projectId: number, iid: number, title: string, expected?: string): Promise<IssueDetail>;
  updateIssueWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: number | null,
  ): Promise<IssueDetail>;
  addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: LinkType,
  ): Promise<IssueDetail>;
  removeIssueLink(projectId: number, iid: number, issueLinkId: number): Promise<IssueDetail>;
  /** Child items are same-project issues, named by IID. */
  addChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail>;
  createChildTask(projectId: number, iid: number, title: string): Promise<IssueDetail>;
  removeChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail>;
  updateIssueDescription(
    projectId: number,
    iid: number,
    description: string,
    updatedAt: string,
  ): Promise<IssueDetail>;
  syncProject(projectId: number): Promise<ProjectSyncResponse>;
  /** Only transports whose host pushes events implement this. */
  subscribeHostEvents?(handler: (event: InsightsHostEvent) => void): () => void;
}

/** A failed field validator prefixes its message with "Value error, "; the UI shows the bare message. */
const VALIDATION_PREFIX = /^Value error, /;

/** The `ApiError` for a failed response: the `detail` as a string, a validation list, or `{message, problems}`. */
async function apiErrorFrom(response: Response): Promise<ApiError> {
  let message = `Request failed (${response.status})`;
  let problems: RuleProblem[] = [];
  let conflict: IssueConflict | undefined;
  try {
    const body = (await response.json()) as {
      detail?:
        | string
        | { msg?: unknown }[]
        | { message?: string; problems?: RuleProblem[]; conflict?: unknown };
    };
    if (typeof body.detail === "string" && body.detail) {
      message = body.detail;
    } else if (Array.isArray(body.detail)) {
      const msg = (body.detail[0] as { msg?: unknown } | undefined)?.msg;
      if (typeof msg === "string" && msg) message = msg.replace(VALIDATION_PREFIX, "");
    } else if (body.detail && typeof body.detail === "object") {
      if (body.detail.message) message = body.detail.message;
      if (Array.isArray(body.detail.problems)) problems = body.detail.problems;
      conflict = parseIssueConflict(body.detail.conflict);
    }
  } catch {
    // ignore non-json error body
  }
  return new ApiError(message, response.status, problems, conflict);
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) throw await apiErrorFrom(response);
  return (await response.json()) as T;
}

function gitLabHeaders(token: string | null = getGitLabToken()): Record<string, string> {
  return token ? { "X-GitLab-Token": token } : {};
}

function issuePath(projectId: number, iid: number): string {
  return `/api/gitlab/projects/${projectId}/issues/${iid}`;
}

function rulePath(name: string): string {
  return `/api/admin/rules/${encodeURIComponent(name)}`;
}

export class HttpTransport implements InsightsTransport {
  private readonly baseUrl: string;

  constructor(baseUrl = "") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private request<T>(path: string, init?: RequestInit): Promise<T> {
    return requestJson<T>(`${this.baseUrl}${path}`, init);
  }

  fetchDashboard(): Promise<DashboardPayload> {
    return this.request<DashboardPayload>("/api/dashboard");
  }

  fetchSyncSchedulerStatus(): Promise<SyncSchedulerStatus> {
    return this.request<SyncSchedulerStatus>("/api/sync/status");
  }

  searchIssueText(query: string): Promise<IssueTextSearchResponse> {
    return this.request<IssueTextSearchResponse>(`/api/dashboard/search?q=${encodeURIComponent(query)}`);
  }

  searchIssueTextIds(query: string): Promise<IssueTextIdsResponse> {
    return this.request<IssueTextIdsResponse>(`/api/dashboard/search?q=${encodeURIComponent(query)}&snippets=false`);
  }

  fetchIssueTextSnippets(query: string, ids: number[]): Promise<IssueTextSnippetsResponse> {
    return this.request<IssueTextSnippetsResponse>(
      `/api/dashboard/search/snippets?q=${encodeURIComponent(query)}&ids=${ids.join(",")}`,
    );
  }

  fetchAdminStatus(): Promise<AdminStatusResponse> {
    return this.request<AdminStatusResponse>("/api/admin/status");
  }

  adminLogin(password: string): Promise<AdminStatusResponse> {
    return this.request<AdminStatusResponse>("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
  }

  adminLogout(): Promise<AdminStatusResponse> {
    return this.request<AdminStatusResponse>("/api/admin/logout", { method: "POST" });
  }

  runCollector(): Promise<AdminJobResponse> {
    return this.request<AdminJobResponse>("/api/admin/run/collector", { method: "POST" });
  }

  runProcessor(): Promise<AdminJobResponse> {
    return this.request<AdminJobResponse>("/api/admin/run/processor", { method: "POST" });
  }

  clearDashboardCache(): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>("/api/admin/clear-cache", { method: "POST" });
  }

  fetchRules(): Promise<RuleSetsResponse> {
    return this.request<RuleSetsResponse>("/api/rules");
  }

  saveRuleSet(name: string, revision: string, rule: RuleSetBody): Promise<RuleSaveResponse> {
    return this.request<RuleSaveResponse>(rulePath(name), {
      method: "PUT",
      body: JSON.stringify({ revision, rule }),
    });
  }

  previewRuleSet(
    name: string,
    rule: RuleSetBody,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse> {
    return this.request<RulePreviewResponse>(`${rulePath(name)}/preview`, {
      method: "POST",
      body: JSON.stringify({ rule }),
      signal,
    });
  }

  createRuleSet(rule: RuleSetBody): Promise<RuleSaveResponse> {
    return this.request<RuleSaveResponse>("/api/admin/rules", {
      method: "POST",
      body: JSON.stringify({ rule }),
    });
  }

  deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResponse> {
    return this.request<RuleDeleteResponse>(
      `${rulePath(name)}?revision=${encodeURIComponent(revision)}`,
      { method: "DELETE" },
    );
  }

  fetchRuleVersions(name: string): Promise<RuleVersionsResponse> {
    return this.request<RuleVersionsResponse>(`${rulePath(name)}/versions`);
  }

  fetchRuleVersion(name: string, id: string): Promise<RuleVersionResponse> {
    return this.request<RuleVersionResponse>(
      `${rulePath(name)}/versions/${encodeURIComponent(id)}`,
    );
  }

  fetchRuleText(name: string): Promise<RuleTextResponse> {
    return this.request<RuleTextResponse>(`/api/rules/${encodeURIComponent(name)}/text`);
  }

  saveRuleText(name: string, revision: string, text: string): Promise<RuleSaveResponse> {
    return this.request<RuleSaveResponse>(`${rulePath(name)}/text`, {
      method: "PUT",
      body: JSON.stringify({ revision, text }),
    });
  }

  importRuleText(name: string, text: string): Promise<RuleSaveResponse> {
    return this.request<RuleSaveResponse>(`${rulePath(name)}/import`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  previewRuleImport(
    name: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse> {
    return this.request<RulePreviewResponse>(`${rulePath(name)}/import/preview`, {
      method: "POST",
      body: JSON.stringify({ text }),
      signal,
    });
  }

  fetchGitLabUser(token?: string | null): Promise<GitLabAccount> {
    return this.request<GitLabAccount>("/api/gitlab/user", {
      headers: token ? gitLabHeaders(token) : {},
    });
  }

  fetchIssueDetail(projectId: number, iid: number, signal?: AbortSignal): Promise<IssueDetail> {
    return this.request<IssueDetail>(issuePath(projectId, iid), {
      headers: gitLabHeaders(),
      signal,
    });
  }

  async fetchIssueUpload(
    projectId: number,
    secret: string,
    filename: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await fetch(
      `${this.baseUrl}/api/gitlab/projects/${projectId}/uploads/${secret}/${encodeURIComponent(filename)}`,
      { headers: gitLabHeaders(), signal },
    );
    if (!response.ok) throw await apiErrorFrom(response);
    return response.blob();
  }

  fetchProjectLabels(projectId: number): Promise<IssueLabel[]> {
    return this.request<IssueLabel[]>(`/api/gitlab/projects/${projectId}/labels`, {
      headers: gitLabHeaders(),
    });
  }

  postIssueNote(projectId: number, iid: number, body: string): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/notes`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify({ body }),
    });
  }

  fetchIssueNotesBefore(
    projectId: number,
    iid: number,
    cursor: string,
    signal?: AbortSignal,
  ): Promise<IssueNotesPage> {
    return this.request<IssueNotesPage>(
      `${issuePath(projectId, iid)}/notes?before=${encodeURIComponent(cursor)}`,
      { headers: gitLabHeaders(), signal },
    );
  }

  replyToIssueNote(
    projectId: number,
    iid: number,
    discussionId: string,
    body: string,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(
      `${issuePath(projectId, iid)}/discussions/${encodeURIComponent(discussionId)}/notes`,
      { method: "POST", headers: gitLabHeaders(), body: JSON.stringify({ body }) },
    );
  }

  updateIssueNote(projectId: number, iid: number, noteId: number, body: string): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/notes/${noteId}`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ body }),
    });
  }

  deleteIssueNote(projectId: number, iid: number, noteId: number): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/notes/${noteId}`, {
      method: "DELETE",
      headers: gitLabHeaders(),
    });
  }

  toggleReaction(projectId: number, iid: number, target: ReactionTarget, name: string): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/reactions`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify(target.kind === "note" ? { name, note_id: target.note_id } : { name }),
    });
  }

  updateIssueLabels(
    projectId: number,
    iid: number,
    add: string[],
    remove: string[],
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/labels`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ add, remove }),
    });
  }

  fetchIssueEditState(projectId: number, iid: number): Promise<IssueEditState> {
    return this.request<IssueEditState>(`${issuePath(projectId, iid)}/edit`, {
      headers: gitLabHeaders(),
    });
  }

  fetchProjectMembers(projectId: number, query: string): Promise<IssueMember[]> {
    return this.request<IssueMember[]>(
      `/api/gitlab/projects/${projectId}/members?query=${encodeURIComponent(query)}`,
      { headers: gitLabHeaders() },
    );
  }

  fetchProjectMilestones(projectId: number): Promise<IssueMilestone[]> {
    return this.request<IssueMilestone[]>(`/api/gitlab/projects/${projectId}/milestones`, {
      headers: gitLabHeaders(),
    });
  }

  fetchIssueTemplates(projectId: number): Promise<IssueTemplateRef[]> {
    return this.request<IssueTemplateRef[]>(`/api/gitlab/projects/${projectId}/templates/issues`, {
      headers: gitLabHeaders(),
    });
  }

  fetchIssueTemplate(projectId: number, key: string): Promise<{ content: string }> {
    return this.request<{ content: string }>(
      `/api/gitlab/projects/${projectId}/templates/issues/${encodeURIComponent(key)}`,
      { headers: gitLabHeaders() },
    );
  }

  createIssue(projectId: number, fields: NewIssueFields): Promise<CreatedIssue> {
    return this.request<CreatedIssue>(`/api/gitlab/projects/${projectId}/issues`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify(fields),
    });
  }

  fetchProjectMergeRequests(projectId: number, query: string): Promise<MergeRequestSuggestion[]> {
    return this.request<MergeRequestSuggestion[]>(
      `/api/gitlab/projects/${projectId}/merge-requests?query=${encodeURIComponent(query)}`,
      { headers: gitLabHeaders() },
    );
  }

  fetchGroupEpics(projectId: number, query: string): Promise<EpicSuggestions> {
    return this.request<EpicSuggestions>(
      `/api/gitlab/projects/${projectId}/epics?query=${encodeURIComponent(query)}`,
      { headers: gitLabHeaders() },
    );
  }

  fetchMe(): Promise<GitLabUser> {
    return this.request<GitLabUser>("/api/gitlab/me", { headers: gitLabHeaders() });
  }

  fetchTodos(): Promise<MyTodoList> {
    return this.request<MyTodoList>("/api/gitlab/todos", { headers: gitLabHeaders() });
  }

  markTodoDone(id: number): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/gitlab/todos/${id}/done`, {
      method: "POST",
      headers: gitLabHeaders(),
    });
  }

  previewIssueMarkdown(projectId: number, text: string): Promise<{ html: string }> {
    return this.request<{ html: string }>(`/api/gitlab/projects/${projectId}/markdown`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify({ text }),
    });
  }

  updateIssueAssignees(
    projectId: number,
    iid: number,
    assigneeIds: number[],
    expected?: number[],
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/assignees`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ assignee_ids: assigneeIds, expected_assignee_ids: expected }),
    });
  }

  updateIssueMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: number | null,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/milestone`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ milestone_id: milestoneId, expected_milestone_id: expected }),
    });
  }

  updateIssueState(
    projectId: number,
    iid: number,
    stateEvent: "close" | "reopen",
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/state`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ state_event: stateEvent }),
    });
  }

  updateIssueDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: string | null,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/due-date`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ due_date: dueDate, expected_due_date: expected }),
    });
  }

  updateIssueTitle(projectId: number, iid: number, title: string, expected?: string): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/title`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ title, expected_title: expected }),
    });
  }

  updateIssueWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: number | null,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/weight`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ weight, expected_weight: expected }),
    });
  }

  addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: LinkType,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/links`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify({
        target_project_id: targetProjectId,
        target_issue_iid: targetIid,
        link_type: linkType,
      }),
    });
  }

  removeIssueLink(projectId: number, iid: number, issueLinkId: number): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/links/${issueLinkId}`, {
      method: "DELETE",
      headers: gitLabHeaders(),
    });
  }

  addChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/children`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify({ child_iid: childIid }),
    });
  }

  createChildTask(projectId: number, iid: number, title: string): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/children/new`, {
      method: "POST",
      headers: gitLabHeaders(),
      body: JSON.stringify({ title }),
    });
  }

  removeChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/children/${childIid}`, {
      method: "DELETE",
      headers: gitLabHeaders(),
    });
  }

  updateIssueDescription(
    projectId: number,
    iid: number,
    description: string,
    updatedAt: string,
  ): Promise<IssueDetail> {
    return this.request<IssueDetail>(`${issuePath(projectId, iid)}/description`, {
      method: "PUT",
      headers: gitLabHeaders(),
      body: JSON.stringify({ description, updated_at: updatedAt }),
    });
  }

  syncProject(projectId: number): Promise<ProjectSyncResponse> {
    return this.request<ProjectSyncResponse>(`/api/gitlab/projects/${projectId}/sync`, {
      method: "POST",
      headers: gitLabHeaders(),
    });
  }
}
