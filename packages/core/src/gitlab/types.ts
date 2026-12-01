/** Shapes returned by the live GitLab issue operations */

export interface GitLabUser {
  name: string;
  username: string;
  avatar_url: string | null;
  web_url: string | null;
}

/** A project member who can be assigned to an issue. */
export interface IssueMember extends GitLabUser {
  id: number;
}

export interface IssueLabel {
  name: string;
  color: string;
  text_color: string;
}

export interface IssueNote {
  id: string;
  author: GitLabUser | null;
  body_html: string;
  system: boolean;
  created_at: string;
}

interface IssueEventBase {
  id: number;
  /** UTC ISO 8601. */
  created_at: string;
  user: GitLabUser | null;
}

/**
 * A change GitLab records as a resource event rather than a note: a label or
 * milestone added or removed, or the issue closed or reopened.
 */
export type IssueEvent =
  | (IssueEventBase & { kind: "label"; action: "add" | "remove"; label: IssueLabel | null })
  | (IssueEventBase & { kind: "milestone"; action: "add" | "remove"; milestone: { title: string } | null })
  | (IssueEventBase & { kind: "state"; state: "closed" | "reopened"; source: string | null });

/** An issue linked to another one (GitLab "Linked items"). */
export interface IssueLink {
  /** GitLab's `issue_link_id`, the id to remove the link with (not the issue's id). */
  issue_link_id: number;
  project_id: number;
  iid: number;
  title: string;
  /** GitLab REST state: "opened" or "closed". */
  state: string;
  web_url: string | null;
  /** `references.full`, for example "group/project#12". */
  reference: string;
  /** "relates_to", "blocks" or "is_blocked_by". */
  link_type: string;
}

/** `IssueDetailResponse` without `server_write_enabled`, which the host adds. */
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
  /** `null` when the links request failed; the rest of the detail is still valid. */
  linked_items: IssueLink[] | null;
  /** `null` when any resource event request failed; the rest of the detail is still valid. */
  events: IssueEvent[] | null;
  notes: IssueNote[];
  notes_truncated: boolean;
}

/** A milestone an issue can be moved to; `from_group` marks one inherited from a parent group. */
export interface IssueMilestone {
  id: number;
  title: string;
  state: "active" | "closed";
  due_date: string | null;
  from_group: boolean;
}

/**
 * What the issue editors need beyond `IssueDetail`: the raw Markdown source,
 * the assignee and milestone ids, the due date, the weight (paid tiers), and
 * the `updated_at` the next description save is checked against.
 */
export interface IssueEditState {
  description: string;
  updated_at: string;
  assignees: IssueMember[];
  milestone_id: number | null;
  due_date: string | null;
  weight: number | null;
  /** False on GitLab editions whose REST issue has no `weight` key (Free/CE). */
  weight_available: boolean;
}

/** Hierarchy data for one work item, keyed by IID in the client result. */
export interface WorkItemHierarchy {
  work_item_type: string;
  /** Parent IID, as `GqlClient._parse_response` returns it. */
  parent_id: number | null;
  child_ids: number[];
}

export type ConditionalList<T> =
  | { status: "not-modified" }
  | { status: "ok"; etag: string | null; items: T[] };

/** One issue of the Tier 2 sweep. */
export interface IssueSweepEntry {
  id: number;
  iid: number;
  updated_at: string;
}
