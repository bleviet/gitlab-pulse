/** Grouping of the dashboard payload for the Activity Bar tree. */

import type { DashboardPayload, IssueItem } from "./shared";

export type IssueGroupId = "assigned" | "priority" | "stale";

export interface IssueGroup {
  id: IssueGroupId;
  label: string;
  issues: IssueItem[];
}

/** Names that mark an urgent issue when the rule's priority list does not rank it first. */
const URGENT_PATTERN = /^(urgent|critical|p1|priority[\s:_-]*1)$/i;
/** `STALE_WITHOUT_UPDATE` in `packages/core/src/rules/validator.ts`. */
const STALE_SIGNAL = "STALE_WITHOUT_UPDATE";

function byRecentUpdate(a: IssueItem, b: IssueItem): number {
  return Date.parse(b.updated_at) - Date.parse(a.updated_at);
}

function isUrgent(issue: IssueItem): boolean {
  return issue.priority_rank === 0 || URGENT_PATTERN.test(issue.priority);
}

function isStale(issue: IssueItem): boolean {
  return issue.is_stale || issue.quality_signals.includes(STALE_SIGNAL);
}

/**
 * Open issues in three groups: assigned to `username` (omitted when the
 * current GitLab user is unknown), top priority, and stale. An issue can be in
 * several groups. Each group is newest-updated first.
 */
export function groupIssues(payload: DashboardPayload, username: string | null): IssueGroup[] {
  const opened = payload.issues.filter((issue) => issue.state === "opened");
  const group = (id: IssueGroupId, label: string, keep: (issue: IssueItem) => boolean): IssueGroup => ({
    id,
    label,
    issues: opened.filter(keep).sort(byRecentUpdate),
  });
  const mine = username?.toLowerCase() ?? null;
  return [
    ...(mine === null
      ? []
      : [group("assigned", "Assigned to Me", (i) => i.assignee.toLowerCase() === mine)]),
    group("priority", "Priority 1 / Urgent", isUrgent),
    group("stale", "Stale Issues", isStale),
  ];
}
