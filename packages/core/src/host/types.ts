/**
 * The handler map a bridge host answers: one method per `InsightsTransport`
 * operation of the frontend (`packages/ui/src/lib/transport.ts`), with the wire
 * types of the HTTP API. The map is defined here, structurally,
 * so core does not depend on the UI; a host assigns it to its own
 * bridge type and the compiler checks the two agree.
 *
 * The GitLab calls take the user's token as their last argument. It is the
 * token the webview holds for the drawer; the handlers fall back to the
 * profile's token when it is empty.
 */

import type { DashboardPayload } from "../dashboard/types.js";
import type { SchedulerStatus } from "../engine.js";
import type {
  CreatedIssue,
  EpicSuggestions,
  Expected,
  GitLabAccount,
  GitLabUser,
  IssueDetail,
  IssueEditState,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  IssueNotesPage,
  IssueTemplateRef,
  MergeRequestSuggestion,
  MyTodoList,
  NewIssueFields,
  ReactionTarget,
} from "../gitlab/types.js";
import type { ImpactSummary } from "../rules/preview.js";
import type { RuleSetProblem } from "../rules/store.js";
import type { RuleSetBody } from "./ruleBody.js";

export interface AdminJob {
  step: string;
  returncode: number;
  stdout: string;
  stderr: string;
  success: boolean;
}

export interface AdminStatus {
  authenticated: boolean;
}

export interface RuleSetItem {
  name: string;
  revision: string;
  rule: RuleSetBody;
}

export interface RuleSetsResult {
  rule_sets: RuleSetItem[];
  load_errors: Record<string, string>;
  source: "template" | "user";
  default_name: string | null;
  palette_defaults: { light: Record<string, string>; dark: Record<string, string> };
}

export interface RuleSaveResult {
  rule_set: RuleSetItem;
  job: AdminJob;
}

export interface RuleDeleteResult {
  job: AdminJob;
}

export interface RulePreviewResult {
  problems: RuleSetProblem[];
  impact: ImpactSummary | null;
}

export interface RuleVersionsResult {
  versions: { id: string; kind: "history" | "template"; saved_at: string | null }[];
}

export interface RuleVersionResult {
  rule: RuleSetBody;
}

export interface RuleTextResult {
  path: string;
  text: string;
  revision: string;
}

export type IssueDetailResult = IssueDetail & { server_write_enabled?: boolean };

/** An upload as it crosses the bridge. */
export interface BinaryResult {
  base64: string;
  contentType: string;
}

export interface IssueTextSearchResult {
  /** Best match first; `snippet` marks hits with \u0002 and \u0003. */
  hits: { id: number; snippet: string }[];
}

export interface IssueTextIdsResult {
  /** Best match first. */
  hits: { id: number }[];
}

export interface IssueTextSnippetsResult {
  /** In the order of the requested ids, only for ids whose description matches; hits are marked with \u0002 and \u0003. */
  snippets: { id: number; snippet: string }[];
}

export interface TransportHandlers {
  fetchDashboard(): Promise<DashboardPayload>;
  fetchSyncSchedulerStatus(): Promise<SchedulerStatus>;
  /** Issues whose description matches the search text; reads the local database only. */
  searchIssueText(query: string): Promise<IssueTextSearchResult>;
  /** The ranked ids of the issues whose description matches, without snippets. */
  searchIssueTextIds(query: string): Promise<IssueTextIdsResult>;
  /** The snippets of `query` for the given issue ids (at most MAX_SNIPPET_IDS). */
  fetchIssueTextSnippets(query: string, ids: number[]): Promise<IssueTextSnippetsResult>;
  fetchAdminStatus(): Promise<AdminStatus>;
  adminLogin(password: string): Promise<AdminStatus>;
  adminLogout(): Promise<AdminStatus>;
  runCollector(): Promise<AdminJob>;
  runProcessor(): Promise<AdminJob>;
  clearDashboardCache(): Promise<{ ok: boolean }>;
  fetchRules(): Promise<RuleSetsResult>;
  saveRuleSet(name: string, revision: string, rule: RuleSetBody): Promise<RuleSaveResult>;
  previewRuleSet(name: string, rule: RuleSetBody): Promise<RulePreviewResult>;
  createRuleSet(rule: RuleSetBody): Promise<RuleSaveResult>;
  deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResult>;
  fetchRuleVersions(name: string): Promise<RuleVersionsResult>;
  fetchRuleVersion(name: string, id: string): Promise<RuleVersionResult>;
  fetchRuleText(name: string): Promise<RuleTextResult>;
  saveRuleText(name: string, revision: string, text: string): Promise<RuleSaveResult>;
  importRuleText(name: string, text: string): Promise<RuleSaveResult>;
  previewRuleImport(name: string, text: string): Promise<RulePreviewResult>;
  fetchGitLabUser(userToken?: string | null): Promise<GitLabAccount>;
  fetchIssueDetail(
    projectId: number,
    iid: number,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  fetchIssueUpload(
    projectId: number,
    secret: string,
    filename: string,
    userToken?: string | null,
  ): Promise<BinaryResult>;
  fetchProjectLabels(projectId: number, userToken?: string | null): Promise<IssueLabel[]>;
  postIssueNote(
    projectId: number,
    iid: number,
    body: string,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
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
  ): Promise<IssueDetailResult>;
  updateIssueNote(
    projectId: number,
    iid: number,
    noteId: number,
    body: string,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  deleteIssueNote(
    projectId: number,
    iid: number,
    noteId: number,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  /** Toggles the current user's `name` emoji on the issue or one of its notes. */
  toggleReaction(
    projectId: number,
    iid: number,
    target: ReactionTarget,
    name: string,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueLabels(
    projectId: number,
    iid: number,
    add: string[],
    remove: string[],
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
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
  ): Promise<IssueDetailResult>;
  updateIssueMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: Expected<number | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueState(
    projectId: number,
    iid: number,
    stateEvent: "close" | "reopen",
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: Expected<string | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueTitle(
    projectId: number,
    iid: number,
    title: string,
    expected?: Expected<string> | null,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: Expected<number | null> | null,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: "relates_to" | "blocks" | "is_blocked_by",
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  removeIssueLink(
    projectId: number,
    iid: number,
    issueLinkId: number,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  addChildItem(
    projectId: number,
    iid: number,
    childIid: number,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  createChildTask(
    projectId: number,
    iid: number,
    title: string,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  removeChildItem(
    projectId: number,
    iid: number,
    childIid: number,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  updateIssueDescription(
    projectId: number,
    iid: number,
    description: string,
    updatedAt: string,
    userToken?: string | null,
  ): Promise<IssueDetailResult>;
  syncProject(projectId: number, userToken?: string | null): Promise<{ success: boolean }>;
}

/** Every method name of {@link TransportHandlers}; tests keep this and the handlers in step. */
export const TRANSPORT_METHOD_NAMES = [
  "fetchDashboard",
  "fetchSyncSchedulerStatus",
  "searchIssueText",
  "searchIssueTextIds",
  "fetchIssueTextSnippets",
  "fetchAdminStatus",
  "adminLogin",
  "adminLogout",
  "runCollector",
  "runProcessor",
  "clearDashboardCache",
  "fetchRules",
  "saveRuleSet",
  "previewRuleSet",
  "createRuleSet",
  "deleteRuleSet",
  "fetchRuleVersions",
  "fetchRuleVersion",
  "fetchRuleText",
  "saveRuleText",
  "importRuleText",
  "previewRuleImport",
  "fetchGitLabUser",
  "fetchIssueDetail",
  "fetchIssueUpload",
  "fetchProjectLabels",
  "postIssueNote",
  "fetchIssueNotesBefore",
  "replyToIssueNote",
  "updateIssueNote",
  "deleteIssueNote",
  "toggleReaction",
  "updateIssueLabels",
  "fetchIssueEditState",
  "fetchProjectMembers",
  "fetchProjectMilestones",
  "fetchIssueTemplates",
  "fetchIssueTemplate",
  "createIssue",
  "fetchProjectMergeRequests",
  "fetchGroupEpics",
  "fetchMe",
  "fetchTodos",
  "markTodoDone",
  "previewIssueMarkdown",
  "updateIssueAssignees",
  "updateIssueMilestone",
  "updateIssueState",
  "updateIssueDueDate",
  "updateIssueTitle",
  "updateIssueWeight",
  "addIssueLink",
  "removeIssueLink",
  "addChildItem",
  "createChildTask",
  "removeChildItem",
  "updateIssueDescription",
  "syncProject",
] as const satisfies readonly (keyof TransportHandlers)[];
