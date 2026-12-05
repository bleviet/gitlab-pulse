import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MergeRequestPanel } from "../../components/MergeRequestPanel";
import { useState } from "react";
import { NO_MERGE_REQUEST_FILTERS, type MergeRequestFilters, type MergeRequestSort } from "../mergeRequests";
import type { GitLabUser, IssueItem, MergeRequestItem } from "../types";
import { dispatchCommand } from "../vimKeys";
import { GITLAB, issue, mergeRequest } from "./listTestData";

const me: GitLabUser = { name: "Me", username: "me", avatar_url: null, web_url: null };

function Harness({
  mergeRequests,
  issues = [],
  user = null,
  scopeActive = false,
  onShowIssue = vi.fn(),
  onNotify,
}: {
  mergeRequests: MergeRequestItem[];
  issues?: IssueItem[];
  user?: GitLabUser | null;
  scopeActive?: boolean;
  onShowIssue?: (id: number) => void;
  onNotify?: (message: string) => void;
}) {
  const [filters, setFilters] = useState<MergeRequestFilters>(NO_MERGE_REQUEST_FILTERS);
  const [sort, setSort] = useState<MergeRequestSort | null>(null);
  return (
    <MergeRequestPanel
      mergeRequests={mergeRequests}
      issues={issues}
      filters={filters}
      onChangeFilters={setFilters}
      sort={sort}
      onChangeSort={setSort}
      me={user}
      controls={
        <button type="button" onClick={() => setFilters((f) => ({ ...f, mine: !f.mine }))}>
          mine
        </button>
      }
      scopeActive={scopeActive}
      onShowIssue={onShowIssue}
      onNotify={onNotify}
    />
  );
}

const titles = () =>
  within(screen.getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]?.textContent);

describe("MergeRequestPanel", () => {
  it("lists title with !iid and a Draft mark, project, author, reviewers and the date", () => {
    render(
      <Harness
        mergeRequests={[
          mergeRequest(5, {
            draft: true,
            reference: "grp/proj!5",
            reviewers: ["bob", "cy"],
            updated_at: "2026-03-04T10:00:00Z",
          }),
          mergeRequest(6, { reference: "other/repo!6", updated_at: "2026-01-01T00:00:00Z" }),
        ]}
      />,
    );

    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Title",
      "Project",
      "Author",
      "Reviewers",
      "Issues",
      "Updated",
    ]);
    const row = screen.getAllByRole("row")[1] as HTMLElement;
    const link = within(row).getByRole("link", { name: /!5/ });
    expect(link).toHaveAttribute("href", `${GITLAB}/g/p/-/merge_requests/5`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("title", "Merge request 5");
    expect(within(row).getByText("Draft")).toBeInTheDocument();
    expect(within(row).getByText("grp/proj")).toBeInTheDocument();
    expect(within(row).getByText("ann")).toBeInTheDocument();
    expect(within(row).getByText("bob, cy")).toBeInTheDocument();
    expect(within(row).getByText("Mar 4, 2026")).toBeInTheDocument();
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
  });

  it("leaves out the Project column when every merge request is of one project", () => {
    render(<Harness mergeRequests={[mergeRequest(1), mergeRequest(2)]} />);
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Title",
      "Author",
      "Reviewers",
      "Issues",
      "Updated",
    ]);
    const row = screen.getAllByRole("row")[1] as HTMLElement;
    expect(within(row).getAllByRole("cell")).toHaveLength(5);
    expect(within(row).queryByText("g/p")).toBeNull();
  });

  it("shows a draft without the prefix of its title, with the Draft mark", () => {
    render(<Harness mergeRequests={[mergeRequest(1, { draft: true, title: "Draft: Fix login" }), mergeRequest(2, { title: "Draft: Not a draft" })]} />);
    const row = screen.getAllByRole("row")[1] as HTMLElement;
    expect(within(row).getByRole("link", { name: /!1 Fix login$/ })).toHaveAttribute("title", "Fix login");
    expect(within(row).getByText("Draft")).toBeInTheDocument();
    expect(screen.getByText("Draft: Not a draft")).toBeInTheDocument();
  });

  it("links only http(s) URLs", () => {
    render(<Harness mergeRequests={[mergeRequest(1, { web_url: "javascript:alert(1)" })]} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Merge request 1")).toBeInTheDocument();
  });

  it("lists the issues of the dashboard as #iid and opens them in the drawer on a plain click", () => {
    const onShowIssue = vi.fn();
    render(
      <Harness
        mergeRequests={[mergeRequest(1, { issue_ids: [11, 12, 99] })]}
        issues={[issue(11, { iid: 3, title: "Login fails" }), issue(12, { iid: 4 })]}
        onShowIssue={onShowIssue}
      />,
    );

    const first = screen.getByRole("link", { name: "#3" });
    expect(first).toHaveAttribute("title", "Login fails");
    expect(screen.getByRole("link", { name: "#4" })).toBeInTheDocument();
    expect(screen.queryByText(/99/)).toBeNull();
    expect(fireEvent.click(first, { ctrlKey: true })).toBe(true);
    expect(onShowIssue).not.toHaveBeenCalled();
    expect(fireEvent.click(first)).toBe(false);
    expect(onShowIssue).toHaveBeenCalledWith(11);
  });

  it("sorts by a header, cycles to the opposite direction and back to the payload order", () => {
    render(
      <Harness
        mergeRequests={[
          mergeRequest(1, { title: "Beta" }),
          mergeRequest(2, { title: "Alpha" }),
          mergeRequest(3, { title: "Gamma" }),
        ]}
      />,
    );
    const header = () => screen.getByRole("columnheader", { name: "Title" });
    expect(titles().map((t) => t?.replace(/^!\d+/, ""))).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(header()).toHaveAttribute("aria-sort", "none");

    fireEvent.click(within(header()).getByRole("button"));
    expect(header()).toHaveAttribute("aria-sort", "ascending");
    expect(titles().map((t) => t?.replace(/^!\d+/, ""))).toEqual(["Alpha", "Beta", "Gamma"]);
    fireEvent.click(within(header()).getByRole("button"));
    expect(header()).toHaveAttribute("aria-sort", "descending");
    expect(titles().map((t) => t?.replace(/^!\d+/, ""))).toEqual(["Gamma", "Beta", "Alpha"]);
    fireEvent.click(within(header()).getByRole("button"));
    expect(titles().map((t) => t?.replace(/^!\d+/, ""))).toEqual(["Beta", "Alpha", "Gamma"]);
  });

  it("searches title, project and people, counts, and clears", () => {
    render(
      <Harness
        mergeRequests={[
          mergeRequest(1, { title: "Login", reviewers: ["bob"] }),
          mergeRequest(2, { reference: "g/q!2", author: "bob" }),
          mergeRequest(3, { title: "Logout" }),
        ]}
      />,
    );
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "log" } });
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "log bob" } });
    expect(screen.getByText("1 merge request")).toBeInTheDocument();
    expect(screen.getByText("Login")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search merge requests" })).toHaveValue("");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "g/q" } });
    expect(screen.getByText("1 merge request")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "bob" } });
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("filters by Mine once the user is known", () => {
    render(
      <Harness
        user={me}
        mergeRequests={[mergeRequest(1, { author: "me" }), mergeRequest(2), mergeRequest(3, { reviewers: ["me"] })]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "mine" }));
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear all" })).toBeInTheDocument();
  });

  it("shows Mine as a chip that removes it", () => {
    render(<Harness user={me} mergeRequests={[mergeRequest(1, { author: "me" }), mergeRequest(2)]} />);
    expect(screen.queryByRole("button", { name: "Mine: @me" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "mine" }));
    fireEvent.click(screen.getByRole("button", { name: "Mine: @me" }));
    expect(screen.queryByRole("button", { name: "Mine: @me" })).toBeNull();
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
  });

  it("says that the scope and the charts do not filter it, only while a scope filter is active", () => {
    const { rerender } = render(<Harness mergeRequests={[mergeRequest(1)]} />);
    expect(screen.queryByRole("note")).toBeNull();
    rerender(<Harness mergeRequests={[mergeRequest(1)]} scopeActive />);
    expect(screen.getByRole("note")).toHaveTextContent("The scope and the charts do not filter this list.");
  });

  it("says why it is empty", () => {
    const { unmount } = render(<Harness mergeRequests={[]} />);
    expect(screen.getByText("No open merge requests.")).toBeInTheDocument();
    unmount();
    render(<Harness mergeRequests={[mergeRequest(1)]} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "zzz" } });
    expect(screen.getByText("No matching merge requests.")).toBeInTheDocument();
    expect(screen.getByText("0 of 0")).toBeInTheDocument();
  });

  it("pages 1,000 merge requests with titles of 255 characters, rendering one page of rows", () => {
    const long = "x".repeat(255);
    const many = Array.from({ length: 1000 }, (_, i) => mergeRequest(i + 1, { title: `${i + 1} ${long}` }));
    render(<Harness mergeRequests={many} />);

    expect(screen.getByText("1,000 merge requests")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(21);
    expect(screen.getByText("1–20 of 1,000")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: new RegExp(`^!1 1 ${long}$`) })).toHaveAttribute("title", `1 ${long}`);

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("21–40 of 1,000")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(21);
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText("1–20 of 1,000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(screen.queryByRole("group", { name: "Rows per page" })).toBeNull();
  });

  it("goes back to the first page when a filter changes", () => {
    const many = Array.from({ length: 45 }, (_, i) => mergeRequest(i + 1, { title: i < 40 ? `Alpha${i}` : `Beta${i}` }));
    render(<Harness mergeRequests={many} />);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("21–40 of 45")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "alpha" } });
    expect(screen.getByText("1–20 of 40")).toBeInTheDocument();
  });

  it("is reachable with the keyboard: every control is a native button, link or field", () => {
    render(<Harness mergeRequests={[mergeRequest(1, { issue_ids: [11] })]} issues={[issue(11)]} />);
    for (const header of screen.getAllByRole("columnheader")) {
      const button = within(header).getByRole("button");
      button.focus();
      expect(button).toHaveFocus();
    }
    expect(screen.getByRole("searchbox")).not.toHaveAttribute("tabindex", "-1");
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
  });
});

describe("MergeRequestPanel filter keys", () => {
  const search = () => screen.getByRole("searchbox", { name: "Search merge requests" });
  const press = (id: "filter.removeLast" | "filter.clearAll") => act(() => void dispatchCommand(id));

  it("x removes the Mine chip first, then the search text, then says there is nothing left", () => {
    const onNotify = vi.fn();
    render(<Harness user={me} onNotify={onNotify} mergeRequests={[mergeRequest(1, { author: "me", title: "Login" }), mergeRequest(2)]} />);
    fireEvent.change(search(), { target: { value: "login" } });
    fireEvent.click(screen.getByRole("button", { name: "mine" }));
    expect(screen.getByRole("button", { name: /Mine: @me/ })).toBeInTheDocument();

    press("filter.removeLast");
    expect(screen.queryByRole("button", { name: /Mine: @me/ })).toBeNull();
    expect(search()).toHaveValue("login");

    press("filter.removeLast");
    expect(search()).toHaveValue("");
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();

    press("filter.removeLast");
    expect(onNotify).toHaveBeenCalledWith("No filter to remove");
  });

  it("X clears the search and Mine at once", () => {
    const onNotify = vi.fn();
    render(<Harness user={me} onNotify={onNotify} mergeRequests={[mergeRequest(1, { author: "me", title: "Login" }), mergeRequest(2)]} />);
    fireEvent.change(search(), { target: { value: "login" } });
    fireEvent.click(screen.getByRole("button", { name: "mine" }));

    press("filter.clearAll");
    expect(search()).toHaveValue("");
    expect(screen.queryByRole("button", { name: /Mine: @me/ })).toBeNull();
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();

    press("filter.clearAll");
    expect(onNotify).toHaveBeenCalledWith("No filter to clear");
  });
});
