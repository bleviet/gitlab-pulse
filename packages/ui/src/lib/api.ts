import type {
  AdminJobResponse,
  AdminStatusResponse,
  CreatedIssue,
  DashboardPayload,
  EpicSuggestions,
  GitLabAccount,
  GitLabUser,
  IssueDetail,
  IssueEditState,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  IssueNotesPage,
  IssueTemplateRef,
  IssueTextIdsResponse,
  IssueTextSnippetsResponse,
  LinkType,
  MergeRequestSuggestion,
  MyTodoList,
  NewIssueFields,
  ProjectSyncResponse,
  ReactionTarget,
  RuleDeleteResponse,
  RulePreviewResponse,
  RuleSaveResponse,
  RuleSetBody,
  RuleSetsResponse,
  RuleTextResponse,
  RuleVersionResponse,
  RuleVersionsResponse,
  SyncSchedulerStatus,
} from "./types";
import { assetUrl } from "./assetUrl";
import { getGitLabToken } from "./gitlabToken";
import { ApiError, HttpTransport, requestJson, type InsightsTransport } from "./transport";

export { ApiError };

let activeTransport: InsightsTransport = new HttpTransport();

export function setTransport(transport: InsightsTransport): void {
  activeTransport = transport;
  clearGitLabCache();
}

const PICKER_CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { promise: Promise<unknown>; expires: number; pending: boolean; value?: unknown }>();

/** Forgets every cached picker list and GitLab profile; call when the token or the transport changes. */
export function clearGitLabCache(): void {
  cache.clear();
}

/** Shares one in-flight request per key and keeps a successful result for `ttlMs` (0: only while in flight); a failure is not kept. */
function memoized<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && (hit.pending || hit.expires > Date.now())) return hit.promise as Promise<T>;
  const entry: { promise: Promise<T>; expires: number; pending: boolean; value?: unknown } = {
    promise: load(),
    expires: Date.now() + ttlMs,
    pending: true,
  };
  cache.set(key, entry);
  const forget = () => {
    if (cache.get(key) === entry) cache.delete(key);
  };
  entry.promise.then(
    (value) => {
      entry.value = value;
      entry.pending = false;
      if (ttlMs === 0) forget();
    },
    forget,
  );
  return entry.promise;
}

function pickerKey(kind: string, projectId: number, extra = ""): string {
  return JSON.stringify([kind, getGitLabToken(), projectId, extra]);
}

export function getTransport(): InsightsTransport {
  return activeTransport;
}

export const IS_DEMO = import.meta.env.MODE === "demo";

export function fetchDashboard(): Promise<DashboardPayload> {
  if (IS_DEMO) {
    return requestJson<DashboardPayload>(assetUrl("demo-data/dashboard.json"));
  }
  return activeTransport.fetchDashboard();
}

export function fetchSyncSchedulerStatus(): Promise<SyncSchedulerStatus> {
  return activeTransport.fetchSyncSchedulerStatus();
}

/** Ranked ids of the issues whose description matches; the static demo has no database and finds nothing. */
export function searchIssueTextIds(query: string): Promise<IssueTextIdsResponse> {
  if (IS_DEMO) return Promise.resolve({ hits: [] });
  return activeTransport.searchIssueTextIds(query);
}

/** Snippets for the given issue ids; the static demo has no database and finds nothing. */
export function fetchIssueTextSnippets(query: string, ids: number[]): Promise<IssueTextSnippetsResponse> {
  if (IS_DEMO) return Promise.resolve({ snippets: [] });
  return activeTransport.fetchIssueTextSnippets(query, ids);
}

export function fetchAdminStatus(): Promise<AdminStatusResponse> {
  return activeTransport.fetchAdminStatus();
}

export function adminLogin(password: string): Promise<AdminStatusResponse> {
  return activeTransport.adminLogin(password);
}

export function adminLogout(): Promise<AdminStatusResponse> {
  return activeTransport.adminLogout();
}

export function runCollector(): Promise<AdminJobResponse> {
  return activeTransport.runCollector();
}

export function runProcessor(): Promise<AdminJobResponse> {
  return activeTransport.runProcessor();
}

export function clearDashboardCache(): Promise<{ ok: boolean }> {
  return activeTransport.clearDashboardCache();
}

export function fetchRules(): Promise<RuleSetsResponse> {
  return activeTransport.fetchRules();
}

export function saveRuleSet(
  name: string,
  revision: string,
  rule: RuleSetBody,
): Promise<RuleSaveResponse> {
  return activeTransport.saveRuleSet(name, revision, rule);
}

export function previewRuleSet(
  name: string,
  rule: RuleSetBody,
  signal?: AbortSignal,
): Promise<RulePreviewResponse> {
  return activeTransport.previewRuleSet(name, rule, signal);
}

export function createRuleSet(rule: RuleSetBody): Promise<RuleSaveResponse> {
  return activeTransport.createRuleSet(rule);
}

export function deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResponse> {
  return activeTransport.deleteRuleSet(name, revision);
}

export function fetchRuleVersions(name: string): Promise<RuleVersionsResponse> {
  return activeTransport.fetchRuleVersions(name);
}

export function fetchRuleVersion(name: string, id: string): Promise<RuleVersionResponse> {
  return activeTransport.fetchRuleVersion(name, id);
}

export function fetchRuleText(name: string): Promise<RuleTextResponse> {
  return activeTransport.fetchRuleText(name);
}

export function saveRuleText(
  name: string,
  revision: string,
  text: string,
): Promise<RuleSaveResponse> {
  return activeTransport.saveRuleText(name, revision, text);
}

export function importRuleText(name: string, text: string): Promise<RuleSaveResponse> {
  return activeTransport.importRuleText(name, text);
}

export function previewRuleImport(
  name: string,
  text: string,
  signal?: AbortSignal,
): Promise<RulePreviewResponse> {
  return activeTransport.previewRuleImport(name, text, signal);
}

export function fetchGitLabUser(token?: string | null): Promise<GitLabAccount> {
  return memoized(JSON.stringify(["user", token ?? null]), 0, () => activeTransport.fetchGitLabUser(token));
}

export function fetchIssueDetail(
  projectId: number,
  iid: number,
  signal?: AbortSignal,
): Promise<IssueDetail> {
  return activeTransport.fetchIssueDetail(projectId, iid, signal);
}

export function fetchIssueUpload(
  projectId: number,
  secret: string,
  filename: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return activeTransport.fetchIssueUpload(projectId, secret, filename, signal);
}

export function fetchProjectLabels(projectId: number): Promise<IssueLabel[]> {
  return memoized(pickerKey("labels", projectId), PICKER_CACHE_TTL_MS, () =>
    activeTransport.fetchProjectLabels(projectId),
  );
}

export function postIssueNote(
  projectId: number,
  iid: number,
  body: string,
): Promise<IssueDetail> {
  return activeTransport.postIssueNote(projectId, iid, body);
}

export function fetchIssueNotesBefore(
  projectId: number,
  iid: number,
  cursor: string,
  signal?: AbortSignal,
): Promise<IssueNotesPage> {
  return activeTransport.fetchIssueNotesBefore(projectId, iid, cursor, signal);
}

export function replyToIssueNote(
  projectId: number,
  iid: number,
  discussionId: string,
  body: string,
): Promise<IssueDetail> {
  return activeTransport.replyToIssueNote(projectId, iid, discussionId, body);
}

export function updateIssueNote(
  projectId: number,
  iid: number,
  noteId: number,
  body: string,
): Promise<IssueDetail> {
  return activeTransport.updateIssueNote(projectId, iid, noteId, body);
}

export function deleteIssueNote(projectId: number, iid: number, noteId: number): Promise<IssueDetail> {
  return activeTransport.deleteIssueNote(projectId, iid, noteId);
}

export function toggleReaction(
  projectId: number,
  iid: number,
  target: ReactionTarget,
  name: string,
): Promise<IssueDetail> {
  return activeTransport.toggleReaction(projectId, iid, target, name);
}

export function updateIssueLabels(
  projectId: number,
  iid: number,
  add: string[],
  remove: string[],
): Promise<IssueDetail> {
  return activeTransport.updateIssueLabels(projectId, iid, add, remove);
}

export function fetchIssueEditState(projectId: number, iid: number): Promise<IssueEditState> {
  return activeTransport.fetchIssueEditState(projectId, iid);
}

export function fetchProjectMembers(projectId: number, query: string): Promise<IssueMember[]> {
  const trimmed = query.trim();
  return memoized(pickerKey("members", projectId, trimmed), PICKER_CACHE_TTL_MS, () =>
    activeTransport.fetchProjectMembers(projectId, query),
  );
}

/** The project's member list when `fetchProjectMembers("")` already loaded it and it is still fresh; never requests. */
export function peekProjectMembers(projectId: number): IssueMember[] | null {
  const hit = cache.get(pickerKey("members", projectId, ""));
  return hit && !hit.pending && hit.expires > Date.now() && Array.isArray(hit.value) ? (hit.value as IssueMember[]) : null;
}

export function fetchProjectMilestones(projectId: number): Promise<IssueMilestone[]> {
  return memoized(pickerKey("milestones", projectId), PICKER_CACHE_TTL_MS, () =>
    activeTransport.fetchProjectMilestones(projectId),
  );
}

export function fetchIssueTemplates(projectId: number): Promise<IssueTemplateRef[]> {
  return memoized(pickerKey("templates", projectId), PICKER_CACHE_TTL_MS, () =>
    activeTransport.fetchIssueTemplates(projectId),
  );
}

export function fetchIssueTemplate(projectId: number, key: string): Promise<{ content: string }> {
  return activeTransport.fetchIssueTemplate(projectId, key);
}

export function createIssue(projectId: number, fields: NewIssueFields): Promise<CreatedIssue> {
  return activeTransport.createIssue(projectId, fields);
}

export function fetchProjectMergeRequests(projectId: number, query: string): Promise<MergeRequestSuggestion[]> {
  return activeTransport.fetchProjectMergeRequests(projectId, query);
}

export function fetchMe(): Promise<GitLabUser> {
  return activeTransport.fetchMe();
}

export function fetchTodos(): Promise<MyTodoList> {
  return activeTransport.fetchTodos();
}

export function markTodoDone(id: number): Promise<{ ok: boolean }> {
  return activeTransport.markTodoDone(id);
}

export function fetchGroupEpics(projectId: number, query: string): Promise<EpicSuggestions> {
  return activeTransport.fetchGroupEpics(projectId, query);
}

export function previewIssueMarkdown(projectId: number, text: string): Promise<{ html: string }> {
  return activeTransport.previewIssueMarkdown(projectId, text);
}

export function updateIssueAssignees(
  projectId: number,
  iid: number,
  assigneeIds: number[],
  expected?: number[],
): Promise<IssueDetail> {
  return activeTransport.updateIssueAssignees(projectId, iid, assigneeIds, expected);
}

export function updateIssueMilestone(
  projectId: number,
  iid: number,
  milestoneId: number | null,
  expected?: number | null,
): Promise<IssueDetail> {
  return activeTransport.updateIssueMilestone(projectId, iid, milestoneId, expected);
}

export function updateIssueState(
  projectId: number,
  iid: number,
  stateEvent: "close" | "reopen",
): Promise<IssueDetail> {
  return activeTransport.updateIssueState(projectId, iid, stateEvent);
}

export function updateIssueDueDate(
  projectId: number,
  iid: number,
  dueDate: string | null,
  expected?: string | null,
): Promise<IssueDetail> {
  return activeTransport.updateIssueDueDate(projectId, iid, dueDate, expected);
}

export function updateIssueTitle(
  projectId: number,
  iid: number,
  title: string,
  expected?: string,
): Promise<IssueDetail> {
  return activeTransport.updateIssueTitle(projectId, iid, title, expected);
}

export function updateIssueWeight(
  projectId: number,
  iid: number,
  weight: number | null,
  expected?: number | null,
): Promise<IssueDetail> {
  return activeTransport.updateIssueWeight(projectId, iid, weight, expected);
}

export function addIssueLink(
  projectId: number,
  iid: number,
  targetProjectId: number,
  targetIid: number,
  linkType: LinkType,
): Promise<IssueDetail> {
  return activeTransport.addIssueLink(projectId, iid, targetProjectId, targetIid, linkType);
}

export function removeIssueLink(
  projectId: number,
  iid: number,
  issueLinkId: number,
): Promise<IssueDetail> {
  return activeTransport.removeIssueLink(projectId, iid, issueLinkId);
}

export function addChildItem(projectId: number, iid: number, childIid: number): Promise<IssueDetail> {
  return activeTransport.addChildItem(projectId, iid, childIid);
}

export function createChildTask(projectId: number, iid: number, title: string): Promise<IssueDetail> {
  return activeTransport.createChildTask(projectId, iid, title);
}

export function removeChildItem(
  projectId: number,
  iid: number,
  childIid: number,
): Promise<IssueDetail> {
  return activeTransport.removeChildItem(projectId, iid, childIid);
}

export function updateIssueDescription(
  projectId: number,
  iid: number,
  description: string,
  updatedAt: string,
): Promise<IssueDetail> {
  return activeTransport.updateIssueDescription(projectId, iid, description, updatedAt);
}

export function syncProject(projectId: number): Promise<ProjectSyncResponse> {
  return activeTransport.syncProject(projectId);
}
