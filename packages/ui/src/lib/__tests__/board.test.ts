import { describe, expect, it } from "vitest";
import {
  computeLanePriorityCounts,
  getBoardLanes,
  getChildTaskCount,
  getOverviewStages,
  sortIssuesHierarchy,
} from "../board";
import { buildSummaryGroups } from "../summary";
import type { IssueItem } from "../types";

function makeIssue(partial: Partial<IssueItem>): IssueItem {
  return {
    id: 1,
    iid: 1,
    project_id: 101,
    title: "Issue",
    state: "opened",
    created_at: "2026-11-16T00:00:00+00:00",
    updated_at: "2026-11-17T00:00:00+00:00",
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "alex",
    milestone: "v1",
    milestone_id: 1,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 2,
    cycle_time: null,
    is_stale: false,
    issue_type: "Bug",
    impact: "High",
    priority: "P1",
    priority_rank: 0,
    team: "default",
    stage: "Architecture",
    stage_type: "active",
    stage_order: 1,
    days_in_stage: 3,
    quality_signals: [],
    quality_hints: [],
    ...partial,
  };
}

describe("board and summary", () => {
  it("computes overview stages and aligned board lanes", () => {
    const issues = [
      makeIssue({ id: 1, stage: "Review", stage_order: 3, state: "opened" }),
      makeIssue({ id: 2, stage: "Architecture", stage_order: 1, state: "opened" }),
      makeIssue({ id: 3, stage: "Done", stage_order: 5, state: "closed" }),
    ];

    const stages = getOverviewStages(issues);
    expect(stages).toEqual(["Architecture", "Review"]);
    expect(getBoardLanes(stages, issues)).toEqual(["Architecture", "Review", "Done"]);
    expect(getBoardLanes(stages, [issues[2]])).toEqual(["Done"]);
  });

  it("sorts parent issues before children with depth", () => {
    const issues = [
      makeIssue({ id: 13, iid: 3, parent_id: 2, title: "grandchild" }),
      makeIssue({ id: 11, iid: 1, parent_id: null, title: "root" }),
      makeIssue({ id: 15, iid: 5, parent_id: 99, title: "orphan" }),
      makeIssue({ id: 12, iid: 2, parent_id: 1, title: "child" }),
    ];

    const rows = sortIssuesHierarchy(issues);
    expect(rows.map((r) => [r.issue.iid, r.depth, r.childCount])).toEqual([
      [1, 0, 1],
      [2, 1, 1],
      [3, 2, 0],
      [5, 0, 0],
    ]);

    const parentWithChildIds = makeIssue({ id: 20, iid: 20, child_ids: [21, 22, 23] });
    expect(getChildTaskCount(parentWithChildIds)).toBe(3);
    expect(getChildTaskCount(parentWithChildIds, 1)).toBe(3);
  });

  it("resolves parent_id as a project-scoped iid, never as a global id", () => {
    const issues = [
      makeIssue({ id: 5, iid: 1, project_id: 1, title: "A" }),
      makeIssue({ id: 6, iid: 5, project_id: 2, title: "B" }),
      makeIssue({ id: 7, iid: 2, project_id: 2, parent_id: 5, title: "task" }),
    ];

    const rows = sortIssuesHierarchy(issues);
    expect(rows.map((r) => [r.issue.title, r.depth])).toEqual([
      ["A", 0],
      ["B", 0],
      ["task", 1],
    ]);
    expect(rows.find((r) => r.issue.title === "B")?.childCount).toBe(1);
    expect(rows.find((r) => r.issue.title === "A")?.childCount).toBe(0);
  });

  it("builds summary groups and lane priority counts, with the top priority only in the summary", () => {
    const issues = [
      makeIssue({ id: 1, stage: "Review", priority: "Unset", priority_rank: null }),
      makeIssue({ id: 2, stage: "Review", priority: "P2", priority_rank: 1 }),
      makeIssue({ id: 3, stage: "Review", priority: "P1", priority_rank: 0, quality_signals: ["MISSING_MILESTONE"] }),
      makeIssue({ id: 4, stage: "Done", state: "closed", priority: "P1", priority_rank: 0, closed_at: "2026-11-17T10:00:00Z" }),
    ];

    const laneCounts = computeLanePriorityCounts(issues, {}, ["P1", "P2"], "dark");
    expect(laneCounts.Review.map((e) => e.priority)).toEqual(["P1", "P2", "Unset"]);

    const summary = buildSummaryGroups(issues, {}, ["P1", "P2"], "dark");
    expect(summary[0].items.map((i) => [i.label, i.value])).toEqual([
      ["Open", 3],
    ]);
    expect(summary[1].heading).toBe("Top priority");
    expect(summary[1].items.map((i) => [i.label, i.value])).toEqual([["P1", 1]]);
    expect(summary[2].items.find((i) => i.itemId === "hint_missing_milestone")?.value).toBe(1);
    expect(summary[2].items.map((i) => i.itemId)).toEqual([
      "hint_missing_milestone",
      "hint_unassigned_owner",
      "hint_mixed_classification",
    ]);
  });

  it("shows no priority pill when the open issues only have an unset priority", () => {
    const issues = [
      makeIssue({ id: 1, priority: "Unset", priority_rank: null }),
      makeIssue({ id: 2, priority: "Unset", priority_rank: null }),
      makeIssue({ id: 3, state: "closed", priority: "P1", priority_rank: 0 }),
    ];

    const summary = buildSummaryGroups(issues, {}, ["P1", "P2"], "dark");

    expect(summary[1].items).toEqual([]);
  });

  it("adds a hint pill for each rule finding that flags an issue", () => {
    const issues = [
      makeIssue({ id: 1, quality_signals: ["MISSING_LABEL", "MISSING_FIELD"] }),
      makeIssue({ id: 2, quality_signals: ["MISSING_LABEL"] }),
      makeIssue({ id: 3, state: "closed", quality_signals: ["EXCEEDS_CYCLE_TIME"] }),
      makeIssue({ id: 4, state: "opened", quality_signals: ["EXCEEDS_CYCLE_TIME"] }),
    ];

    const hints = buildSummaryGroups(issues, {}, [], "dark")[2].items;

    expect(hints.slice(3).map((i) => [i.label, i.value, i.facets])).toEqual([
      ["Missing label", 2, { state: "opened", signal: "MISSING_LABEL" }],
      ["Missing field", 1, { state: "opened", signal: "MISSING_FIELD" }],
      ["Over cycle time", 1, { state: "closed", signal: "EXCEEDS_CYCLE_TIME" }],
    ]);
  });
});
