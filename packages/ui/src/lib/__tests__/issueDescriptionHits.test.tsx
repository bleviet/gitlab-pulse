import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import { getLocalDateKey, STANDUP_STORAGE_KEY } from "../standup";
import type { IssueFacets, IssueItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: () => Promise.resolve({ hits: [{ id: 2 }, { id: 3 }, { id: 1 }] }),
  fetchIssueTextSnippets: () =>
    Promise.resolve({ snippets: [{ id: 2, snippet: "…the \u0002gateway\u0003 config…" }] }),
}));

function makeIssue(id: number, title: string, over: Partial<IssueItem> = {}): IssueItem {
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
    assignee: "Ann",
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
    ...over,
  };
}

const issues = [
  makeIssue(1, "Zeta gateway"),
  makeIssue(2, "Alpha", { assignee: "Bob" }),
  makeIssue(3, "Beta"),
];

function renderPanel(facets: IssueFacets, viewMode: "table" | "board" = "table") {
  const onChangeFacets = vi.fn();
  render(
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
      onChangeFacets={onChangeFacets}
      onRemoveSidebarFilter={vi.fn()}
      onSetMilestone={vi.fn()}
      onClearAll={vi.fn()}
      onShowIssue={vi.fn()}
    />,
  );
  return onChangeFacets;
}

const rowTitles = () =>
  Array.from(document.querySelectorAll("tbody tr")).map((row) =>
    row.classList.contains("issue-group-row") ? "GROUP" : (row.querySelector(".issue-title-text")?.textContent ?? ""),
  );

describe("description hits are opt-in", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("shows only field matches and a notice with Show by default", async () => {
    const onChangeFacets = renderPanel({ query: "gateway" });
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Also found in 2 descriptions");
    expect(rowTitles()).toEqual(["Zeta gateway"]);
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
    fireEvent.click(within(notice).getByRole("button", { name: "Show" }));
    expect(onChangeFacets).toHaveBeenCalledWith({ query: "gateway", desc: true });
  });

  it("counts only the hits that pass the other facets", async () => {
    renderPanel({ query: "gateway", assignee: "bob" });
    expect(await screen.findByRole("status")).toHaveTextContent("Also found in 1 description");
  });

  it("appends the hits as a separate group with a group row, markers and excerpts", async () => {
    const onChangeFacets = renderPanel({ query: "gateway", desc: true });
    await waitFor(() => expect(rowTitles()).toEqual(["Zeta gateway", "GROUP", "Alpha", "Beta"]));
    expect(screen.getByText("Found in descriptions (2)")).toBeInTheDocument();
    expect(screen.getAllByText("in description")).toHaveLength(2);
    for (const marker of screen.getAllByText("in description")) {
      expect(marker.parentElement).toHaveClass("issue-snippet");
    }
    expect(screen.getByText("1–3 of 3")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(document.querySelector(".issue-snippet mark")?.textContent).toBe("gateway"));
    expect(screen.getByText("Including descriptions")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(onChangeFacets).toHaveBeenCalledWith({ query: "gateway" });
  });

  it("keeps the groups apart when the table is sorted", async () => {
    renderPanel({ query: "gateway", desc: true });
    await waitFor(() => expect(rowTitles()).toHaveLength(4));
    await waitFor(() => expect(document.querySelector(".issue-snippet")).not.toBeNull());
    const sort = screen.getByRole("button", { name: /Title/ });
    fireEvent.click(sort);
    expect(rowTitles()).toEqual(["Zeta gateway", "GROUP", "Alpha", "Beta"]);
    fireEvent.click(sort);
    expect(rowTitles()).toEqual(["Zeta gateway", "GROUP", "Beta", "Alpha"]);
  });

  it("never lists the hits on the board and hints at the table", async () => {
    renderPanel({ query: "gateway", desc: true }, "board");
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Also found in 2 descriptions");
    expect(notice).toHaveTextContent("Switch to the table to see them");
    expect(within(notice).queryByRole("button", { name: "Show" })).toBeNull();
    expect(document.querySelectorAll(".board-card")).toHaveLength(1);
    expect(document.querySelector(".lane-head-title small")?.textContent).toBe("1");
    expect(screen.getByText("Page 1 of 1 · 1 issue")).toBeInTheDocument();
  });

  it("shows no notice without hits for the query", () => {
    renderPanel({ query: "ab" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("counts covered issues without the hits on the board, with them in the table", async () => {
    localStorage.setItem(
      STANDUP_STORAGE_KEY,
      JSON.stringify({ date: getLocalDateKey(), coveredIds: [1, 2], activeId: null }),
    );
    renderPanel({ query: "gateway", desc: true }, "board");
    await screen.findByRole("status");
    expect(screen.getByText("1/1 covered")).toBeInTheDocument();
    cleanup();
    renderPanel({ query: "gateway", desc: true }, "table");
    await waitFor(() => expect(screen.getByText("2/3 covered")).toBeInTheDocument());
  });
});
