export interface IssueItem {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  state: "opened" | "closed";
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: string[];
  contexts: string[];
  work_item_type: string;
  parent_id: number | null;
  child_ids: number[];
  web_url: string | null;
  assignee: string;
  milestone: string | null;
  milestone_id: number | null;
  milestone_due_date: string | null;
  milestone_start_date: string | null;
  age_days: number;
  cycle_time: number | null;
  is_stale: boolean;
  issue_type: string | null;
  impact: string | null;
  priority: string;
  priority_rank: number | null;
  team: string | null;
  stage: string;
  stage_type: string | null;
  stage_order: number;
  days_in_stage: number;
  quality_signals: string[];
  quality_hints: string[];
}

export interface LabelStyle {
  color: string;
  text_color: string;
}

export interface StageMeta {
  name: string;
  type: string;
  description: string;
}

export interface ThemePalettes {
  light: Record<string, string>;
  dark: Record<string, string>;
  priority_order: string[];
}

export interface ProjectSyncSummary {
  project_id: number;
  last_updated_at: string | null;
  last_sync_at: string | null;
  issue_count: number;
  last_error: string | null;
}

export interface SyncStatus {
  status: string;
  last_sync: string;
  last_sync_at?: string | null;
  last_full_sync_at?: string | null;
  projects?: ProjectSyncSummary[];
}

/** Issues whose description matches a search; `snippet` marks hits with \u0002 and \u0003. */
export interface IssueTextSearchResponse {
  hits: { id: number; snippet: string }[];
}

/** The ranked ids of the issues whose description matches a search, best match first. */
export interface IssueTextIdsResponse {
  hits: { id: number }[];
}

/** Snippets for the requested ids, in request order, only for ids whose description matches. */
export interface IssueTextSnippetsResponse {
  snippets: { id: number; snippet: string }[];
}

export interface SyncSchedulerStatus {
  enabled: boolean;
  interval_minutes: number;
  full_sync_interval_hours: number | null;
  running: boolean;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_success: boolean | null;
  last_full_sync_at: string | null;
  next_run_at: string | null;
}

export interface FilterOptions {
  teams: string[];
  contexts: string[];
  milestones: string[];
  min_date: string | null;
  max_date: string | null;
}

/** A project missing from the dashboard because its rules could not be applied. */
export interface ProcessingError {
  project_id: number;
  message: string;
}

/** An open merge request, newest update first in `DashboardPayload.merge_requests`. */
export interface MergeRequestItem {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  /** The full reference, for example `group/project!12`. */
  reference: string;
  web_url: string | null;
  draft: boolean;
  /** Usernames. */
  author: string | null;
  assignees: string[];
  reviewers: string[];
  created_at: string;
  updated_at: string;
  /** Global ids of the issues it relates to; the dashboard may not have all of them. */
  issue_ids: number[];
}

export interface DashboardPayload {
  issues: IssueItem[];
  filter_options: FilterOptions;
  label_styles: Record<string, LabelStyle>;
  stages: StageMeta[];
  palettes: ThemePalettes;
  sync_status: SyncStatus;
  version: string;
  generated_at: string;
  /** Absent when the server is older than this field. */
  processing_errors?: ProcessingError[];
  /** Absent when the server is older than this field. */
  merge_requests?: MergeRequestItem[];
}

export interface GitLabUser {
  name: string;
  username: string;
  avatar_url: string | null;
  web_url: string | null;
}

/** The account of a token, with the scopes GitLab reports for it (`null` when it does not). */
export interface GitLabAccount extends GitLabUser {
  scopes: string[] | null;
}

/** A project member who can be assigned to an issue (Node server only). */
export interface IssueMember extends GitLabUser {
  id: number;
}

/** A milestone an issue can be moved to; `from_group` marks one inherited from a parent group. */
export interface IssueMilestone {
  id: number;
  title: string;
  state: "active" | "closed";
  due_date: string | null;
  from_group: boolean;
}

/** An issue description template of a project; `key` names it to the template endpoint. */
export interface IssueTemplateRef {
  key: string;
  name: string;
}

/** The form of a new issue; empty text, labels and assignees, and null fields, are not sent to GitLab. */
export interface NewIssueFields {
  title: string;
  description: string;
  labels: string[];
  assignee_ids: number[];
  milestone_id: number | null;
  due_date: string | null;
  weight: number | null;
}

/** The issue GitLab created: `id` is its database id (the drawer's `issue=` parameter), `iid` its number in the project. */
export interface CreatedIssue {
  id: number;
  iid: number;
  project_id: number;
  web_url: string;
}

/** An open merge request offered after a `!`. */
export interface MergeRequestSuggestion {
  iid: number;
  title: string;
  draft: boolean;
}

/** A pending to-do item; `target_id` is null when GitLab sends no target. */
export interface MyTodo {
  id: number;
  action_name: string;
  target_type: string;
  target_id: number | null;
  title: string;
  web_url: string | null;
  project_path: string | null;
  author_name: string | null;
  created_at: string;
}

/** The pending to-dos, read live with the user's own token; `more` is true when GitLab has further ones. */
export interface MyTodoList {
  items: MyTodo[];
  more: boolean;
}

/** An open group epic offered after a `&`. */
export interface EpicSuggestion {
  iid: number;
  title: string;
}

/** `available` is false when GitLab has no epics for the project (Free tier, user namespace). */
export interface EpicSuggestions {
  available: boolean;
  epics: EpicSuggestion[];
}

/** Raw Markdown, ids and the `updated_at` a description save is checked against (Node server only). */
export interface IssueEditState {
  description: string;
  updated_at: string;
  assignees: IssueMember[];
  milestone_id: number | null;
  due_date: string | null;
  weight: number | null;
  /** False when GitLab sends no `weight` (Free edition): the weight row is hidden. */
  weight_available: boolean;
}

/**
 * A field someone else changed in GitLab since the editor opened, with
 * GitLab's value now (the 409 body of an issue write that sent `expected`).
 */
export type IssueConflict =
  | { field: "assignees"; current: IssueMember[] }
  | { field: "milestone"; current: { id: number; title: string } | null }
  | { field: "due_date"; current: string | null }
  | { field: "weight"; current: number | null }
  | { field: "title"; current: string };

export interface IssueLabel {
  name: string;
  color: string;
  text_color: string;
}

/** The awards of one emoji on an issue or a note. */
export interface IssueReaction {
  /** GitLab's emoji name without colons, for example `thumbsup`. */
  name: string;
  emoji: string;
  count: number;
  /** Usernames, in the order the emoji was awarded. */
  users: string[];
  /** Whether the connected GitLab user is one of `users`. */
  mine: boolean;
}

/** What a reaction goes on: the issue or one of its notes. */
export type ReactionTarget = { kind: "issue" } | { kind: "note"; note_id: number };

export interface IssueNote {
  id: string;
  /** The id the edit and delete calls take; `null` when GitLab's id is not recognised. */
  note_id: number | null;
  /** The thread the note is in; replies go to it. `null`: the note is its own thread and has no Reply. */
  discussion_id: string | null;
  author: GitLabUser | null;
  /** Raw Markdown, what the edit form starts from. */
  body: string;
  body_html: string;
  system: boolean;
  created_at: string;
  /** Whether the current user may edit and delete the note. */
  can_edit: boolean;
  /** Absent when an older server answered. */
  reactions?: IssueReaction[];
}

/** One page of older notes, oldest first. */
export interface IssueNotesPage {
  notes: IssueNote[];
  notes_truncated: boolean;
  notes_cursor: string | null;
}

interface IssueEventBase {
  id: number;
  created_at: string;
  user: GitLabUser | null;
}

/** A label, milestone or state change GitLab keeps outside the notes. */
export type IssueEvent =
  | (IssueEventBase & { kind: "label"; action: "add" | "remove"; label: IssueLabel | null })
  | (IssueEventBase & { kind: "milestone"; action: "add" | "remove"; milestone: { title: string } | null })
  | (IssueEventBase & { kind: "state"; state: "closed" | "reopened"; source: string | null });

export type LinkType = "relates_to" | "blocks" | "is_blocked_by";

export interface IssueLink {
  /** GitLab's `issue_link_id`: the id a link is removed with. */
  issue_link_id: number;
  project_id: number;
  iid: number;
  title: string;
  state: string;
  web_url: string | null;
  reference: string;
  link_type: string;
  /** The first assignee of the linked issue; absent on a server older than this field. */
  assignee?: { name: string; username: string } | null;
}

/** A merge request of the issue's Development section. */
export interface IssueMergeRequest {
  iid: number;
  title: string;
  state: "opened" | "closed" | "merged" | "locked";
  draft: boolean;
  web_url: string | null;
  /** For example "!12". */
  reference: string;
  /** Identifies the merge request across projects, for example "group/project!12". */
  full_reference: string;
  source_branch: string | null;
  target_branch: string | null;
  /** Lowercase head pipeline status, for example "success"; `null` without a pipeline. */
  pipeline_status: string | null;
}

export interface IssueDevelopment {
  closing_merge_requests: IssueMergeRequest[];
  /** Without the merge requests that are in `closing_merge_requests`. */
  related_merge_requests: IssueMergeRequest[];
  related_branches: { name: string; compare_url: string | null }[];
}

export interface IssueDetail {
  project_id: number;
  iid: number;
  title: string;
  state: string;
  web_url: string | null;
  description_html: string;
  author: GitLabUser | null;
  assignees: GitLabUser[];
  labels: IssueLabel[];
  milestone: string | null;
  milestone_due_date: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  /** Reactions on the issue itself; absent when an older server answered. */
  reactions?: IssueReaction[];
  /** The user `reactions[].mine` refers to; absent or `null` when unknown. */
  current_username?: string | null;
  linked_items: IssueLink[] | null;
  /** `null` when GitLab's resource events could not be loaded. */
  events: IssueEvent[] | null;
  /** `null` when GitLab's development widget could not be loaded (older GitLab). */
  development: IssueDevelopment | null;
  /** `null` like `development`; `avatar_url` is always `null`. */
  participants: GitLabUser[] | null;
  notes: IssueNote[];
  notes_truncated: boolean;
  /** Pass to `fetchIssueNotesBefore` for the page before `notes`. */
  notes_cursor: string | null;
  server_write_enabled?: boolean;
}

export interface ProjectSyncResponse {
  success: boolean;
}

export interface AdminStatusResponse {
  authenticated: boolean;
}

export interface AdminJobResponse {
  step: string;
  returncode: number;
  stdout: string;
  stderr: string;
  success: boolean;
}

export type IssueViewMode = "table" | "board";

/** The lists of the main area: issues, open merge requests, the user's to-dos. */
export type ListId = "issues" | "merge-requests" | "todos";
export type ThemeMode = "dark" | "light";
export type ValueMode = "count" | "percent";
export type TimePreset = "30d" | "90d" | "1y" | "all" | "custom";

export interface GlobalFilters {
  team: string;
  context: string;
  milestone: string;
  startDate: string;
  endDate: string;
  preset: TimePreset;
}

export interface IssueFacets {
  stage?: string;
  state?: "opened" | "closed" | "all";
  priority?: string;
  issue_type?: string;
  signal?: string;
  recent?: "created" | "closed";
  day?: string;
  day_kind?: "created" | "closed";
  query?: string;
  /** Description-only search hits are listed too (table only). Only valid with `query`. */
  desc?: true;
  /** Exact assignee name, case-insensitive; "Unassigned" matches unassigned issues. */
  assignee?: string;
  /** Exact label name (labels and contexts), case-insensitive. */
  label?: string;
}

export type ActiveChartId =
  | "open_donut"
  | "type_donut"
  | "quality_signal_chart"
  | "velocity_chart"
  | `stage_bar_${number}`
  | null;

export type SectionId =
  | "type"
  | "impact"
  | "priority"
  | "stages"
  | "contexts"
  | "quality"
  | "colors"
  | "projects"
  | "history"
  | "text";

export interface MatcherRule {
  name: string;
  labels: string[];
  title: string[];
}

export interface ClassificationCategory {
  name: string;
  values: MatcherRule[];
}

export interface ContextsConfig {
  rules: MatcherRule[];
  require_assignment: boolean;
}

export interface WorkflowStage {
  name: string;
  labels: string[];
  type: string;
  description: string;
}

export interface ValidationConfig {
  required_labels: Record<string, string[]>;
  required_fields: Record<string, string[]>;
  stale_threshold_days: number;
  max_cycle_time_days: number;
}

export interface RuleSetBody {
  project_ids: number[];
  team: string;
  classification: ClassificationCategory[];
  contexts: ContextsConfig;
  workflow: { stages: WorkflowStage[] };
  validation: ValidationConfig;
  colors: Record<string, unknown>;
}

export interface RuleSetItem {
  name: string;
  revision: string;
  rule: RuleSetBody;
}

export interface RuleSetsResponse {
  rule_sets: RuleSetItem[];
  load_errors: Record<string, string>;
  default_name: string | null;
  palette_defaults: PaletteDefaults;
  source: "template" | "user";
}

export interface RuleProblem {
  path: string;
  message: string;
}

export interface RuleSaveResponse {
  rule_set: RuleSetItem;
  job: AdminJobResponse;
}

export interface CountChange {
  name: string | null;
  before: number;
  after: number;
}

export interface UnmappedLabel {
  name: string;
  count: number;
}

export interface ImpactSummary {
  total_issues: number;
  project_ids: number[];
  types: CountChange[];
  impacts: CountChange[];
  priorities: CountChange[];
  stages: CountChange[];
  contexts: CountChange[];
  quality: CountChange[];
  unmapped_labels: UnmappedLabel[];
  unmapped_label_total: number;
  label_pattern_counts: Record<string, number>;
  title_pattern_counts: Record<string, number>;
}

export interface RulePreviewResponse {
  problems: RuleProblem[];
  impact: ImpactSummary | null;
}

export interface RuleVersionEntry {
  id: string;
  kind: "history" | "template";
  saved_at: string | null;
}

export interface RuleVersionsResponse {
  versions: RuleVersionEntry[];
}

export interface RuleVersionResponse {
  rule: RuleSetBody;
}

export interface RuleDeleteResponse {
  job: AdminJobResponse;
}

export interface PaletteDefaults {
  light: Record<string, string>;
  dark: Record<string, string>;
}

export interface RuleTextResponse {
  path: string;
  text: string;
  /** Absent when the server is older than this field. */
  revision?: string;
}
