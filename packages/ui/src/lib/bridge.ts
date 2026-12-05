import { getGitLabToken } from "./gitlabToken";
import { ApiError, parseIssueConflict, type InsightsHostEvent, type InsightsTransport } from "./transport";

export type { InsightsHostEvent };
import type { DiscoveredProject, InsightsHost, Profile } from "./host";
import type {
  AdminJobResponse,
  AdminStatusResponse,
  CreatedIssue,
  DashboardPayload,
  EpicSuggestions,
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
  ProjectSyncResponse,
  ReactionTarget,
  RuleDeleteResponse,
  RulePreviewResponse,
  RuleProblem,
  RuleSaveResponse,
  RuleSetBody,
  RuleSetsResponse,
  RuleTextResponse,
  RuleVersionResponse,
  RuleVersionsResponse,
  SyncSchedulerStatus,
} from "./types";

/** The `expected` value of an issue write on the wire: wrapped so "none" (`null`) differs from "not sent". */
interface Expected<T> {
  value: T;
}

function expectedArg<T>(expected: T | undefined): Expected<T> | null {
  return expected === undefined ? null : { value: expected };
}

/** Webview to host request. `method` is an InsightsTransport method or a `host.*` method. */
export interface InsightsRpcRequest {
  kind: "insights-rpc";
  id: number;
  method: string;
  params: unknown[];
}

export interface InsightsRpcErrorBody {
  message: string;
  status: number;
  problems?: RuleProblem[];
  conflict?: IssueConflict;
}

export type InsightsRpcResponse =
  | { kind: "insights-rpc-result"; id: number; ok: true; result: unknown }
  | { kind: "insights-rpc-result"; id: number; ok: false; error: InsightsRpcErrorBody };

/** Binary results (issue uploads) cross the bridge as base64. */
export interface BinaryPayload {
  base64: string;
  contentType: string;
}

/** Host to webview push message. */
export interface InsightsEventMessage {
  kind: "insights-event";
  event: InsightsHostEvent;
}

export type InsightsBridgeMessage = InsightsRpcRequest | InsightsRpcResponse | InsightsEventMessage;

/** The calls that reach GitLab with the user's token. */
type GitLabCalls =
  | "fetchGitLabUser"
  | "fetchIssueDetail"
  | "fetchIssueUpload"
  | "fetchProjectLabels"
  | "postIssueNote"
  | "fetchIssueNotesBefore"
  | "replyToIssueNote"
  | "updateIssueNote"
  | "deleteIssueNote"
  | "toggleReaction"
  | "updateIssueLabels"
  | "fetchIssueEditState"
  | "fetchProjectMembers"
  | "fetchProjectMilestones"
  | "fetchIssueTemplates"
  | "fetchIssueTemplate"
  | "createIssue"
  | "fetchProjectMergeRequests"
  | "fetchGroupEpics"
  | "fetchMe"
  | "fetchTodos"
  | "markTodoDone"
  | "previewIssueMarkdown"
  | "updateIssueAssignees"
  | "updateIssueMilestone"
  | "updateIssueState"
  | "updateIssueDueDate"
  | "updateIssueTitle"
  | "updateIssueWeight"
  | "addIssueLink"
  | "removeIssueLink"
  | "addChildItem"
  | "createChildTask"
  | "removeChildItem"
  | "updateIssueDescription"
  | "syncProject";

/**
 * Host-side handlers for the transport methods. The transport appends the
 * webview's GitLab token as the last argument of each GitLab call (the host
 * falls back to the profile's token when it is empty), and uploads are
 * returned as BinaryPayload.
 */
export type InsightsTransportHandlers = Omit<InsightsTransport, GitLabCalls | "subscribeHostEvents"> & {
  fetchGitLabUser(userToken?: string | null): Promise<GitLabAccount>;
  fetchIssueDetail(projectId: number, iid: number, userToken?: string | null): Promise<IssueDetail>;
  fetchIssueUpload(
    projectId: number,
    secret: string,
    filename: string,
    userToken?: string | null,
  ): Promise<BinaryPayload>;
  fetchProjectLabels(projectId: number, userToken?: string | null): Promise<IssueLabel[]>;
  postIssueNote(
    projectId: number,
    iid: number,
    body: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  fetchIssueNotesBefore(
    projectId: number,
    iid: number,
    cursor: string,
    userToken?: string | null,
  ): Promise<IssueNotesPage>;
  replyToIssueNote(
    projectId: number,
    iid: number,
    discussionId: string,
    body: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueNote(
    projectId: number,
    iid: number,
    noteId: number,
    body: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  deleteIssueNote(
    projectId: number,
    iid: number,
    noteId: number,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  toggleReaction(
    projectId: number,
    iid: number,
    target: ReactionTarget,
    name: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueLabels(
    projectId: number,
    iid: number,
    add: string[],
    remove: string[],
    userToken?: string | null,
  ): Promise<IssueDetail>;
  fetchIssueEditState(
    projectId: number,
    iid: number,
    userToken?: string | null,
  ): Promise<IssueEditState>;
  fetchProjectMembers(
    projectId: number,
    query: string,
    userToken?: string | null,
  ): Promise<IssueMember[]>;
  fetchProjectMilestones(projectId: number, userToken?: string | null): Promise<IssueMilestone[]>;
  fetchIssueTemplates(projectId: number, userToken?: string | null): Promise<IssueTemplateRef[]>;
  fetchIssueTemplate(
    projectId: number,
    key: string,
    userToken?: string | null,
  ): Promise<{ content: string }>;
  createIssue(
    projectId: number,
    fields: NewIssueFields,
    userToken?: string | null,
  ): Promise<CreatedIssue>;
  fetchProjectMergeRequests(
    projectId: number,
    query: string,
    userToken?: string | null,
  ): Promise<MergeRequestSuggestion[]>;
  fetchGroupEpics(projectId: number, query: string, userToken?: string | null): Promise<EpicSuggestions>;
  fetchMe(userToken?: string | null): Promise<GitLabUser>;
  fetchTodos(userToken?: string | null): Promise<MyTodoList>;
  markTodoDone(id: number, userToken?: string | null): Promise<{ ok: boolean }>;
  previewIssueMarkdown(
    projectId: number,
    text: string,
    userToken?: string | null,
  ): Promise<{ html: string }>;
  updateIssueAssignees(
    projectId: number,
    iid: number,
    assigneeIds: number[],
    expected?: Expected<number[]> | null,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: Expected<number | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueState(
    projectId: number,
    iid: number,
    stateEvent: "close" | "reopen",
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: Expected<string | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueTitle(
    projectId: number,
    iid: number,
    title: string,
    expected?: Expected<string> | null,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: Expected<number | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: LinkType,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  removeIssueLink(
    projectId: number,
    iid: number,
    issueLinkId: number,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  addChildItem(
    projectId: number,
    iid: number,
    childIid: number,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  createChildTask(
    projectId: number,
    iid: number,
    title: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  removeChildItem(
    projectId: number,
    iid: number,
    childIid: number,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  updateIssueDescription(
    projectId: number,
    iid: number,
    description: string,
    updatedAt: string,
    userToken?: string | null,
  ): Promise<IssueDetail>;
  syncProject(projectId: number, userToken?: string | null): Promise<ProjectSyncResponse>;
};

/** Host-side handlers for the `host.*` methods, without the prefix. */
export interface InsightsHostHandlers {
  listProfiles(): Promise<Profile[]>;
  saveProfile(profile: Profile, token?: string, writeToken?: string | null): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  activeProfileId(): Promise<string | null>;
  switchProfile(id: string): Promise<void>;
  validateGitLab(baseUrl: string, token: string): Promise<GitLabAccount>;
  discoverProjects(baseUrl: string, token: string, search: string): Promise<DiscoveredProject[]>;
  createBranch?(projectId: number, iid: number, title: string): Promise<string>;
  saveTextFile?(fileName: string, text: string): Promise<boolean>;
  openExternal?(url: string): Promise<void>;
}

type RpcHandlerMap = Record<string, (...params: never[]) => Promise<unknown>>;

/**
 * Host-side dispatcher: runs the request against `handlers` and builds the
 * response message, turning thrown errors into the wire error shape.
 */
export async function handleRpcRequest(
  handlers: RpcHandlerMap,
  request: InsightsRpcRequest,
): Promise<InsightsRpcResponse> {
  try {
    if (!Object.hasOwn(handlers, request.method)) {
      throw new ApiError(`Unknown method ${request.method}`, 404);
    }
    const handler = handlers[request.method] as (...params: unknown[]) => Promise<unknown>;
    const result = await handler(...request.params);
    return { kind: "insights-rpc-result", id: request.id, ok: true, result };
  } catch (err) {
    const error: InsightsRpcErrorBody =
      err instanceof ApiError
        ? { message: err.message, status: err.status, problems: err.problems, conflict: err.conflict }
        : { message: err instanceof Error ? err.message : "Request failed", status: 500 };
    return { kind: "insights-rpc-result", id: request.id, ok: false, error };
  }
}

export function binaryToBlob(payload: BinaryPayload): Blob {
  const raw = atob(payload.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: payload.contentType });
}

function abortError(): DOMException {
  return new DOMException("The request was aborted.", "AbortError");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export interface BridgeRpcOptions {
  /** Per-call timeout; a call without a reply rejects with ApiError 504. Default 60 s, 0 disables. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/** Request/response correlation and event fan-out over a message channel. */
export class BridgeRpc {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: InsightsHostEvent) => void>();
  private readonly timeoutMs: number;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly post: (message: InsightsRpcRequest) => void,
    onMessage: (handler: (message: unknown) => void) => () => void,
    options: BridgeRpcOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.unsubscribe = onMessage((message) => this.handle(message));
  }

  call<T>(method: string, params: unknown[] = [], signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        settle();
        reject(abortError());
      };
      this.pending.set(id, {
        resolve: (value) => {
          settle();
          resolve(value as T);
        },
        reject: (reason) => {
          settle();
          reject(reason);
        },
      });
      if (this.timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          settle();
          reject(new ApiError(`The host did not answer ${method} in time.`, 504));
        }, this.timeoutMs);
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.post({ kind: "insights-rpc", id, method, params });
      } catch (err) {
        settle();
        reject(err);
      }
    });
  }

  subscribe(handler: (event: InsightsHostEvent) => void): () => void {
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }

  /** Stop listening and fail every call still waiting for a reply. */
  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
    for (const entry of [...this.pending.values()]) {
      entry.reject(new ApiError("The host connection was closed.", 503));
    }
  }

  private handle(message: unknown): void {
    if (!isRecord(message)) return;
    if (message.kind === "insights-event" && isRecord(message.event)) {
      for (const listener of this.listeners) listener(message.event as InsightsHostEvent);
      return;
    }
    if (message.kind !== "insights-rpc-result" || typeof message.id !== "number") return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    if (message.ok === true) {
      entry.resolve(message.result);
      return;
    }
    const error = isRecord(message.error) ? (message.error as unknown as InsightsRpcErrorBody) : null;
    entry.reject(
      new ApiError(
        error?.message ?? "Request failed",
        error?.status ?? 500,
        error?.problems ?? [],
        parseIssueConflict(error?.conflict),
      ),
    );
  }
}

export class VsCodeBridgeTransport implements InsightsTransport {
  readonly rpc: BridgeRpc;

  constructor(
    post: (message: InsightsRpcRequest) => void,
    onMessage: (handler: (message: unknown) => void) => () => void,
    options?: BridgeRpcOptions,
  ) {
    this.rpc = new BridgeRpc(post, onMessage, options);
  }

  dispose(): void {
    this.rpc.dispose();
  }

  subscribeHostEvents(handler: (event: InsightsHostEvent) => void): () => void {
    return this.rpc.subscribe(handler);
  }

  fetchDashboard(): Promise<DashboardPayload> {
    return this.rpc.call("fetchDashboard");
  }

  fetchSyncSchedulerStatus(): Promise<SyncSchedulerStatus> {
    return this.rpc.call("fetchSyncSchedulerStatus");
  }

  searchIssueText(query: string): Promise<IssueTextSearchResponse> {
    return this.rpc.call("searchIssueText", [query]);
  }

  searchIssueTextIds(query: string): Promise<IssueTextIdsResponse> {
    return this.rpc.call("searchIssueTextIds", [query]);
  }

  fetchIssueTextSnippets(query: string, ids: number[]): Promise<IssueTextSnippetsResponse> {
    return this.rpc.call("fetchIssueTextSnippets", [query, ids]);
  }

  fetchAdminStatus(): Promise<AdminStatusResponse> {
    return this.rpc.call("fetchAdminStatus");
  }

  adminLogin(password: string): Promise<AdminStatusResponse> {
    return this.rpc.call("adminLogin", [password]);
  }

  adminLogout(): Promise<AdminStatusResponse> {
    return this.rpc.call("adminLogout");
  }

  runCollector(): Promise<AdminJobResponse> {
    return this.rpc.call("runCollector");
  }

  runProcessor(): Promise<AdminJobResponse> {
    return this.rpc.call("runProcessor");
  }

  clearDashboardCache(): Promise<{ ok: boolean }> {
    return this.rpc.call("clearDashboardCache");
  }

  fetchRules(): Promise<RuleSetsResponse> {
    return this.rpc.call("fetchRules");
  }

  saveRuleSet(name: string, revision: string, rule: RuleSetBody): Promise<RuleSaveResponse> {
    return this.rpc.call("saveRuleSet", [name, revision, rule]);
  }

  previewRuleSet(
    name: string,
    rule: RuleSetBody,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse> {
    return this.rpc.call("previewRuleSet", [name, rule], signal);
  }

  createRuleSet(rule: RuleSetBody): Promise<RuleSaveResponse> {
    return this.rpc.call("createRuleSet", [rule]);
  }

  deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResponse> {
    return this.rpc.call("deleteRuleSet", [name, revision]);
  }

  fetchRuleVersions(name: string): Promise<RuleVersionsResponse> {
    return this.rpc.call("fetchRuleVersions", [name]);
  }

  fetchRuleVersion(name: string, id: string): Promise<RuleVersionResponse> {
    return this.rpc.call("fetchRuleVersion", [name, id]);
  }

  fetchRuleText(name: string): Promise<RuleTextResponse> {
    return this.rpc.call("fetchRuleText", [name]);
  }

  saveRuleText(name: string, revision: string, text: string): Promise<RuleSaveResponse> {
    return this.rpc.call("saveRuleText", [name, revision, text]);
  }

  importRuleText(name: string, text: string): Promise<RuleSaveResponse> {
    return this.rpc.call("importRuleText", [name, text]);
  }

  previewRuleImport(
    name: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<RulePreviewResponse> {
    return this.rpc.call("previewRuleImport", [name, text], signal);
  }

  fetchGitLabUser(token?: string | null): Promise<GitLabAccount> {
    return this.rpc.call("fetchGitLabUser", [token ?? getGitLabToken()]);
  }

  fetchIssueDetail(projectId: number, iid: number, signal?: AbortSignal): Promise<IssueDetail> {
    return this.rpc.call("fetchIssueDetail", [projectId, iid, getGitLabToken()], signal);
  }

  async fetchIssueUpload(
    projectId: number,
    secret: string,
    filename: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const payload = await this.rpc.call<BinaryPayload>(
      "fetchIssueUpload",
      [projectId, secret, filename, getGitLabToken()],
      signal,
    );
    return binaryToBlob(payload);
  }

  fetchProjectLabels(projectId: number): Promise<IssueLabel[]> {
    return this.rpc.call("fetchProjectLabels", [projectId, getGitLabToken()]);
  }

  postIssueNote(projectId: number, iid: number, body: string): Promise<IssueDetail> {
    return this.rpc.call("postIssueNote", [projectId, iid, body, getGitLabToken()]);
  }

  fetchIssueNotesBefore(
    projectId: number,
    iid: number,
    cursor: string,
    signal?: AbortSignal,
  ): Promise<IssueNotesPage> {
    return this.rpc.call("fetchIssueNotesBefore", [projectId, iid, cursor, getGitLabToken()], signal);
  }

  replyToIssueNote(
    projectId: number,
    iid: number,
    discussionId: string,
    body: string,
  ): Promise<IssueDetail> {
    return this.rpc.call("replyToIssueNote", [projectId, iid, discussionId, body, getGitLabToken()]);
  }

  updateIssueNote(projectId: number, iid: number, noteId: number, body: string): Promise<IssueDetail> {
    return this.rpc.call("updateIssueNote", [projectId, iid, noteId, body, getGitLabToken()]);
  }

  deleteIssueNote(projectId: number, iid: number, noteId: number): Promise<IssueDetail> {
    return this.rpc.call("deleteIssueNote", [projectId, iid, noteId, getGitLabToken()]);
  }

  toggleReaction(projectId: number, iid: number, target: ReactionTarget, name: string): Promise<IssueDetail> {
    return this.rpc.call("toggleReaction", [projectId, iid, target, name, getGitLabToken()]);
  }

  updateIssueLabels(
    projectId: number,
    iid: number,
    add: string[],
    remove: string[],
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueLabels", [projectId, iid, add, remove, getGitLabToken()]);
  }

  fetchIssueEditState(projectId: number, iid: number): Promise<IssueEditState> {
    return this.rpc.call("fetchIssueEditState", [projectId, iid, getGitLabToken()]);
  }

  fetchProjectMembers(projectId: number, query: string): Promise<IssueMember[]> {
    return this.rpc.call("fetchProjectMembers", [projectId, query, getGitLabToken()]);
  }

  fetchProjectMilestones(projectId: number): Promise<IssueMilestone[]> {
    return this.rpc.call("fetchProjectMilestones", [projectId, getGitLabToken()]);
  }

  fetchIssueTemplates(projectId: number): Promise<IssueTemplateRef[]> {
    return this.rpc.call("fetchIssueTemplates", [projectId, getGitLabToken()]);
  }

  fetchIssueTemplate(projectId: number, key: string): Promise<{ content: string }> {
    return this.rpc.call("fetchIssueTemplate", [projectId, key, getGitLabToken()]);
  }

  createIssue(projectId: number, fields: NewIssueFields): Promise<CreatedIssue> {
    return this.rpc.call("createIssue", [projectId, fields, getGitLabToken()]);
  }

  fetchProjectMergeRequests(projectId: number, query: string): Promise<MergeRequestSuggestion[]> {
    return this.rpc.call("fetchProjectMergeRequests", [projectId, query, getGitLabToken()]);
  }

  fetchMe(): Promise<GitLabUser> {
    return this.rpc.call("fetchMe", [getGitLabToken()]);
  }

  fetchTodos(): Promise<MyTodoList> {
    return this.rpc.call("fetchTodos", [getGitLabToken()]);
  }

  markTodoDone(id: number): Promise<{ ok: boolean }> {
    return this.rpc.call("markTodoDone", [id, getGitLabToken()]);
  }

  fetchGroupEpics(projectId: number, query: string): Promise<EpicSuggestions> {
    return this.rpc.call("fetchGroupEpics", [projectId, query, getGitLabToken()]);
  }

  previewIssueMarkdown(projectId: number, text: string): Promise<{ html: string }> {
    return this.rpc.call("previewIssueMarkdown", [projectId, text, getGitLabToken()]);
  }

  updateIssueAssignees(
    projectId: number,
    iid: number,
    assigneeIds: number[],
    expected?: number[],
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueAssignees", [
      projectId,
      iid,
      assigneeIds,
      expectedArg(expected),
      getGitLabToken(),
    ]);
  }

  updateIssueMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: number | null,
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueMilestone", [
      projectId,
      iid,
      milestoneId,
      expectedArg(expected),
      getGitLabToken(),
    ]);
  }

  updateIssueState(
    projectId: number,
    iid: number,
    stateEvent: "close" | "reopen",
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueState", [projectId, iid, stateEvent, getGitLabToken()]);
  }

  updateIssueDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: string | null,
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueDueDate", [
      projectId,
      iid,
      dueDate,
      expectedArg(expected),
      getGitLabToken(),
    ]);
  }

  updateIssueTitle(projectId: number, iid: number, title: string, expected?: string): Promise<IssueDetail> {
    return this.rpc.call("updateIssueTitle", [
      projectId,
      iid,
      title,
      expectedArg(expected),
      getGitLabToken(),
    ]);
  }

  updateIssueWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: number | null,
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueWeight", [
      projectId,
      iid,
      weight,
      expectedArg(expected),
      getGitLabToken(),
    ]);
  }

  addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: LinkType,
  ): Promise<IssueDetail> {
    return this.rpc.call("addIssueLink", [
      projectId,
      iid,
      targetProjectId,
      targetIid,
      linkType,
      getGitLabToken(),
    ]);
  }

  removeIssueLink(projectId: number, iid: number, issueLinkId: number): Promise<IssueDetail> {
    return this.rpc.call("removeIssueLink", [projectId, iid, issueLinkId, getGitLabToken()]);
  }

  addChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail> {
    return this.rpc.call("addChildItem", [projectId, iid, childIid, getGitLabToken()]);
  }

  createChildTask(projectId: number, iid: number, title: string): Promise<IssueDetail> {
    return this.rpc.call("createChildTask", [projectId, iid, title, getGitLabToken()]);
  }

  removeChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail> {
    return this.rpc.call("removeChildItem", [projectId, iid, childIid, getGitLabToken()]);
  }

  updateIssueDescription(
    projectId: number,
    iid: number,
    description: string,
    updatedAt: string,
  ): Promise<IssueDetail> {
    return this.rpc.call("updateIssueDescription", [
      projectId,
      iid,
      description,
      updatedAt,
      getGitLabToken(),
    ]);
  }

  syncProject(projectId: number): Promise<ProjectSyncResponse> {
    return this.rpc.call("syncProject", [projectId, getGitLabToken()]);
  }
}

/** An InsightsHost whose operations run in the extension host or desktop shell (`host.*` methods). */
export function createBridgeHost(
  rpc: BridgeRpc,
  options: { kind: InsightsHost["kind"]; createBranch?: boolean; saveTextFile?: boolean; openExternal?: boolean },
): InsightsHost {
  return {
    kind: options.kind,
    listProfiles: () => rpc.call("host.listProfiles"),
    // Sent only when set: a missing third parameter means "keep", which `undefined` in a JSON message would turn into null ("remove").
    saveProfile: (profile, token, writeToken) =>
      rpc.call(
        "host.saveProfile",
        writeToken === undefined ? [profile, token ?? null] : [profile, token ?? null, writeToken],
      ),
    deleteProfile: (id) => rpc.call("host.deleteProfile", [id]),
    activeProfileId: () => rpc.call("host.activeProfileId"),
    switchProfile: (id) => rpc.call("host.switchProfile", [id]),
    validateGitLab: (baseUrl, token) => rpc.call("host.validateGitLab", [baseUrl, token]),
    discoverProjects: (baseUrl, token, search) =>
      rpc.call("host.discoverProjects", [baseUrl, token, search]),
    capabilities: {
      ...(options.createBranch
        ? {
            createBranch: (projectId: number, iid: number, title: string) =>
              rpc.call<string>("host.createBranch", [projectId, iid, title]),
          }
        : {}),
      ...(options.saveTextFile
        ? {
            saveTextFile: (fileName: string, text: string) =>
              rpc.call<boolean>("host.saveTextFile", [fileName, text]),
          }
        : {}),
      ...(options.openExternal
        ? { openExternal: (url: string) => rpc.call<void>("host.openExternal", [url]) }
        : {}),
    },
  };
}
