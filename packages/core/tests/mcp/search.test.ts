import { describe, expect, it } from "vitest";

import type { IssueItem } from "../../src/dashboard/types.js";
import { matchIssues } from "../../src/mcp/search.js";

function makeIssue(id: number, partial: Partial<IssueItem> = {}): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title: "Stabilize auth redirect",
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-02-28T00:00:00Z",
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "alice",
    milestone: "M1",
    milestone_id: 1,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 5,
    cycle_time: null,
    is_stale: false,
    issue_type: null,
    impact: null,
    priority: "P2",
    priority_rank: 1,
    team: "core",
    stage: "Review",
    stage_type: "waiting",
    stage_order: 1,
    days_in_stage: 4,
    quality_signals: [],
    quality_hints: [],
    ...partial,
  };
}

describe("matchIssues label names with spaces", () => {
  const issues = [
    makeIssue(1, { labels: ["workflow::In Progress"] }),
    makeIssue(2, { labels: ["workflow::Done"] }),
  ];
  const ids = (query: string, items = issues) => matchIssues(items, query).map((i) => i.id);

  it("matches a scoped label whose name has a space", () => {
    expect(ids("workflow::In Progress")).toEqual([1]);
  });

  it("matches with a leading ~ and any case", () => {
    expect(ids("~workflow::in progress")).toEqual([1]);
  });

  it("treats following words that are not part of a label as text", () => {
    expect(ids("workflow::In Progress auth")).toEqual([1]);
    expect(ids("workflow::Done progress")).toEqual([]);
  });

  it("prefers the longest known label name", () => {
    const items = [
      makeIssue(1, { labels: ["workflow::in"] }),
      makeIssue(2, { labels: ["workflow::in", "workflow::in progress"] }),
      makeIssue(3, { labels: ["workflow::in progress"] }),
    ];
    expect(ids("workflow::in progress", items)).toEqual([2, 3]);
  });

  it("finds a context with a space", () => {
    const items = [makeIssue(1, { contexts: ["team::core platform"] }), makeIssue(2)];
    expect(ids("team::core platform", items)).toEqual([1]);
  });
});
