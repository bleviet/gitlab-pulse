import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import { dispatchCommand } from "../vimKeys";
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

function renderPanel(facets: IssueFacets, viewMode: "table" | "board" = "table", items: IssueItem[] = issues) {
  const onChangeFacets = vi.fn();
  render(panel(facets, viewMode, items, onChangeFacets));
  return onChangeFacets;
}

const stateGroup = () => screen.getByRole("group", { name: "Issue state" });
const stateButton = (name: RegExp) => within(stateGroup()).getByRole("button", { name });

describe("issue state switch", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("presses Open by default and shows no counts", () => {
    renderPanel({});
    expect(stateButton(/^Open/)).toHaveTextContent(/^Open$/);
    expect(stateButton(/^Closed/)).toHaveTextContent(/^Closed$/);
    expect(stateButton(/^All/)).toHaveTextContent(/^All$/);
    expect(stateButton(/^Open/)).toHaveAttribute("aria-pressed", "true");
    expect(stateButton(/^Closed/)).toHaveAttribute("aria-pressed", "false");
    expect(stateButton(/^All/)).toHaveAttribute("aria-pressed", "false");
  });

  it("presses the button of the state facet", () => {
    renderPanel({ state: "closed" });
    expect(stateButton(/^Closed/)).toHaveAttribute("aria-pressed", "true");
    expect(stateButton(/^Open/)).toHaveAttribute("aria-pressed", "false");
  });

  it("sets Closed and All, removes the state for Open, and keeps the other facets", () => {
    const onChangeFacets = renderPanel({ priority: "P1" });
    fireEvent.click(stateButton(/^Closed/));
    expect(onChangeFacets).toHaveBeenLastCalledWith({ priority: "P1", state: "closed" });
    fireEvent.click(stateButton(/^All/));
    expect(onChangeFacets).toHaveBeenLastCalledWith({ priority: "P1", state: "all" });
    cleanup();
    const onChangeFromClosed = renderPanel({ priority: "P1", state: "closed" });
    fireEvent.click(stateButton(/^Open/));
    expect(onChangeFromClosed).toHaveBeenLastCalledWith({ priority: "P1" });
  });

  it("cycles Open, Closed and All with the state.cycle command (S) and keeps the other facets", () => {
    const fromOpen = renderPanel({ priority: "P1" });
    act(() => void dispatchCommand("state.cycle", "S"));
    expect(fromOpen).toHaveBeenLastCalledWith({ priority: "P1", state: "closed" });
    cleanup();
    const fromClosed = renderPanel({ priority: "P1", state: "closed" });
    act(() => void dispatchCommand("state.cycle", "S"));
    expect(fromClosed).toHaveBeenLastCalledWith({ priority: "P1", state: "all" });
    cleanup();
    const fromAll = renderPanel({ priority: "P1", state: "all" });
    act(() => void dispatchCommand("state.cycle", "S"));
    expect(fromAll).toHaveBeenLastCalledWith({ priority: "P1" });
  });

  it("keeps the open search semantics: an exact closed match does not hide a fuzzy open match", () => {
    const items = [
      makeIssue(1, "Parser crash", "opened", "Review"),
      makeIssue(2, "Fix parsr typo", "closed", "Done"),
    ];
    renderPanel({ query: "parsr" }, "table", items);
    expect(screen.getByText("Parser crash")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("finds closed matches with the closed search's own fuzzy fallback", () => {
    const items = [
      makeIssue(1, "Unrelated open", "opened", "Review"),
      makeIssue(2, "Parser crash", "closed", "Done"),
    ];
    renderPanel({ query: "parsr" }, "table", items);
    expect(screen.getByRole("status")).toHaveTextContent("No open issues match. 1 closed issue matches:");
  });

  it.each(["table", "board"] as const)("hints at closed matches when no open issue matches (%s)", (view) => {
    const onChangeFacets = renderPanel({ query: "Gamma" }, view);
    expect(screen.getByRole("status")).toHaveTextContent("No open issues match. 1 closed issue matches:");
    expect(screen.queryByText("No matching issues.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show closed issues" }));
    expect(onChangeFacets).toHaveBeenLastCalledWith({ query: "Gamma", state: "closed" });
  });

  it("shows the hint only once the query has settled", async () => {
    vi.useFakeTimers();
    try {
      const onChangeFacets = vi.fn();
      const { rerender } = render(panel({ query: "Gam" }, "table", issues, onChangeFacets));
      rerender(panel({ query: "Gamma" }, "table", issues, onChangeFacets));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(249);
      });
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByText("No matching issues.")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole("status")).toHaveTextContent("No open issues match. 1 closed issue matches:");
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the plural for several closed matches", () => {
    renderPanel({ query: "Delta" });
    expect(screen.getByRole("status")).toHaveTextContent("No open issues match. 2 closed issues match:");
  });

  it("shows no hint when open issues match", () => {
    renderPanel({ query: "Alpha" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Alpha open")).toBeInTheDocument();
  });

  it("shows no hint when the state is already closed", () => {
    renderPanel({ query: "Gamma", state: "closed" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Gamma closed")).toBeInTheDocument();
  });

  it("shows the plain empty message when nothing matches in any state", () => {
    renderPanel({ query: "Nothing" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("No matching issues.")).toBeInTheDocument();
  });
});
