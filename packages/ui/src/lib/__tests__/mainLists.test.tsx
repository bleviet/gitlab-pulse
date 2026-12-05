import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { ApiError } from "../transport";
import { clearGitLabToken, setGitLabToken } from "../gitlabToken";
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
const mine = () => screen.getByRole("button", { name: "Mine" });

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
      "To-dos",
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

    fireEvent.click(switchButton("To-dos"));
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

    fireEvent.click(switchButton("To-dos"));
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
    fireEvent.click(switchButton("To-dos"));
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
  });

  it("is not there in the static demo, whatever the URL says", async () => {
    demo.on = true;
    window.history.replaceState(null, "", "/?list=todos");
    render(<App />);
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "List" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mine" })).toBeNull();
    expect(fetchMe).not.toHaveBeenCalled();
    expect(fetchTodos).not.toHaveBeenCalled();
  });
});

describe("Mine", () => {
  it("sets and clears the assignee facet of the issues, like the chip does", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalled());
    expect(mine()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(mine());
    expect(mine()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Assignee: me/ })).toBeInTheDocument();
    expect(window.location.search).toContain("f_assignee=me");
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();

    fireEvent.click(mine());
    expect(mine()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: /Assignee: me/ })).toBeNull();
    expect(screen.getByText("1–2 of 2")).toBeInTheDocument();
  });

  it("is pressed when the assignee facet is the user's name, however it is written, and not for another one", async () => {
    setGitLabToken("glpat-a");
    await show("?f_assignee=ME");
    await waitFor(() => expect(mine()).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("1–1 of 1")).toBeInTheDocument();
  });

  it("is not pressed for another assignee", async () => {
    setGitLabToken("glpat-a");
    await show("?f_assignee=ann");
    await waitFor(() => expect(fetchMe).toHaveBeenCalled());
    expect(mine()).toHaveAttribute("aria-pressed", "false");
  });

  it("filters the merge requests by author, assignee or reviewer and is cleared by Clear all", async () => {
    setGitLabToken("glpat-a");
    await show("?list=merge-requests");
    await waitFor(() => expect(fetchMe).toHaveBeenCalled());
    await waitFor(() => expect(mine()).toHaveAttribute("title", expect.stringContaining("@me")));

    fireEvent.click(mine());
    expect(mine()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2 merge requests")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(mine()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("3 merge requests")).toBeInTheDocument();
  });

  it("is not offered in the to-do list, which is all the user's", async () => {
    setGitLabToken("glpat-a");
    await show("?list=todos");
    expect(screen.queryByRole("button", { name: "Mine" })).toBeNull();
  });

  it("reads the identity once on load, with the user's own token, and never through fetchGitLabUser", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    expect(fetchGitLabUser).not.toHaveBeenCalled();
  });

  it("makes no request in a browser without a stored token, and asks for one on click", async () => {
    await show();
    expect(fetchMe).not.toHaveBeenCalled();

    fireEvent.click(mine());
    expect(mine()).toHaveAttribute("aria-pressed", "false");
    const dialog = screen.getByRole("dialog", { name: "Connect to use Mine" });
    expect(within(dialog).getByText("read_api")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Assignee:/ })).toBeNull();
    expect(window.location.search).toBe("");
    expect(within(dialog).getByLabelText("Connect GitLab account")).toHaveFocus();
  });

  it("closes the connect form with Escape, returning the focus, and with Cancel", async () => {
    await show();
    fireEvent.click(mine());
    fireEvent.keyDown(screen.getByLabelText("Connect GitLab account"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Connect to use Mine" })).toBeNull();
    expect(mine()).toHaveFocus();

    fireEvent.click(mine());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Connect to use Mine" })).toBeNull();
  });

  it("learns the identity after connecting, reading it again for the new token", async () => {
    await show();
    fireEvent.click(mine());
    fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    expect(fetchGitLabUser).toHaveBeenCalledWith("glpat-new");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Connect to use Mine" })).toBeNull());
    await waitFor(() => expect(mine()).toHaveAttribute("aria-pressed", "true"));
  });

  it("forgets the identity when the token is removed, and reads it again for another token", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mine()).toHaveAttribute("title", expect.stringContaining("@me")));

    act(() => clearGitLabToken());
    await waitFor(() => expect(mine()).toHaveAttribute("title", expect.stringContaining("Connect")));
    expect(fetchMe).toHaveBeenCalledTimes(1);

    fetchMe.mockResolvedValueOnce({ ...me, username: "other" });
    act(() => setGitLabToken("glpat-b"));
    await waitFor(() => expect(mine()).toHaveAttribute("title", expect.stringContaining("@other")));
    expect(fetchMe).toHaveBeenCalledTimes(2);
  });

  describe("the connect form", () => {
    const open = async () => {
      await show();
      fireEvent.click(mine());
      const input = screen.getByLabelText("Connect GitLab account");
      fireEvent.change(input, { target: { value: "glpat-bad" } });
      return input;
    };
    const dialog = () => screen.queryByRole("dialog", { name: "Connect to use Mine" });

    it("stays open while Connect runs, and shows why the token was refused", async () => {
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
      fireEvent.pointerDown(screen.getByText(/Mine needs your GitLab username/));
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

      await waitFor(() => expect(mine()).toHaveAttribute("aria-pressed", "true"));
      expect(screen.getByRole("button", { name: /Assignee: me/ })).toBeInTheDocument();
      expect(dialog()).toBeNull();
    });

    it("applies Mine at once when it connects, in the merge requests", async () => {
      window.history.replaceState(null, "", "/?list=merge-requests");
      render(<App />);
      await screen.findByRole("region", { name: "Merge requests" });
      fireEvent.click(mine());
      fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() => expect(mine()).toHaveAttribute("aria-pressed", "true"));
      expect(screen.getByText("2 merge requests")).toBeInTheDocument();
    });

    it("puts the focus back on Mine after connecting", async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await waitFor(() => expect(dialog()).toBeNull());
      expect(mine()).toHaveFocus();
    });

    it("keeps Mine on when the filter already names the user", async () => {
      window.history.replaceState(null, "", "/?f_assignee=me");
      render(<App />);
      await screen.findByRole("group", { name: "List" });
      expect(mine()).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(mine());
      fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "glpat-new" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() => expect(fetchMe).toHaveBeenCalled());
      await waitFor(() => expect(dialog()).toBeNull());
      await act(async () => {});
      expect(mine()).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: /Assignee: me/ })).toBeInTheDocument();
    });

    it("does not apply Mine after Cancel when the identity arrives later", async () => {
      await show();
      fireEvent.click(mine());
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      act(() => setGitLabToken("glpat-other"));
      await waitFor(() => expect(fetchMe).toHaveBeenCalled());
      await waitFor(() => expect(mine()).toHaveAttribute("title", expect.stringContaining("@me")));
      expect(mine()).toHaveAttribute("aria-pressed", "false");
    });
  });

  it("stays unknown when GitLab refuses the token", async () => {
    setGitLabToken("glpat-a");
    fetchMe.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    await show();
    await waitFor(() => expect(fetchMe).toHaveBeenCalled());
    fireEvent.click(mine());
    expect(screen.getByRole("dialog", { name: "Connect to use Mine" })).toBeInTheDocument();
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
    fireEvent.click(switchButton("To-dos"));

    expect(await screen.findByText("Todo 2")).toBeInTheDocument();
    expect(screen.queryByText("Todo 1")).toBeNull();
    await act(async () => pending.resolve({ ok: true }));
  });
});
