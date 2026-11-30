/**
 * Response contract of `GET /api/dashboard`. Mirrors `DashboardPayload` and
 * its child models in `app/dashboard/schemas.py`. Every field is always
 * present in the JSON (Pydantic serializes defaults), so none is optional;
 * nullable fields are `T | null`.
 *
 * Timestamps are ISO 8601 strings in UTC.
 */

export type IssueItemState = "opened" | "closed";

/** One deduplicated issue prepared for the SPA. */
export interface IssueItem {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  state: IssueItemState;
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

/** Visual color styling for a GitLab label. */
export interface LabelStyle {
  color: string;
  text_color: string;
}

/** Workflow stage metadata loaded from the YAML rules. */
export interface StageMeta {
  name: string;
  type: string;
  description: string;
}

/** Semantic theme palettes and priority rank order. */
export interface ThemePalettes {
  light: Record<string, string>;
  dark: Record<string, string>;
  priority_order: string[];
}

/** Per-project sync state. */
export interface ProjectSyncSummary {
  project_id: number;
  last_updated_at: string | null;
  last_sync_at: string | null;
  issue_count: number;
  last_error: string | null;
}

/** Collector sync summary. */
export interface SyncStatus {
  status: string;
  last_sync: string;
  last_sync_at: string | null;
  last_full_sync_at: string | null;
  projects: ProjectSyncSummary[];
}

/** Global sidebar filter options and dataset date bounds. */
export interface FilterOptions {
  teams: string[];
  contexts: string[];
  milestones: string[];
  min_date: string | null;
  max_date: string | null;
}

/** A project whose issues are missing from the dashboard because its rules failed. */
export interface ProcessingError {
  project_id: number;
  message: string;
}

/** Complete dataset and metadata served to the React dashboard. */
export interface DashboardPayload {
  issues: IssueItem[];
  filter_options: FilterOptions;
  label_styles: Record<string, LabelStyle>;
  stages: StageMeta[];
  palettes: ThemePalettes;
  sync_status: SyncStatus;
  version: string;
  generated_at: string;
  processing_errors: ProcessingError[];
}
