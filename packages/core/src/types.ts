/**
 * Domain types (`RawIssue`, `RawMergeRequest`, `RawMilestone`, `RawLabel`). All timestamps are ISO 8601 UTC strings.
 */

export type IssueState = "opened" | "closed";
export type MilestoneState = "active" | "closed";

export interface RawIssue {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  state: IssueState;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: string[];
  description: string | null;
  work_item_type: string;
  /** IID of the parent issue in the same project. */
  parent_id: number | null;
  /** IIDs of child issues in the same project; derived from `parent_id` on read, never stored. */
  child_ids: number[];
  web_url: string | null;
  assignee: string | null;
  milestone: string | null;
  milestone_id: number | null;
  milestone_due_date: string | null;
  milestone_start_date: string | null;
}

/** An open merge request of a tracked project; closed and merged ones are not stored. */
export interface RawMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  draft: boolean;
  /** Usernames; `author` is null when GitLab sends none (a deleted user). */
  author: string | null;
  assignees: string[];
  reviewers: string[];
  /** The full reference, for example `group/project!12`. */
  reference: string;
  web_url: string | null;
  created_at: string;
  updated_at: string;
  /** Global ids of the issues it relates to; meaningful once `issues_updated_at` is set. */
  issue_ids: number[];
  /** The `updated_at` the links were read for; null until they were read. */
  issues_updated_at: string | null;
}

export interface RawMilestone {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: MilestoneState;
  due_date: string | null;
  start_date: string | null;
  created_at: string;
  updated_at: string;
  web_url: string | null;
}

export interface RawLabel {
  id: number;
  name: string;
  color: string;
  description: string | null;
  project_id: number;
  text_color: string | null;
}

/**
 * One change of an issue that can move it between workflow stages, from the
 * GitLab resource label and state events. Stored per issue in `issue_history`,
 * never on `RawIssue`.
 */
export type IssueHistoryEvent =
  | { kind: "label"; action: "add" | "remove"; label: string; created_at: string }
  | { kind: "reopened"; created_at: string };

/** One row of the `projects` table: per-project sync cursors and status. */
export interface ProjectSyncRow {
  id: number;
  path_with_namespace: string;
  name: string;
  last_issue_updated_at: string | null;
  last_sync_at: string | null;
  last_reconciled_at: string | null;
  labels_etag: string | null;
  milestones_etag: string | null;
  issue_count: number;
  last_delta_count: number;
  last_error: string | null;
}

/** One row of the `issue_details_cache` table. */
export interface IssueDetailsCacheRow {
  project_id: number;
  iid: number;
  payload_json: string;
  fetched_at: string;
}
