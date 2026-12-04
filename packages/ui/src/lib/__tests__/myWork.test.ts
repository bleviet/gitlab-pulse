import { describe, expect, it } from "vitest";
import {
  countLabel,
  dashboardIssue,
  httpUrl,
  isIssueTarget,
  listCount,
  sortWorkItems,
  todoActionText,
} from "../myWork";
import type { IssueItem, MyTodo, MyWorkItem } from "../types";

const item = (id: number): MyWorkItem => ({
  id,
  iid: id,
  project_id: 1,
  title: `Item ${id}`,
  reference: `g/p#${id}`,
  web_url: null,
  due_date: null,
  updated_at: "2026-01-01T00:00:00Z",
});

const issue = (id: number, rank: number | null) => ({ id, priority_rank: rank }) as IssueItem;

describe("sortWorkItems", () => {
  it("orders by Insights priority rank, unknown last, keeping GitLab's order within a rank", () => {
    const items = [item(1), item(2), item(3), item(4), item(5)];
    const issues = [issue(2, 1), issue(3, 0), issue(4, 1), issue(5, null)];

    expect(sortWorkItems(items, issues).map((i) => i.id)).toEqual([3, 2, 4, 1, 5]);
  });

  it("does not change the input", () => {
    const items = [item(2), item(1)];
    sortWorkItems(items, [issue(1, 0)]);
    expect(items.map((i) => i.id)).toEqual([2, 1]);
  });
});

describe("counts", () => {
  it("adds a plus when GitLab has more than the first page", () => {
    expect(countLabel(100, true)).toBe("100+");
    expect(countLabel(3, false)).toBe("3");
    expect(listCount({ items: [1, 2], more: false }, { items: [3], more: true })).toBe("3+");
  });
});

describe("httpUrl", () => {
  it("keeps http and https URLs only", () => {
    expect(httpUrl("https://gitlab.example.com/a")).toBe("https://gitlab.example.com/a");
    expect(httpUrl("HTTP://x")).toBe("HTTP://x");
    expect(httpUrl("javascript:alert(1)")).toBeNull();
    expect(httpUrl("data:text/html,x")).toBeNull();
    expect(httpUrl("/relative")).toBeNull();
    expect(httpUrl(null)).toBeNull();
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
