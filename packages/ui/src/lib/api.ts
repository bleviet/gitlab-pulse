import type {
  AdminJobResponse,
  AdminStatusResponse,
  CreatedIssue,
  DashboardPayload,
  EpicSuggestions,
  GitLabUser,
  IssueDetail,
  IssueEditState,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  IssueNotesPage,
  IssueTemplateRef,
  LinkType,
  MergeRequestSuggestion,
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
import { ApiError, HttpTransport, requestJson, type PulseTransport } from "./transport";

export { ApiError };

let activeTransport: PulseTransport = new HttpTransport();

export function setTransport(transport: PulseTransport): void {
  activeTransport = transport;
}

export function getTransport(): PulseTransport {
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

export function fetchGitLabUser(token?: string | null): Promise<GitLabUser> {
  return activeTransport.fetchGitLabUser(token);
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
  return activeTransport.fetchProjectLabels(projectId);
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
  return activeTransport.fetchProjectMembers(projectId, query);
}

export function fetchProjectMilestones(projectId: number): Promise<IssueMilestone[]> {
  return activeTransport.fetchProjectMilestones(projectId);
}

export function fetchIssueTemplates(projectId: number): Promise<IssueTemplateRef[]> {
  return activeTransport.fetchIssueTemplates(projectId);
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
