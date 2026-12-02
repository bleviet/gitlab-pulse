import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import type { IssueFacets, IssueItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: () => Promise.resolve({ hits: [] }),
  fetchIssueTextSnippets: () => Promise.resolve({ snippets: [] }),
}));

function makeIssue(id: number, over: Partial<IssueItem> = {}): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title: `Issue ${id}`,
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
    assignee: "Ann Lee",
    milestone: "v1",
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
    ...over,
  };
}

const issues = [
  makeIssue(1, { contexts: ["proj::a"] }),
  makeIssue(2, { assignee: "Unassigned", milestone: null }),
];

function renderPanel(viewMode: "table" | "board", initial: IssueFacets = {}) {
  const handlers = {
    onChangeFacets: vi.fn(),
    onSetMilestone: vi.fn(),
    onShowIssue: vi.fn(),
  };
  function Harness() {
    const [facets, setFacets] = useState<IssueFacets>(initial);
    return (
      <IssuePanel
        issues={issues}
        overviewStages={["Review"]}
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
        onChangeFacets={(next) => {
          handlers.onChangeFacets(next);
          setFacets(next);
        }}
        onRemoveSidebarFilter={vi.fn()}
        onSetMilestone={handlers.onSetMilestone}
        onClearAll={vi.fn()}
        onShowIssue={handlers.onShowIssue}
      />
    );
  }
  render(<Harness />);
  return handlers;
}

describe("filter from what you see", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("filters by assignee from a table cell, also Unassigned, without opening the issue", () => {
    const h = renderPanel("table", { stage: "Review" });
    fireEvent.click(screen.getByRole("button", { name: "Ann Lee" }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ stage: "Review", assignee: "Ann Lee" });
    expect(h.onShowIssue).not.toHaveBeenCalled();
  });

  it("filters by Unassigned too", () => {
    const h = renderPanel("table");
    expect(screen.getAllByTitle("Filter by this assignee")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ assignee: "Unassigned" });
    expect(h.onShowIssue).not.toHaveBeenCalled();
  });

  it("sets the global milestone from a table cell, and has no button for an empty milestone", () => {
    const h = renderPanel("table");
    expect(screen.getAllByTitle("Filter by this milestone")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "v1" }));
    expect(h.onSetMilestone).toHaveBeenCalledWith("v1");
    expect(h.onShowIssue).not.toHaveBeenCalled();
  });

  it("filters by label from the context pill", () => {
    const h = renderPanel("table");
    fireEvent.click(screen.getByTitle("Filter by this label"));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ label: "proj::a" });
    expect(h.onShowIssue).not.toHaveBeenCalled();
  });

  it("filters by assignee from a board card", () => {
    const h = renderPanel("board");
    fireEvent.click(screen.getByRole("button", { name: "Ann Lee" }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ assignee: "Ann Lee" });
    expect(h.onShowIssue).not.toHaveBeenCalled();
  });
});

describe("search suggestions in the panel", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  const search = () => screen.getByRole("combobox", { name: "Search issues" });

  it("sets the assignee facet and keeps the rest of the text as the query", () => {
    const h = renderPanel("table");
    act(() => search().focus());
    fireEvent.change(search(), { target: { value: "fix @ann" } });
    fireEvent.click(screen.getByRole("option", { name: /Ann Lee/ }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ query: "fix", assignee: "Ann Lee" });
  });

  it("drops the query when the picked token was all of it", () => {
    const h = renderPanel("table", { query: "x", desc: true });
    fireEvent.change(search(), { target: { value: "~proj" } });
    fireEvent.click(screen.getByRole("option", { name: /proj::a/ }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({ label: "proj::a" });
  });

  it("sets the global milestone filter for a milestone", () => {
    const h = renderPanel("table");
    fireEvent.change(search(), { target: { value: "%v" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(h.onSetMilestone).toHaveBeenCalledWith("v1");
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({});
  });

  it("clears the description option together with the query", () => {
    const h = renderPanel("table", { query: "abc", desc: true });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(h.onChangeFacets).toHaveBeenLastCalledWith({});
  });
});
