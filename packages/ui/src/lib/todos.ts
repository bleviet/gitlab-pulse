import { matchesText } from "./listTable";
import type { IssueItem, MyTodo } from "./types";

/** The dashboard issue a to-do target is, by database id; null when the dashboard has none. */
export function dashboardIssue(issues: readonly IssueItem[], id: number | null): IssueItem | null {
  return id === null ? null : (issues.find((issue) => issue.id === id) ?? null);
}

/** "100+" when GitLab has more than the rows read, else the number of rows. */
export function countLabel(count: number, more: boolean): string {
  return more ? `${count}+` : String(count);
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

/** The reason filter's wording of an action: the same as the table's, without the author. */
export function todoReasonLabel(actionName: string): string {
  return todoActionText({ action_name: actionName, author_name: null });
}

export interface TodoFilters {
  query: string;
  /** A `project_path`; empty for all. */
  project: string;
  /** An `action_name`; empty for all. */
  reason: string;
}

export const NO_TODO_FILTERS: TodoFilters = { query: "", project: "", reason: "" };

export function todoFiltersActive(filters: TodoFilters): boolean {
  return filters.query.trim() !== "" || filters.project !== "" || filters.reason !== "";
}

/** The to-dos that match the search (title, project, reason, author) and the project and reason selects; the order is kept. */
export function filterTodos(todos: readonly MyTodo[], filters: TodoFilters): MyTodo[] {
  return todos.filter(
    (todo) =>
      (filters.project === "" || todo.project_path === filters.project) &&
      (filters.reason === "" || todo.action_name === filters.reason) &&
      matchesText(filters.query, [todo.title, todo.project_path, todoActionText(todo)]),
  );
}

/**
 * The to-dos marked as done in this session, by id: `running` while the request is on its way (a read
 * must not list them), `confirmed` once GitLab accepted it (the next read is authoritative again, so a
 * to-do restored in GitLab shows up).
 */
export type DoneTodos = Map<number, "running" | "confirmed">;
