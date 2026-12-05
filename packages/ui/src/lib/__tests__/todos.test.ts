import { describe, expect, it } from "vitest";
import { countLabel, dashboardIssue, filterTodos, isIssueTarget, NO_TODO_FILTERS, todoActionText, todoReasonLabel } from "../todos";
import type { IssueItem, MyTodo } from "../types";

const issue = (id: number, rank: number | null) => ({ id, priority_rank: rank }) as IssueItem;

describe("counts", () => {
  it("adds a plus when GitLab has more than the first page", () => {
    expect(countLabel(100, true)).toBe("100+");
    expect(countLabel(3, false)).toBe("3");
  });
});

describe("to-do helpers", () => {
  it("words the known actions and falls back to the action name", () => {
    const text = (action_name: string, author_name: string | null) => todoActionText({ action_name, author_name });
    expect(text("assigned", "Ann")).toBe("Ann assigned you");
    expect(text("mentioned", "Ann")).toBe("Ann mentioned you");
    expect(text("review_requested", "Ann")).toBe("Review requested");
    expect(text("assigned", null)).toBe("Assigned to you");
    expect(text("okr_checkin_requested", "Ann")).toBe("Okr checkin requested");
    expect(text("", null)).toBe("To-do");
  });

  it("finds the dashboard issue of an issue or work item target", () => {
    const todo = (target_type: string) => ({ target_type }) as MyTodo;
    expect(isIssueTarget(todo("Issue"))).toBe(true);
    expect(isIssueTarget(todo("WorkItem"))).toBe(true);
    expect(isIssueTarget(todo("MergeRequest"))).toBe(false);
    expect(dashboardIssue([issue(7, 0)], 7)?.id).toBe(7);
    expect(dashboardIssue([issue(7, 0)], 8)).toBeNull();
    expect(dashboardIssue([issue(7, 0)], null)).toBeNull();
  });
});

describe("filterTodos", () => {
  const todo = (id: number, extra: Partial<MyTodo> = {}): MyTodo => ({
    id,
    action_name: "assigned",
    target_type: "Issue",
    target_id: id,
    title: `Todo ${id}`,
    web_url: null,
    project_path: "g/p",
    author_name: "Ann",
    created_at: "2026-01-01T00:00:00Z",
    ...extra,
  });
  const todos = [
    todo(1),
    todo(2, { project_path: "g/q", action_name: "mentioned", title: "Fix the LOGIN page" }),
    todo(3, { project_path: null, action_name: "build_failed", author_name: null }),
  ];
  const ids = (filters: Partial<typeof NO_TODO_FILTERS>) =>
    filterTodos(todos, { ...NO_TODO_FILTERS, ...filters }).map((t) => t.id);

  it("keeps everything and the order without filters", () => {
    expect(ids({})).toEqual([1, 2, 3]);
  });

  it("narrows by project and by reason", () => {
    expect(ids({ project: "g/q" })).toEqual([2]);
    expect(ids({ reason: "build_failed" })).toEqual([3]);
    expect(ids({ project: "g/p", reason: "mentioned" })).toEqual([]);
  });

  it("searches title, project and reason words, ignoring case; every word must match", () => {
    expect(ids({ query: "login" })).toEqual([2]);
    expect(ids({ query: "g/q mentioned" })).toEqual([2]);
    expect(ids({ query: "pipeline" })).toEqual([3]);
    expect(ids({ query: "login nothing" })).toEqual([]);
  });

  it("words a reason without an author", () => {
    expect(todoReasonLabel("assigned")).toBe("Assigned to you");
    expect(todoReasonLabel("mentioned")).toBe("You were mentioned");
  });
});
