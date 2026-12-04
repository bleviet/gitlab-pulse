import type { IssueItem, MyTodo, MyWorkItem, MyWorkList } from "./types";

/** `url` when it is an http(s) URL, else null: GitLab data never becomes a `javascript:` or `data:` link. */
export function httpUrl(url: string | null): string | null {
  return url !== null && /^https?:\/\//i.test(url) ? url : null;
}

/** The dashboard issue a work item or to-do target is, by database id; null when the dashboard has none. */
export function dashboardIssue(issues: readonly IssueItem[], id: number | null): IssueItem | null {
  return id === null ? null : (issues.find((issue) => issue.id === id) ?? null);
}

/**
 * Work items by Insights priority rank (the most urgent first), those the dashboard does not have or
 * ranks no priority last; items of equal rank stay in the order GitLab sent them.
 */
export function sortWorkItems(items: readonly MyWorkItem[], issues: readonly IssueItem[]): MyWorkItem[] {
  const rankOf = new Map(issues.map((issue) => [issue.id, issue.priority_rank]));
  const rank = (item: MyWorkItem): number => rankOf.get(item.id) ?? Number.MAX_SAFE_INTEGER;
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
}

/** "100+" when GitLab has more than the first page, else the number of rows. */
export function countLabel(count: number, more: boolean): string {
  return more ? `${count}+` : String(count);
}

export function listCount(...lists: MyWorkList<unknown>[]): string {
  return countLabel(
    lists.reduce((sum, list) => sum + list.items.length, 0),
    lists.some((list) => list.more),
  );
}

/** Targets of a to-do that are issues or work items, which the dashboard may have. */
export function isIssueTarget(todo: MyTodo): boolean {
  return todo.target_type === "Issue" || todo.target_type === "WorkItem";
}

const ACTIONS: Record<string, (author: string | null) => string> = {
  assigned: (author) => (author ? `${author} assigned you` : "Assigned to you"),
  mentioned: (author) => (author ? `${author} mentioned you` : "You were mentioned"),
  directly_addressed: (author) => (author ? `${author} mentioned you directly` : "You were mentioned directly"),
  review_requested: () => "Review requested",
  review_submitted: (author) => (author ? `${author} reviewed` : "Review submitted"),
  approval_required: () => "Approval required",
  build_failed: () => "Pipeline failed",
  unmergeable: () => "Merge conflicts",
  marked: () => "You added a to-do",
  merge_train_removed: () => "Removed from the merge train",
  member_access_requested: (author) => (author ? `${author} requested access` : "Access requested"),
};

/** What happened, in words: "Ann assigned you", "Review requested"; an action GitLab adds later reads as its name. */
export function todoActionText(todo: Pick<MyTodo, "action_name" | "author_name">): string {
  const known = ACTIONS[todo.action_name];
  if (known) return known(todo.author_name);
  const words = todo.action_name.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "To-do";
}
