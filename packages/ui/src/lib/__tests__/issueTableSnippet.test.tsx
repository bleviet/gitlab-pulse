import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IssueTable } from "../../components/IssueTable";
import type { IssueItem } from "../types";

function makeIssue(id: number, title: string): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title,
    state: "opened",
    created_at: "2026-11-01T00:00:00+00:00",
    updated_at: "2026-11-02T00:00:00+00:00",
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "",
    milestone: "",
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 1,
    cycle_time: null,
    is_stale: false,
    issue_type: "Bug",
    impact: "High",
    priority: "P1",
    priority_rank: 0,
    team: "default",
    stage: "Review",
    stage_type: "waiting",
    stage_order: 1,
    days_in_stage: 1,
    quality_signals: [],
    quality_hints: [],
  };
}

function renderTable(snippets?: ReadonlyMap<number, string>, onPageIssueIds?: (ids: number[]) => void) {
  return render(
    <IssueTable
      issues={[makeIssue(1, "By title"), makeIssue(2, "By description")]}
      facets={{}}
      snippets={snippets}
      labelStyles={{}}
      palette={{}}
      priorityOrder={[]}
      theme="dark"
      pageStart={0}
      pageStop={10}
      coveredIds={new Set()}
      activeIssueId={null}
      onOpenIssue={vi.fn()}
      onShowIssue={vi.fn()}
      onToggleCovered={vi.fn()}
      onPageIssueIds={onPageIssueIds}
    />,
  );
}

describe("IssueTable description snippets", () => {
  it("shows the excerpt under the title of the issues that have one", () => {
    const { container } = renderTable(new Map([[2, "…the \u0002gate\u0003way…"]]));
    const rows = container.querySelectorAll("tbody tr");
    expect(rows[0]?.querySelector(".issue-snippet")).toBeNull();
    expect(rows[1]?.querySelector(".issue-snippet")).toHaveTextContent("…the gateway…");
    expect(rows[1]?.querySelector(".issue-snippet mark")?.textContent).toBe("gate");
  });

  it("shows no excerpt without snippets", () => {
    const { container } = renderTable();
    expect(container.querySelector(".issue-snippet")).toBeNull();
  });

  it("reports the issue ids of the rows on the page, in row order", () => {
    const onPageIssueIds = vi.fn();
    const { rerender } = renderTable(undefined, onPageIssueIds);
    expect(onPageIssueIds).toHaveBeenCalledTimes(1);
    expect(onPageIssueIds).toHaveBeenLastCalledWith([1, 2]);

    rerender(
      <IssueTable
        issues={[makeIssue(1, "By title"), makeIssue(2, "By description")]}
        facets={{}}
        labelStyles={{}}
        palette={{}}
        priorityOrder={[]}
        theme="dark"
        pageStart={0}
        pageStop={10}
        coveredIds={new Set()}
        activeIssueId={null}
        onOpenIssue={vi.fn()}
        onShowIssue={vi.fn()}
        onToggleCovered={vi.fn()}
        onPageIssueIds={onPageIssueIds}
      />,
    );
    expect(onPageIssueIds).toHaveBeenCalledTimes(1);
  });
});
