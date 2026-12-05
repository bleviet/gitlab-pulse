import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { ApiError } from "../transport";
import { clearGitLabToken, GITLAB_TOKEN_STORAGE_KEY, setGitLabToken } from "../gitlabToken";
import { setHost, type InsightsHost } from "../host";
import { dispatchCommand } from "../vimKeys";
import type { DashboardPayload, GitLabUser } from "../types";
import { deferred, issue, mergeRequest, todo } from "./listTestData";

const fetchDashboard = vi.fn();
const fetchMe = vi.fn();
const fetchTodos = vi.fn();
const fetchGitLabUser = vi.fn();
const markTodoDone = vi.fn();
const demo = vi.hoisted(() => ({ on: false }));

vi.mock("../api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api")>();
  return {
    ...original,
    get IS_DEMO() {
      return demo.on;
    },
    fetchDashboard: () => fetchDashboard(),
    fetchAdminStatus: async () => ({ authenticated: false }),
    fetchRules: () => new Promise(() => undefined),
    fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
    fetchMe: () => fetchMe(),
    fetchTodos: () => fetchTodos(),
    fetchGitLabUser: (token?: string | null) => fetchGitLabUser(token),
    markTodoDone: (id: number) => markTodoDone(id),
    searchIssueTextIds: async () => ({ hits: [] }),
    fetchIssueTextSnippets: async () => ({ snippets: [] }),
  };
});

vi.mock("../../components/IssueDrawer", () => ({ IssueDrawer: () => <div data-testid="issue-drawer" /> }));
vi.mock("../../components/OverviewWorkspace", () => ({
  OverviewWorkspace: ({
    issuePanel,
    onSetChartFilter,
    onSelectMilestone,
  }: {
    issuePanel: React.ReactNode;
    onSetChartFilter: (id: string, facets: Record<string, string>) => void;
    onSelectMilestone: (title: string) => void;
  }) => (
    <div>
      <button type="button" onClick={() => onSetChartFilter("stage_bar_0", { stage: "Review" })}>
        chart: Review
      </button>
      <button type="button" onClick={() => onSelectMilestone("v1")}>
        chart: milestone
      </button>
      {issuePanel}
    </div>
  ),
}));

const me: GitLabUser = { name: "Me", username: "me", avatar_url: null, web_url: null };

const payload = {
  issues: [issue(1, { assignee: "me" }), issue(2, { assignee: "ann" })],
  merge_requests: [
    mergeRequest(10, { author: "me", issue_ids: [1] }),
    mergeRequest(11, { author: "ann", reviewers: ["bob"] }),
    mergeRequest(12, { author: "ann", assignees: ["me"] }),
  ],
  filter_options: { teams: ["Core"], contexts: [], milestones: ["v1"], min_date: "2026-01-01", max_date: "2026-01-31" },
  label_styles: {},
  stages: [],
  palettes: { light: {}, dark: {}, priority_order: [] },
  sync_status: { status: "ok", last_sync: "now", projects: [] },
  version: "1",
  generated_at: "2026-01-02T00:00:00Z",
} as unknown as DashboardPayload;

const switchButton = (name: string) => within(screen.getByRole("group", { name: "List" })).getByRole("button", { name });
const account = () => screen.getByRole("button", { name: /^Account:/ });
const knownUser = () => waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: @me"));
const mineIssues = () => screen.queryByRole("button", { name: /Assignee: me/ });
const pressM = () => act(() => void dispatchCommand("list.mine"));
const goTodos = () => act(() => void dispatchCommand("view.todos"));
/** An item of the account menu; the menu is opened first when it is closed. */
const pick = (name: string) => {
  if (!screen.queryByRole("menu")) fireEvent.click(account());
  fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${name}`) }));
};

async function show(search = "") {
  window.history.replaceState(null, "", `/${search}`);
  render(<App />);
  await screen.findByRole("group", { name: "List" });
}

beforeEach(() => {
  demo.on = false;
  clearGitLabToken();
  window.history.replaceState(null, "", "/");
  fetchDashboard.mockReset().mockResolvedValue(payload);
  fetchMe.mockReset().mockResolvedValue(me);
  fetchTodos.mockReset().mockResolvedValue({ items: [todo(1)], more: false });
  fetchGitLabUser.mockReset().mockResolvedValue({ ...me, scopes: null });
  markTodoDone.mockReset();
});

afterEach(() => {
  setHost(null);
  clearGitLabToken();
  window.history.replaceState(null, "", "/");
});

describe("the switch between the lists", () => {
  it("is first in the toolbar of the issues, with Issues pressed and no list in the URL", async () => {
    setGitLabToken("glpat-a");
    await show();

    expect(screen.getAllByRole("button", { name: /^(Issues|Merge requests|To-dos)$/ }).map((b) => b.textContent)).toEqual([
      "Issues",
      "Merge requests",
    ]);
    expect(switchButton("Issues")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("shows the merge requests and the to-dos, keeps the choice in the URL, and mounts only the active list", async () => {
    setGitLabToken("glpat-a");
    await show();

    fireEvent.click(switchButton("Merge requests"));
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Issues" })).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(4);
    await waitFor(() => expect(window.location.search).toBe("?list=merge-requests"));
    expect(fetchTodos).not.toHaveBeenCalled();

    goTodos();
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(fetchTodos).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(window.location.search).toBe("?list=todos"));
    expect(screen.queryByRole("region", { name: "Merge requests" })).toBeNull();

    fireEvent.click(switchButton("Issues"));
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("opens on the list the URL names, and on the back button", async () => {
    await show("?list=merge-requests");
    expect(switchButton("Merge requests")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Merge requests" })).toBeInTheDocument();

    window.history.replaceState(null, "", "/");
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
  });

  it("keeps the filters of the merge requests when switching away and back", async () => {
    await show("?list=merge-requests");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search merge requests" }), { target: { value: "bob" } });
    expect(screen.getByText("1 merge request")).toBeInTheDocument();

    fireEvent.click(switchButton("Issues"));
    fireEvent.click(switchButton("Merge requests"));
    expect(screen.getByRole("searchbox", { name: "Search merge requests" })).toHaveValue("bob");
    expect(screen.getByText("1 merge request")).toBeInTheDocument();
  });

  it("goes back to the issues on a chart click", async () => {
    await show("?list=todos");
    fireEvent.click(screen.getByRole("button", { name: "chart: Review" }));
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(switchButton("Issues")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Stage: Review/ })).toBeInTheDocument();

    fireEvent.click(switchButton("Merge requests"));
    fireEvent.click(screen.getByRole("button", { name: "chart: milestone" }));
    expect(await screen.findByText("No issues match the current filters.")).toBeInTheDocument();
    expect(switchButton("Issues")).toHaveAttribute("aria-pressed", "true");
  });

  it.each(["view.table", "view.board"] as const)("goes back to the issues on the %s command", async (command) => {
    await show("?list=merge-requests");
    act(() => {
      dispatchCommand(command);
    });
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
  });

  it("is still reachable while the scope matches no issue, and the merge requests say so", async () => {
    await show("?g_preset=custom&g_start=2030-01-01&g_end=2030-02-01");
    expect(await screen.findByText("No issues match the current filters.")).toBeInTheDocument();
    expect(switchButton("Issues")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(switchButton("Merge requests"));
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("The scope and the charts do not filter this list.");

    goTodos();
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    fireEvent.click(switchButton("Issues"));
    expect(await screen.findByText("No issues match the current filters.")).toBeInTheDocument();
  });

  it("is reachable when the dashboard has no issue at all", async () => {
    fetchDashboard.mockResolvedValue({ ...payload, issues: [] });
    await show("?list=merge-requests");
    expect(screen.getByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(4);

    fireEvent.click(switchButton("Issues"));
    expect(await screen.findByText(/No analytics data available yet/)).toBeInTheDocument();
    expect(switchButton("Issues")).toHaveAttribute("aria-pressed", "true");
    goTodos();
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
  });

  it("is not there in the static demo, whatever the URL says", async () => {
    demo.on = true;
    window.history.replaceState(null, "", "/?list=todos");
    render(<App />);
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "List" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Account:/ })).toBeNull();
    expect(fetchMe).not.toHaveBeenCalled();
    expect(fetchTodos).not.toHaveBeenCalled();
  });
});

describe("the account menu", () => {
  it("shows the initials of the user on the button, which opens a menu with the name and the username", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    expect(account()).toHaveTextContent("M");
    expect(account()).toHaveAttribute("aria-haspopup", "menu");
    expect(account()).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(account());
    expect(account()).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Account" });
    expect(screen.getByText("@me")).toBeInTheDocument();
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "My issues",
      "My merge requests",
      "My to-dosg d",
      "Update access token",
      "Disconnect GitLab account",
    ]);
    expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus();
  });

  it("is the last item of the top bar", async () => {
    setGitLabToken("glpat-a");
    await show();
    const right = account().closest(".insights-topbar-right");
    expect(right?.lastElementChild).toBe(account().parentElement);
  });

  it("is not there in the static demo", async () => {
    demo.on = true;
    render(<App />);
    await screen.findByRole("region", { name: "Issues" });
    expect(screen.queryByRole("button", { name: /^Account:/ })).toBeNull();
  });

  it("sets the assignee facet from My issues, keeping the other facets, and does not toggle it", async () => {
    setGitLabToken("glpat-a");
    await show("?list=merge-requests&f_stage=Review");
    await knownUser();

    pick("My issues");
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Assignee: me/ })).toBeInTheDocument();
    expect(window.location.search).toContain("f_assignee=me");
    expect(window.location.search).toContain("f_stage=Review");
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(account()).toHaveFocus();

    pick("My issues");
    expect(screen.getByRole("button", { name: /Assignee: me/ })).toBeInTheDocument();
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
  });

  it("shows the merge requests of the user from My merge requests, with a chip that removes it", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();

    pick("My merge requests");
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "Mine: @me" });
    pick("My merge requests");
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();

    fireEvent.click(chip);
    expect(screen.queryByRole("button", { name: "Mine: @me" })).toBeNull();
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
  });

  it("is cleared by Clear all in the merge requests", async () => {
    setGitLabToken("glpat-a");
    await show("?list=merge-requests");
    await knownUser();
    pick("My merge requests");
    expect(screen.getByRole("button", { name: "Mine: @me" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.queryByRole("button", { name: "Mine: @me" })).toBeNull();
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
  });

  it("shows the to-dos from My to-dos, with a To-dos segment only while that list is shown", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    expect(within(screen.getByRole("group", { name: "List" })).queryByRole("button", { name: "To-dos" })).toBeNull();

    pick("My to-dos");
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(switchButton("To-dos")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(window.location.search).toBe("?list=todos"));

    fireEvent.click(switchButton("Merge requests"));
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "List" })).queryByRole("button", { name: "To-dos" })).toBeNull();
  });

  it("moves with the arrow keys, wraps, and closes with Escape, returning the focus to the button", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    fireEvent.click(account());
    const items = screen.getAllByRole("menuitem");
    const menu = screen.getByRole("menu");

    fireEvent.keyDown(items[0] as HTMLElement, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1] as HTMLElement, { key: "ArrowUp" });
    fireEvent.keyDown(items[0] as HTMLElement, { key: "ArrowUp" });
    expect(items[4]).toHaveFocus();
    fireEvent.keyDown(items[4] as HTMLElement, { key: "Home" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0] as HTMLElement, { key: "End" });
    expect(items[4]).toHaveFocus();

    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(account()).toHaveFocus();
  });

  it("closes on a press outside", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    fireEvent.click(account());
    fireEvent.pointerDown(screen.getByText("@me"));
    expect(screen.queryByRole("menu")).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("disconnects, forgetting the token and the identity", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    pick("Disconnect GitLab account");

    expect(localStorage.getItem(GITLAB_TOKEN_STORAGE_KEY)).toBeNull();
    await waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: not connected"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  describe("replacing the access token", () => {
    const openToken = async () => {
      setGitLabToken("glpat-a");
      await show();
      await knownUser();
      pick("Update access token");
      return screen.getByLabelText("Update access token");
    };

    it("replaces the stored token and shows the new user in the header", async () => {
      const input = await openToken();
      expect(screen.getByRole("dialog", { name: "GitLab account" })).toBeInTheDocument();
      expect(input).toHaveFocus();
      fetchGitLabUser.mockResolvedValue({ ...me, name: "Other Person", username: "other", scopes: null });
      fetchMe.mockResolvedValue({ ...me, name: "Other Person", username: "other" });

      fireEvent.change(input, { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByRole("menu", { name: "Account" })).toBeInTheDocument();
      expect(localStorage.getItem(GITLAB_TOKEN_STORAGE_KEY)).toBe("glpat-new");
      expect(fetchGitLabUser).toHaveBeenCalledWith("glpat-new");
      expect(screen.getByText("Other Person")).toBeInTheDocument();
      expect(screen.getByText("@other")).toBeInTheDocument();
      await waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: @other"));
      expect(screen.getByRole("menuitem", { name: "Update access token" })).toHaveFocus();
    });

    it("keeps the form open with the reason when the token is refused", async () => {
      const input = await openToken();
      fetchGitLabUser.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
      fireEvent.change(input, { target: { value: "glpat-bad" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("GitLab rejected the access token.");
      expect(screen.getByRole("dialog", { name: "GitLab account" })).toBeInTheDocument();
      expect(localStorage.getItem(GITLAB_TOKEN_STORAGE_KEY)).toBe("glpat-a");
    });

    it("goes back to the menu with Cancel and with Escape, without changing the token", async () => {
      await openToken();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("menu", { name: "Account" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "Update access token" })).toHaveFocus();

      pick("Update access token");
      fireEvent.keyDown(screen.getByLabelText("Update access token"), { key: "Escape" });
      expect(screen.getByRole("menu", { name: "Account" })).toBeInTheDocument();
      expect(localStorage.getItem(GITLAB_TOKEN_STORAGE_KEY)).toBe("glpat-a");

      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(account()).toHaveFocus();
    });
  });
});

describe("Mine", () => {
  it("is toggled with M in the issues, like the assignee chip does", async () => {
    setGitLabToken("glpat-a");
    await show();
    await knownUser();
    expect(mineIssues()).toBeNull();

    pressM();
    expect(mineIssues()).not.toBeNull();
    expect(window.location.search).toContain("f_assignee=me");
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();

    pressM();
    expect(mineIssues()).toBeNull();
    expect(screen.getByText("1–2 of 2")).toBeInTheDocument();
  });

  it("is on when the assignee facet is the user's name, however it is written, so that M switches it off", async () => {
    setGitLabToken("glpat-a");
    await show("?f_assignee=ME");
    await knownUser();
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
    pressM();
    expect(screen.getByText("1–2 of 2")).toBeInTheDocument();
  });

  it("is off for another assignee, and M sets the user's", async () => {
    setGitLabToken("glpat-a");
    await show("?f_assignee=ann");
    await knownUser();
    pressM();
    expect(window.location.search).toContain("f_assignee=me");
  });

  it("filters the merge requests by author, assignee or reviewer with M", async () => {
    setGitLabToken("glpat-a");
    await show("?list=merge-requests");
    await knownUser();

    pressM();
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mine: @me" })).toBeInTheDocument();
    pressM();
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
  });

  it("is not offered in the to-do list, which is all the user's", async () => {
    setGitLabToken("glpat-a");
    await show("?list=todos");
    await knownUser();
    pressM();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "GitLab account" })).toBeNull();
  });

  it("reads the identity once on load, with the user's own token, and never through fetchGitLabUser", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    expect(fetchGitLabUser).not.toHaveBeenCalled();
  });

  it("makes no request in a browser without a stored token, and asks for one in the account menu", async () => {
    await show();
    expect(fetchMe).not.toHaveBeenCalled();
    expect(account()).toHaveAttribute("aria-label", "Account: not connected");

    fireEvent.click(account());
    const dialog = screen.getByRole("dialog", { name: "GitLab account" });
    expect(within(dialog).getByText("read_api")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: /Assignee:/ })).toBeNull();
    expect(window.location.search).toBe("");
    expect(within(dialog).getByLabelText("Connect GitLab account")).toHaveFocus();
  });

  it("closes the connect form with Escape, returning the focus, and with Cancel", async () => {
    await show();
    fireEvent.click(account());
    fireEvent.keyDown(screen.getByLabelText("Connect GitLab account"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "GitLab account" })).toBeNull();
    expect(account()).toHaveFocus();

    fireEvent.click(account());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "GitLab account" })).toBeNull();
    expect(account()).toHaveFocus();
  });

  it("learns the identity after connecting, reading it again for the new token, and shows the menu", async () => {
    await show();
    fireEvent.click(account());
    fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    expect(fetchGitLabUser).toHaveBeenCalledWith("glpat-new");
    expect(await screen.findByRole("menu", { name: "Account" })).toBeInTheDocument();
    expect(screen.getByText("@me")).toBeInTheDocument();
    await knownUser();
    expect(mineIssues()).toBeNull();
  });

  it("forgets the identity when the token is removed, and reads it again for another token", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    await knownUser();

    act(() => clearGitLabToken());
    await waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: not connected"));
    expect(fetchMe).toHaveBeenCalledTimes(1);

    fetchMe.mockResolvedValueOnce({ ...me, username: "other" });
    act(() => setGitLabToken("glpat-b"));
    await waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: @other"));
    expect(fetchMe).toHaveBeenCalledTimes(2);
  });

  describe("the connect form", () => {
    const open = async () => {
      await show();
      pressM();
      const input = screen.getByLabelText("Connect GitLab account");
      fireEvent.change(input, { target: { value: "glpat-bad" } });
      return input;
    };
    const dialog = () => screen.queryByRole("dialog", { name: "GitLab account" });

    it("opens with M and stays open while Connect runs, and shows why the token was refused", async () => {
      const answer = deferred<unknown>();
      fetchGitLabUser.mockReturnValue(answer.promise);
      await open();

      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      expect(screen.getByRole("button", { name: "Connecting..." })).toBeDisabled();
      expect(dialog()).not.toBeNull();

      await act(async () => answer.reject(new ApiError("GitLab rejected the access token.", 401)));
      expect(await screen.findByRole("alert")).toHaveTextContent("GitLab rejected the access token.");
      expect(dialog()).not.toBeNull();
    });

    it("stays open when the window loses the focus", async () => {
      const input = await open();
      fireEvent.blur(input, { relatedTarget: null });
      expect(dialog()).not.toBeNull();
    });

    it("closes on a press outside, not inside", async () => {
      await open();
      fireEvent.pointerDown(screen.getByText(/to see your issues, merge requests and/));
      expect(dialog()).not.toBeNull();
      fireEvent.pointerDown(document.body);
      expect(dialog()).toBeNull();
    });

    it("closes when the focus moves to another element outside it", async () => {
      const input = await open();
      act(() => input.focus());
      act(() => switchButton("Issues").focus());
      expect(dialog()).toBeNull();
    });

    it("applies Mine at once when it connects, in the issues", async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() => expect(mineIssues()).not.toBeNull());
      expect(dialog()).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("applies Mine at once when it connects, in the merge requests", async () => {
      window.history.replaceState(null, "", "/?list=merge-requests");
      render(<App />);
      await screen.findByRole("region", { name: "Merge requests" });
      pressM();
      fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() => expect(screen.getByRole("button", { name: "Mine: @me" })).toBeInTheDocument());
      expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    });

    it("puts the focus back on the account button after connecting", async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await waitFor(() => expect(dialog()).toBeNull());
      expect(account()).toHaveFocus();
    });

    it("shows the menu, not Mine, when it connects from the button", async () => {
      await show();
      fireEvent.click(account());
      fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      expect(await screen.findByRole("menu", { name: "Account" })).toBeInTheDocument();
      await knownUser();
      expect(mineIssues()).toBeNull();
    });

    it("keeps Mine on when the filter already names the user", async () => {
      window.history.replaceState(null, "", "/?f_assignee=me");
      render(<App />);
      await screen.findByRole("group", { name: "List" });
      expect(mineIssues()).not.toBeNull();
      pressM();
      fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() => expect(fetchMe).toHaveBeenCalled());
      await waitFor(() => expect(dialog()).toBeNull());
      await act(async () => {});
      expect(mineIssues()).not.toBeNull();
      expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
    });

    it("does not apply Mine after Cancel when the identity arrives later", async () => {
      await show();
      pressM();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      act(() => setGitLabToken("glpat-other"));
      await waitFor(() => expect(fetchMe).toHaveBeenCalled());
      await knownUser();
      expect(mineIssues()).toBeNull();
    });
  });

  it("stays unknown when GitLab refuses the token", async () => {
    setGitLabToken("glpat-a");
    fetchMe.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalled());
    fireEvent.click(account());
    expect(screen.getByRole("dialog", { name: "GitLab account" })).toBeInTheDocument();
  });

  it("asks a host for the identity even without a stored token, as the host holds its own", async () => {
    setHost({ kind: "desktop", capabilities: {} } as unknown as InsightsHost);
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
  });
});

describe("the to-do list and the token", () => {
  const showTodos = async () => {
    setGitLabToken("glpat-a");
    await show("?list=todos");
    await screen.findByText("Todo 1");
  };

  it("drops the to-dos of the old user when the token is removed, and reads again", async () => {
    await showTodos();
    fetchTodos.mockReturnValue(new Promise(() => undefined));

    act(() => clearGitLabToken());

    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());
    expect(fetchTodos).toHaveBeenCalledTimes(2);
  });

  it("shows only the new user's to-dos when another token is connected", async () => {
    await showTodos();
    fetchTodos.mockResolvedValue({ items: [todo(2)], more: false });

    act(() => setGitLabToken("glpat-b"));

    expect(await screen.findByText("Todo 2")).toBeInTheDocument();
    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(fetchTodos).toHaveBeenCalledTimes(2);
  });

  it("keeps a to-do marked done out of the list when the user switches lists and back before GitLab answers", async () => {
    await showTodos();
    const pending = deferred<{ ok: boolean }>();
    markTodoDone.mockReturnValue(pending.promise);
    fetchTodos.mockResolvedValue({ items: [todo(1), todo(2)], more: false });
    fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 1" }));

    fireEvent.click(switchButton("Issues"));
    goTodos();

    expect(await screen.findByText("Todo 2")).toBeInTheDocument();
    expect(screen.queryByText("Todo 1")).toBeNull();
    await act(async () => pending.resolve({ ok: true }));
  });
});
