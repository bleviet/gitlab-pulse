import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import { mergeRequestsByIssue } from "../mergeRequests";
import { DEFAULT_LAYOUT, serializeLayout, TABLE_COLUMNS_STORAGE_KEY, toggleColumn } from "../tableColumns";
import type { MergeRequestItem } from "../types";
import { issue, mergeRequest } from "./listTestData";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: () => Promise.resolve({ hits: [] }),
  fetchIssueTextSnippets: () => Promise.resolve({ snippets: [] }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function renderTable(mergeRequests: MergeRequestItem[], onShowIssue = vi.fn()) {
  render(
    <IssuePanel
      issues={[issue(1, { title: "One" }), issue(2, { title: "Two" }), issue(3, { title: "Three" })]}
      overviewStages={["Review"]}
      facets={{}}
      globalFilters={{ team: "All", context: "All", milestone: "All", startDate: "", endDate: "", preset: "all" }}
      defaultStartDate=""
      defaultEndDate=""
      chartsVisible={false}
      viewMode="table"
      labelStyles={{}}
      palette={{}}
      priorityOrder={[]}
      theme="dark"
      valueMode="count"
      onChangeViewMode={vi.fn()}
      onChangeFacets={vi.fn()}
      onRemoveSidebarFilter={vi.fn()}
      onSetMilestone={vi.fn()}
      onClearAll={vi.fn()}
      onShowIssue={onShowIssue}
      mergeRequests={mergeRequestsByIssue(mergeRequests)}
      listControls={<span>switch</span>}
    />,
  );
  return onShowIssue;
}

const showColumn = () =>
  localStorage.setItem(TABLE_COLUMNS_STORAGE_KEY, serializeLayout(toggleColumn(DEFAULT_LAYOUT, "merge_requests")));

const cell = (issueId: number) => {
  const index = screen.getAllByRole("columnheader").findIndex((th) => th.textContent === "Merge requests");
  return document.querySelector(`tr[data-issue-id="${issueId}"]`)?.querySelectorAll("td")[index] as HTMLElement;
};

describe("the Merge requests column", () => {
  it("is hidden by default", () => {
    renderTable([mergeRequest(1, { issue_ids: [1] })]);
    expect(screen.queryByRole("columnheader", { name: "Merge requests" })).toBeNull();
  });

  it("lists the merge requests of an issue as !iid links to GitLab with the full title as tooltip", () => {
    showColumn();
    renderTable(
      [
        mergeRequest(10, { issue_ids: [1], title: "Fix everything in the login flow" }),
        mergeRequest(11, { issue_ids: [1], draft: true }),
      ],
    );

    const links = within(cell(1)).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["!10", "!11"]);
    expect(links[0]).toHaveAttribute("href", "https://gitlab.example.com/g/p/-/merge_requests/10");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[0]).toHaveAttribute("title", "Fix everything in the login flow");
    expect(links[0]).not.toHaveClass("is-draft");
    expect(links[1]).toHaveClass("is-draft");
    expect(within(cell(2)).queryByRole("link")).toBeNull();
    expect(cell(2)).toHaveTextContent("—");
  });

  it("shows the first three and +n, and a click on a link does not open the drawer", () => {
    showColumn();
    const onShowIssue = vi.fn();
    renderTable(
      [10, 11, 12, 13, 14].map((id) => mergeRequest(id, { issue_ids: [1] })),
      onShowIssue,
    );

    expect(within(cell(1)).getAllByRole("link").map((a) => a.textContent)).toEqual(["!10", "!11", "!12"]);
    expect(cell(1)).toHaveTextContent("+2");
    // The desktop app and VS Code open links from a handler on the document, so the click must reach it.
    const reached = vi.fn();
    document.addEventListener("click", reached);
    fireEvent.click(within(cell(1)).getByRole("link", { name: "!10" }));
    document.removeEventListener("click", reached);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(onShowIssue).not.toHaveBeenCalled();
  });

  it("sorts by the number of merge requests", () => {
    showColumn();
    renderTable([mergeRequest(10, { issue_ids: [2] }), mergeRequest(11, { issue_ids: [2, 3] })]);

    const titles = () => Array.from(document.querySelectorAll("tbody tr .issue-title-text")).map((el) => el.textContent);
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Merge requests" })).getByRole("button"));
    const first = titles();
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Merge requests" })).getByRole("button"));
    const second = titles();
    expect(first).toEqual(["Two", "Three", "One"]);
    expect(second).toEqual(["One", "Three", "Two"]);
  });

  it("shows the switch first in the toolbar", () => {
    renderTable([]);
    expect(screen.getByText("switch")).toBeInTheDocument();
  });
});

describe("the Merge requests column title", () => {
  it("shows a draft's title without its prefix as the tooltip", () => {
    showColumn();
    renderTable([mergeRequest(10, { issue_ids: [1], draft: true, title: "[Draft] Fix login" })]);
    expect(within(cell(1)).getByRole("link")).toHaveAttribute("title", "Fix login");
  });
});
