import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import type { IssueFacets, IssueItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: () => Promise.resolve({ hits: [] }),
  fetchIssueTextSnippets: () => Promise.resolve({ snippets: [] }),
}));

function makeIssue(id: number, title: string, state: "opened" | "closed", stage: string): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title,
    state,
    created_at: "2026-11-01T00:00:00+00:00",
    updated_at: "2026-11-02T00:00:00+00:00",
    closed_at: state === "closed" ? "2026-11-03T00:00:00+00:00" : null,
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
    stage,
    stage_type: "waiting",
    stage_order: 1,
    days_in_stage: 1,
    quality_signals: [],
    quality_hints: [],
  };
}

const issues = [
  makeIssue(1, "Alpha open", "opened", "Review"),
  makeIssue(2, "Beta open", "opened", "Backlog"),
  makeIssue(3, "Gamma closed", "closed", "Done"),
  makeIssue(4, "Delta closed", "closed", "Review"),
  makeIssue(5, "Delta again closed", "closed", "Done"),
];

function panel(
  facets: IssueFacets,
  viewMode: "table" | "board",
  items: IssueItem[],
  onChangeFacets: (next: IssueFacets) => void,
) {
  return (
    <IssuePanel
      issues={items}
      overviewStages={["Backlog", "Review", "Done"]}
      facets={facets}
      globalFilters={{ team: "All", context: "All", milestone: "All", startDate: "", endDate: "", preset: "all" }}
      defaultStartDate=""
      defaultEndDate=""
      chartsVisible={false}
      viewMode={viewMode}
      labelStyles={{}}
      palette={{}}
      priorityOrder={[]}
      theme="dark"
      valueMode="count"
      onChangeViewMode={vi.fn()}
      onChangeFacets={onChangeFacets}
      onRemoveSidebarFilter={vi.fn()}
      onSetMilestone={vi.fn()}
      onClearAll={vi.fn()}
      onShowIssue={vi.fn()}
    />
  );
}

describe("issue toolbar rows", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("puts the controls in the first row and the filter chips and pager in the second", () => {
    const { container } = render(panel({ stage: "Review" }, "table", issues, vi.fn()));
    const controls = container.querySelector<HTMLElement>(".issue-toolbar-row--controls");
    const status = container.querySelector<HTMLElement>(".issue-toolbar-row--status");
    expect(controls).not.toBeNull();
    expect(status).not.toBeNull();
    if (!controls || !status) return;

    expect(within(controls).getByRole("group", { name: "Issue state" })).toBeInTheDocument();
    expect(within(controls).getByRole("combobox")).toBeInTheDocument();
    expect(within(controls).getByRole("group", { name: "Issue display mode" })).toBeInTheDocument();
    expect(within(controls).queryByTitle("Remove filter")).toBeNull();
    expect(controls.querySelector(".issue-pager")).toBeNull();

    expect(within(status).getByTitle("Remove filter")).toHaveTextContent("Review");
    expect(within(status).getByRole("button", { name: "Clear all" })).toBeInTheDocument();
    expect(status.querySelector(".issue-pager .issue-count-caption")).not.toBeNull();
    expect(within(status).queryByRole("group", { name: "Issue display mode" })).toBeNull();
    expect(within(status).queryByRole("combobox")).toBeNull();
  });
});
