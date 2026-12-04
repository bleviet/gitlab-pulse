/** Shapes returned by the live GitLab issue operations */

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

/** A project member who can be assigned to an issue. */
export interface IssueMember extends GitLabUser {
  id: number;
}

export interface IssueLabel {
  name: string;
  color: string;
  text_color: string;
}

/** The awards of one emoji on an issue or a note, grouped by emoji name. */
export interface IssueReaction {
  /** GitLab's emoji name, without colons: `thumbsup`. */
  name: string;
  /** The emoji itself; `:name:` when GitLab sent none. */
  emoji: string;
  count: number;
  /** Usernames, in the order the emoji was awarded. */
  users: string[];
  /** Whether the user of the token is one of `users`. */
  mine: boolean;
}

/** What a reaction goes on: the issue itself or one of its notes (`IssueNote.note_id`). */
export type ReactionTarget = { kind: "issue" } | { kind: "note"; note_id: number };

export interface IssueNote {
  /** GraphQL global id, for example `gid://gitlab/Note/42`. */
  id: string;
  /** The number in `id`: the note id of the REST edit and delete calls; `null` for a note whose gid is not recognised. */
  note_id: number | null;
  /** The thread the note belongs to: the 40-character hex id the REST reply call takes; `null` when GitLab sent none that is recognised. */
  discussion_id: string | null;
  author: GitLabUser | null;
  /** Raw Markdown, what the edit form starts from. */
  body: string;
  body_html: string;
  system: boolean;
  created_at: string;
  /** Whether the current user may edit and delete the note (`userPermissions.adminNote`); false when `note_id` or `body` is missing. */
  can_edit: boolean;
  /** In the order each emoji was first awarded. */
  reactions: IssueReaction[];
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
  /** The first assignee of the linked issue; `null` when it has none or GitLab sent no usable one. */
  assignee: { name: string; username: string } | null;
}

/** A merge request GitLab lists in an issue's Development section. */
export interface IssueMergeRequest {
  iid: number;
  title: string;
  state: "opened" | "closed" | "merged" | "locked";
  draft: boolean;
  web_url: string | null;
  /** Short reference, for example "!12". */
  reference: string;
  /** What identifies the merge request across projects: the full reference ("group/project!12"), else its URL, else `reference`. */
  full_reference: string;
  source_branch: string | null;
  target_branch: string | null;
  /** Lowercase status of the head pipeline, for example "success", "failed", "running"; null without a pipeline. */
  pipeline_status: string | null;
}

/** The merge requests and branches GitLab shows under an issue's Development section. */
export interface IssueDevelopment {
  /** Merge requests that close the issue when merged. */
  closing_merge_requests: IssueMergeRequest[];
  /** Merge requests that only mention the issue; those also in `closing_merge_requests` are left out. */
  related_merge_requests: IssueMergeRequest[];
  /** Branches named after the issue that have no merge request yet. */
  related_branches: { name: string; compare_url: string | null }[];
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
  /** The reactions on the issue itself. */
  reactions: IssueReaction[];
  /** Username of the token's user, whom `reactions[].mine` refers to; `null` when GitLab sent none. */
  current_username: string | null;
  /** `null` when the links request failed; the rest of the detail is still valid. */
  linked_items: IssueLink[] | null;
  /** `null` when any resource event request failed; the rest of the detail is still valid. */
  events: IssueEvent[] | null;
  /** `null` when the request failed or GitLab has no development widget (older versions); the rest of the detail is still valid. */
  development: IssueDevelopment | null;
  /** `null` like `development`; the issue's participants, without avatars (`avatar_url` is always null). */
  participants: GitLabUser[] | null;
  notes: IssueNote[];
  /** Whether notes older than `notes` exist. */
  notes_truncated: boolean;
  /** Pass to `fetchIssueNotesBefore` for the page before `notes`; `null` when there are no notes. */
  notes_cursor: string | null;
}

/** One page of older notes, oldest first; `notes_cursor` and `notes_truncated` continue the paging. */
export interface IssueNotesPage {
  notes: IssueNote[];
  notes_truncated: boolean;
  notes_cursor: string | null;
}

/** An open merge request of a project, offered after a `!`. */
export interface MergeRequestSuggestion {
  iid: number;
  title: string;
  draft: boolean;
}

/** One work item assigned to the user (`GET /api/v4/issues?scope=assigned_to_me`). */
export interface MyWorkItem {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  /** The full reference, for example `group/project#12`. */
  reference: string;
  web_url: string | null;
  due_date: string | null;
  updated_at: string;
}

/** One open merge request assigned to the user or waiting for their review. */
export interface MyMergeRequest {
  id: number;
  iid: number;
  title: string;
  /** The full reference, for example `group/project!34`. */
  reference: string;
  web_url: string | null;
  draft: boolean;
  updated_at: string;
}

/** One pending to-do item; `target_id` is null when GitLab sends no target (for example a deleted one). */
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

/** The first page (at most 100 rows) of a list; `more` says that GitLab has further pages. */
export interface MyWorkList<T> {
  items: T[];
  more: boolean;
}

/** What the "My work" panel shows, read live with the user's own token. */
export interface MyWork {
  user: GitLabUser;
  work_items: MyWorkList<MyWorkItem>;
  assigned_merge_requests: MyWorkList<MyMergeRequest>;
  review_requests: MyWorkList<MyMergeRequest>;
  todos: MyWorkList<MyTodo>;
}

/** An open epic of the project's group, offered after a `&`. */
export interface EpicSuggestion {
  iid: number;
  title: string;
}

/** `available` is false when the project has no group or GitLab refuses epics (the Free tier): `epics` is then empty. */
export interface EpicSuggestions {
  available: boolean;
  epics: EpicSuggestion[];
}

/** A milestone an issue can be moved to; `from_group` marks one inherited from a parent group. */
export interface IssueMilestone {
  id: number;
  title: string;
  state: "active" | "closed";
  due_date: string | null;
  from_group: boolean;
}

/** The form of a new issue: empty text, labels and assignees are not sent; null leaves the field unset. */
export interface NewIssueFields {
  title: string;
  description: string;
  labels: string[];
  assignee_ids: number[];
  milestone_id: number | null;
  due_date: string | null;
  weight: number | null;
}

/** The issue GitLab created: `id` is its database id, `iid` its number in the project. */
export interface CreatedIssue {
  id: number;
  iid: number;
  project_id: number;
  web_url: string;
}

/** An issue description template of a project, named by `key` in the template endpoints. */
export interface IssueTemplateRef {
  key: string;
  name: string;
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

/**
 * A field of the issue another user changed since the editor opened, with the
 * value GitLab has now (in the shape of {@link IssueEditState}; the milestone
 * carries its title for the message).
 */
export type IssueConflict =
  | { field: "assignees"; current: IssueMember[] }
  | { field: "milestone"; current: { id: number; title: string } | null }
  | { field: "due_date"; current: string | null }
  | { field: "weight"; current: number | null }
  | { field: "title"; current: string };

/**
 * The value an editor started from. Wrapped so "none" (`null`) differs from
 * "not sent"; an absent `expected` skips the conflict check.
 */
export interface Expected<T> {
  value: T;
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
