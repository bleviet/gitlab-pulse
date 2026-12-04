import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../transport";
import { MyWorkPanel } from "../../components/MyWorkPanel";
import { TopBar } from "../../components/TopBar";
import { clearGitLabToken, getGitLabToken, setGitLabToken } from "../gitlabToken";
import type { IssueItem, MyMergeRequest, MyTodo, MyWork, MyWorkItem } from "../types";

const fetchMyWork = vi.fn();
const markTodoDone = vi.fn();
const fetchGitLabUser = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchMyWork: () => fetchMyWork(),
  markTodoDone: (id: number) => markTodoDone(id),
  fetchGitLabUser: (token?: string | null) => fetchGitLabUser(token),
}));

const GITLAB = "https://gitlab.example.com";

const workItem = (id: number, extra: Partial<MyWorkItem> = {}): MyWorkItem => ({
  id,
  iid: id,
  project_id: 1,
  title: `Work item ${id}`,
  reference: `g/p#${id}`,
  web_url: `${GITLAB}/g/p/-/issues/${id}`,
  due_date: null,
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const mergeRequest = (id: number, extra: Partial<MyMergeRequest> = {}): MyMergeRequest => ({
  id,
  iid: id,
  title: `Merge request ${id}`,
  reference: `g/p!${id}`,
  web_url: `${GITLAB}/g/p/-/merge_requests/${id}`,
  draft: false,
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const todo = (id: number, extra: Partial<MyTodo> = {}): MyTodo => ({
  id,
  action_name: "assigned",
  target_type: "Issue",
  target_id: 100 + id,
  title: `Todo ${id}`,
  web_url: `${GITLAB}/g/p/-/issues/${100 + id}`,
  project_path: "g/p",
  author_name: "Ann",
  created_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const work = (parts: Partial<Record<keyof Omit<MyWork, "user">, { items: unknown[]; more?: boolean }>> = {}): MyWork =>
  ({
    user: { name: "Me", username: "me", avatar_url: null, web_url: null },
    work_items: { items: [], more: false, ...parts.work_items },
    assigned_merge_requests: { items: [], more: false, ...parts.assigned_merge_requests },
    review_requests: { items: [], more: false, ...parts.review_requests },
    todos: { items: [], more: false, ...parts.todos },
  }) as MyWork;

const dashboardIssue = (id: number, extra: Partial<IssueItem> = {}) =>
  ({ id, iid: id, project_id: 1, stage: "Review", priority: "P2", priority_rank: 1, ...extra }) as IssueItem;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderPanel(issues: IssueItem[] = []) {
  const onShowIssue = vi.fn();
  const view = render(
    <div>
      <MyWorkPanel issues={issues} onShowIssue={onShowIssue} />
      <button type="button">outside</button>
    </div>,
  );
  return { onShowIssue, ...view };
}

const trigger = () => screen.getByRole("button", { name: "My work" });
const dialog = () => screen.getByRole("dialog", { name: "My work" });
const openPanel = async () => {
  fireEvent.click(trigger());
  await screen.findByRole("tablist");
};
const tab = (name: RegExp) => screen.getByRole("tab", { name });

beforeEach(() => {
  clearGitLabToken();
  fetchMyWork.mockReset();
  markTodoDone.mockReset();
  fetchGitLabUser.mockReset();
  fetchGitLabUser.mockResolvedValue({ name: "Me", username: "me", avatar_url: null, web_url: null, scopes: null });
});

afterEach(() => {
  clearGitLabToken();
  window.innerWidth = 1024;
  window.innerHeight = 768;
});

describe("My work panel", () => {
  it("is closed until the button is pressed, then reads the lists once", async () => {
    fetchMyWork.mockResolvedValue(work());
    renderPanel();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMyWork).not.toHaveBeenCalled();

    await openPanel();

    expect(fetchMyWork).toHaveBeenCalledTimes(1);
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(dialog()).toBeInTheDocument();
  });

  it("shows the counts, with a plus when GitLab has more", async () => {
    fetchMyWork.mockResolvedValue(
      work({
        work_items: { items: Array.from({ length: 100 }, (_, i) => workItem(i + 1)), more: true },
        assigned_merge_requests: { items: [mergeRequest(1), mergeRequest(2)] },
        review_requests: { items: [mergeRequest(3)] },
        todos: { items: [todo(1)] },
      }),
    );
    renderPanel();
    await openPanel();

    expect(tab(/Work items/)).toHaveTextContent("100+");
    expect(tab(/Merge requests/)).toHaveTextContent("3");
    expect(tab(/Merge requests/)).not.toHaveTextContent("3+");
    expect(tab(/To-do list/)).toHaveTextContent("1");
  });

  it("has tab roles and moves between the tabs with the arrow keys", async () => {
    fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(1)] }, todos: { items: [todo(1)] } }));
    renderPanel();
    await openPanel();

    expect(tab(/Work items/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/Merge requests/)).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", tab(/Work items/).id);

    tab(/Work items/).focus();
    fireEvent.keyDown(tab(/Work items/), { key: "ArrowRight" });
    expect(tab(/Merge requests/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/Merge requests/)).toHaveFocus();
    fireEvent.keyDown(tab(/Merge requests/), { key: "ArrowRight" });
    fireEvent.keyDown(tab(/To-do list/), { key: "ArrowRight" });
    expect(tab(/Work items/)).toHaveFocus();
    fireEvent.keyDown(tab(/Work items/), { key: "ArrowLeft" });
    expect(tab(/To-do list/)).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Todo 1");
    fireEvent.keyDown(tab(/To-do list/), { key: "Home" });
    expect(tab(/Work items/)).toHaveAttribute("aria-selected", "true");
  });

  it("orders work items by Insights priority rank, unknown last, then GitLab's order", async () => {
    fetchMyWork.mockResolvedValue(
      work({ work_items: { items: [workItem(1), workItem(2), workItem(3), workItem(4)] } }),
    );
    renderPanel([dashboardIssue(3, { priority_rank: 0 }), dashboardIssue(2, { priority_rank: 2 }), dashboardIssue(4, { priority_rank: null })]);
    await openPanel();

    const rows = within(screen.getByRole("tabpanel")).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getByText(/^Work item/).textContent)).toEqual([
      "Work item 3",
      "Work item 2",
      "Work item 1",
      "Work item 4",
    ]);
  });

  it("opens an issue of the dashboard in the drawer on a plain click and closes the panel", async () => {
    fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(5)] } }));
    const { onShowIssue } = renderPanel([dashboardIssue(5, { stage: "Implementation", priority: "P1" })]);
    await openPanel();

    const row = within(screen.getByRole("tabpanel")).getByRole("listitem");
    expect(within(row).getByText("Implementation")).toBeInTheDocument();
    expect(within(row).getByText("P1")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("link", { name: "Work item 5" }));

    expect(onShowIssue).toHaveBeenCalledWith(5);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the GitLab link for a modified click and for an issue the dashboard does not have", async () => {
    fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(5), workItem(6)] } }));
    const { onShowIssue } = renderPanel([dashboardIssue(5)]);
    await openPanel();

    const known = screen.getByRole("link", { name: "Work item 5" });
    expect(known).toHaveAttribute("href", `${GITLAB}/g/p/-/issues/5`);
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(fireEvent.click(known, modifier)).toBe(true);
    }
    const unknown = screen.getByRole("link", { name: "Work item 6" });
    expect(fireEvent.click(unknown)).toBe(true);
    expect(unknown).toHaveAttribute("target", "_blank");
    expect(unknown).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(onShowIssue).not.toHaveBeenCalled();
    expect(dialog()).toBeInTheDocument();
  });

  it("makes links of http(s) URLs only", async () => {
    fetchMyWork.mockResolvedValue(
      work({
        work_items: { items: [workItem(1, { web_url: "javascript:alert(1)" }), workItem(2, { web_url: null })] },
      }),
    );
    renderPanel();
    await openPanel();

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Work item 1")).toBeInTheDocument();
  });

  it("lists merge requests in two groups and marks drafts", async () => {
    fetchMyWork.mockResolvedValue(
      work({
        assigned_merge_requests: { items: [mergeRequest(1, { draft: true }), mergeRequest(2)] },
        review_requests: { items: [mergeRequest(3)] },
      }),
    );
    renderPanel();
    await openPanel();
    fireEvent.click(tab(/Merge requests/));

    const assigned = screen.getByRole("region", { name: "Assigned to you" });
    const reviews = screen.getByRole("region", { name: "Review requests" });
    expect(within(assigned).getAllByRole("listitem")).toHaveLength(2);
    expect(within(assigned).getByText("Draft")).toBeInTheDocument();
    expect(within(reviews).getByRole("link", { name: "Merge request 3" })).toHaveAttribute(
      "href",
      `${GITLAB}/g/p/-/merge_requests/3`,
    );
    expect(within(reviews).queryByText("Draft")).toBeNull();
  });

  it("shows empty states", async () => {
    fetchMyWork.mockResolvedValue(work());
    renderPanel();
    await openPanel();

    expect(screen.getByText("No work items are assigned to you.")).toBeInTheDocument();
    fireEvent.click(tab(/Merge requests/));
    expect(screen.getByText("You have no open merge requests.")).toBeInTheDocument();
    fireEvent.click(tab(/To-do list/));
    expect(screen.getByText("Your to-do list is empty.")).toBeInTheDocument();
  });

  it("words the to-dos and opens issue targets of the dashboard in the drawer", async () => {
    fetchMyWork.mockResolvedValue(
      work({
        todos: {
          items: [
            todo(1, { target_id: 11 }),
            todo(2, { action_name: "mentioned", target_type: "MergeRequest", target_id: 11 }),
            todo(3, { action_name: "review_requested", author_name: null }),
            todo(4, { action_name: "something_new" }),
          ],
        },
      }),
    );
    const { onShowIssue } = renderPanel([dashboardIssue(11, { stage: "Backlog", priority: "P3" })]);
    await openPanel();
    fireEvent.click(tab(/To-do list/));

    expect(screen.getByText("Ann assigned you")).toBeInTheDocument();
    expect(screen.getByText("Ann mentioned you")).toBeInTheDocument();
    expect(screen.getByText("Review requested")).toBeInTheDocument();
    expect(screen.getByText("Something new")).toBeInTheDocument();

    // A merge request target with an issue's id is not an issue.
    fireEvent.click(screen.getByRole("link", { name: "Todo 2" }));
    expect(onShowIssue).not.toHaveBeenCalled();
    expect(within(screen.getAllByRole("listitem")[0] as HTMLElement).getByText("Backlog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Todo 1" }));
    expect(onShowIssue).toHaveBeenCalledWith(11);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes a to-do after it is marked as done", async () => {
    fetchMyWork.mockResolvedValue(work({ todos: { items: [todo(1), todo(2)] } }));
    const pending = deferred<{ ok: boolean }>();
    markTodoDone.mockReturnValue(pending.promise);
    renderPanel();
    await openPanel();
    fireEvent.click(tab(/To-do list/));

    fireEvent.click(screen.getByRole("button", { name: /Mark as done: Todo 1/ }));
    expect(markTodoDone).toHaveBeenCalledWith(1);
    expect(screen.getByRole("button", { name: /Mark as done: Todo 1/ })).toBeDisabled();
    expect(screen.getByText("Todo 1")).toBeInTheDocument();

    await act(async () => pending.resolve({ ok: true }));

    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
    expect(tab(/To-do list/)).toHaveTextContent("1");
  });

  it("keeps the row and says why when marking as done fails, and names the api scope on 403", async () => {
    fetchMyWork.mockResolvedValue(work({ todos: { items: [todo(1), todo(2)] } }));
    markTodoDone.mockRejectedValueOnce(new ApiError("GitLab request failed.", 502));
    markTodoDone.mockRejectedValueOnce(new ApiError("GitLab denied this action for your account.", 403));
    renderPanel();
    await openPanel();
    fireEvent.click(tab(/To-do list/));

    fireEvent.click(screen.getByRole("button", { name: /Mark as done: Todo 1/ }));
    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    expect(screen.getByText("Todo 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mark as done: Todo 1/ })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /Mark as done: Todo 2/ }));
    expect(await screen.findByText(/needs a personal access token with the api scope/)).toBeInTheDocument();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
  });

  it("shows the token form on 401 and reads the lists again after connecting", async () => {
    fetchMyWork.mockRejectedValueOnce(new ApiError("A personal GitLab access token is required for this action.", 401));
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(1)] } }));
    renderPanel();
    fireEvent.click(trigger());

    expect(await screen.findByText("Connect your GitLab account to see your work.")).toBeInTheDocument();
    expect(screen.getByText("read_api")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "  glpat-new " } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("link", { name: "Work item 1" })).toBeInTheDocument();
    expect(fetchGitLabUser).toHaveBeenCalledWith("glpat-new");
    expect(getGitLabToken()).toBe("glpat-new");
    expect(fetchMyWork).toHaveBeenCalledTimes(2);
  });

  it("explains a rejected saved token", async () => {
    setGitLabToken("glpat-old");
    fetchGitLabUser.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    fetchMyWork.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    renderPanel();
    fireEvent.click(trigger());

    expect(await screen.findByText(/GitLab did not accept the saved token/)).toBeInTheDocument();
    expect(screen.getByLabelText("Connect GitLab account")).toBeInTheDocument();
  });

  it("shows loading first, and the old lists while a refresh of the open panel runs", async () => {
    const first = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(first.promise);
    renderPanel();
    fireEvent.click(trigger());
    expect(screen.getByText("Loading your work...")).toBeInTheDocument();
    await act(async () => first.resolve(work({ work_items: { items: [workItem(1)] } })));
    expect(screen.getByText("Work item 1")).toBeInTheDocument();

    const second = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(second.promise);
    fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));

    expect(screen.getByText("Work item 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh my work" })).toBeDisabled();
    await act(async () => second.resolve(work({ work_items: { items: [workItem(2)] } })));
    expect(screen.queryByText("Work item 1")).toBeNull();
    expect(screen.getByText("Work item 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh my work" })).toBeEnabled();
  });

  it("drops what it read when it closes: a reopened panel starts empty", async () => {
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(1)] }, todos: { items: [todo(1)] } }));
    renderPanel();
    await openPanel();
    fireEvent.click(trigger());

    const next = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(next.promise);
    fireEvent.click(trigger());

    expect(screen.queryByText("Work item 1")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("Loading your work...")).toBeInTheDocument();
  });

  it("refreshes with the button", async () => {
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(1)] } }));
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(2)] } }));
    renderPanel();
    await openPanel();

    fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));

    expect(await screen.findByText("Work item 2")).toBeInTheDocument();
    expect(fetchMyWork).toHaveBeenCalledTimes(2);
  });

  it("keeps the old data visible when a refresh fails", async () => {
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(1)] } }));
    fetchMyWork.mockRejectedValueOnce(new ApiError("GitLab request failed.", 502));
    renderPanel();
    await openPanel();

    fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab request failed.");
    expect(screen.getByText("Work item 1")).toBeInTheDocument();
  });

  it("shows an error without data when the first read fails", async () => {
    fetchMyWork.mockRejectedValue(new ApiError("GitLab request failed.", 502));
    renderPanel();
    fireEvent.click(trigger());

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab request failed.");
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("ignores a response that arrives after the panel was closed", async () => {
    const late = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(late.promise);
    renderPanel();
    fireEvent.click(trigger());
    fireEvent.click(trigger());

    await act(async () => late.resolve(work({ work_items: { items: [workItem(1)] } })));
    const next = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(next.promise);
    fireEvent.click(trigger());

    expect(screen.queryByText("Work item 1")).toBeNull();
    expect(screen.getByText("Loading your work...")).toBeInTheDocument();
  });

  it("reads again when the token changed during a request, instead of showing the old answer or nothing", async () => {
    setGitLabToken("glpat-a");
    const late = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(late.promise);
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(2)] } }));
    renderPanel();
    fireEvent.click(trigger());

    setGitLabToken("glpat-b");
    await act(async () => late.resolve(work({ work_items: { items: [workItem(1)] } })));

    expect(await screen.findByText("Work item 2")).toBeInTheDocument();
    expect(screen.queryByText("Work item 1")).toBeNull();
    expect(fetchMyWork).toHaveBeenCalledTimes(2);
  });

  it("drops the lists of the old token when a refresh after a token change fails", async () => {
    setGitLabToken("glpat-a");
    fetchMyWork.mockResolvedValueOnce(work({ work_items: { items: [workItem(1)] } }));
    renderPanel();
    fireEvent.click(trigger());
    expect(await screen.findByText("Work item 1")).toBeInTheDocument();

    setGitLabToken("glpat-b");
    fetchMyWork.mockRejectedValueOnce(new ApiError("GitLab is not reachable.", 502));
    fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));
    expect(screen.queryByText("Work item 1")).toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab is not reachable.");
    expect(screen.queryByText("Work item 1")).toBeNull();
  });

  it("does not bring back a to-do marked done while an older read was on its way", async () => {
    fetchMyWork.mockResolvedValueOnce(work({ todos: { items: [todo(1), todo(2)] } }));
    renderPanel();
    await openPanel();
    fireEvent.click(tab(/To-do list/));

    const older = deferred<MyWork>();
    fetchMyWork.mockReturnValueOnce(older.promise);
    fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));
    markTodoDone.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /Mark as done: Todo 1/ }));
    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());

    await act(async () => older.resolve(work({ todos: { items: [todo(1), todo(2)] } })));

    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
    expect(tab(/To-do list/)).toHaveTextContent("1");
  });

  it("names the read_api scope when GitLab refuses to list the work", async () => {
    fetchMyWork.mockRejectedValue(new ApiError("GitLab denied this action for your account.", 403));
    renderPanel();
    fireEvent.click(trigger());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("read_api");
    expect(alert).not.toHaveTextContent(/issue/i);
  });

  it("never stores what it reads in localStorage", async () => {
    fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(1)] }, todos: { items: [todo(1)] } }));
    renderPanel();
    await openPanel();

    const stored = Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`);
    expect(stored.join("\n")).not.toMatch(/Work item|Todo/);
  });

  describe("keyboard focus", () => {
    it("moves the focus into the dialog when it opens", async () => {
      fetchMyWork.mockResolvedValue(work());
      renderPanel();
      await openPanel();
      expect(dialog()).toHaveFocus();
    });

    const markFirstDone = async (ids: number[], marked: number) => {
      fetchMyWork.mockResolvedValue(work({ todos: { items: ids.map((id) => todo(id)) } }));
      markTodoDone.mockResolvedValue({ ok: true });
      renderPanel();
      await openPanel();
      fireEvent.click(tab(/To-do list/));
      const button = screen.getByRole("button", { name: new RegExp(`Mark as done: Todo ${marked}$`) });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByText(`Todo ${marked}`)).toBeNull());
    };

    it("goes to the next to-do's button after a row is marked done", async () => {
      await markFirstDone([1, 2, 3], 2);
      expect(screen.getByRole("button", { name: /Mark as done: Todo 3/ })).toHaveFocus();
    });

    it("goes to the previous one's when the last row was marked done", async () => {
      await markFirstDone([1, 2, 3], 3);
      expect(screen.getByRole("button", { name: /Mark as done: Todo 2/ })).toHaveFocus();
    });

    it("goes to the tab panel when no to-do is left", async () => {
      await markFirstDone([1], 1);
      expect(screen.getByRole("tabpanel")).toHaveFocus();
    });

    it("leaves the focus alone when the user already moved it elsewhere", async () => {
      fetchMyWork.mockResolvedValue(work({ todos: { items: [todo(1), todo(2)] } }));
      const pending = deferred<{ ok: boolean }>();
      markTodoDone.mockReturnValue(pending.promise);
      renderPanel();
      await openPanel();
      fireEvent.click(tab(/To-do list/));
      fireEvent.click(screen.getByRole("button", { name: /Mark as done: Todo 1/ }));
      tab(/Merge requests/).focus();

      await act(async () => pending.resolve({ ok: true }));

      expect(tab(/Merge requests/)).toHaveFocus();
    });
  });

  describe("when the host's profile changes", () => {
    const barProps = {
      chartsVisible: false,
      theme: "dark" as const,
      colorTheme: "bahonavi" as const,
      valueMode: "count" as const,
      isAdmin: false,
      editMode: false,
      unlockPopoverOpen: false,
      refreshing: false,
      onRefreshData: vi.fn(),
      onToggleCharts: vi.fn(),
      onChangeValueMode: vi.fn(),
      onChangeTheme: vi.fn(),
      onChangeColorTheme: vi.fn(),
      onOpenAdmin: vi.fn(),
      onNewIssue: vi.fn(),
      issues: [],
      onShowIssue: vi.fn(),
      onToggleEditMode: vi.fn(),
      onCloseUnlockPopover: vi.fn(),
      onLogin: vi.fn(),
      onUnlocked: vi.fn(),
    };

    it("closes the panel, drops its lists and ignores a read still on its way", async () => {
      fetchMyWork.mockResolvedValueOnce(work({ todos: { items: [todo(1)] } }));
      const { rerender } = render(<TopBar {...barProps} myWorkKey={0} />);
      fireEvent.click(screen.getByRole("button", { name: "My work" }));
      await screen.findByRole("tablist");

      const late = deferred<MyWork>();
      fetchMyWork.mockReturnValueOnce(late.promise);
      fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));
      rerender(<TopBar {...barProps} myWorkKey={1} />);

      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => late.resolve(work({ todos: { items: [todo(9)] } })));
      expect(screen.queryByRole("dialog")).toBeNull();

      fetchMyWork.mockReturnValueOnce(deferred<MyWork>().promise);
      fireEvent.click(screen.getByRole("button", { name: "My work" }));
      expect(screen.getByText("Loading your work...")).toBeInTheDocument();
      expect(screen.queryByText("Todo 1")).toBeNull();
      expect(screen.queryByText("Todo 9")).toBeNull();
    });
  });

  describe("closing", () => {
    it("closes on Escape, takes the key and returns the focus to the button", async () => {
      fetchMyWork.mockResolvedValue(work());
      renderPanel();
      await openPanel();

      const notCancelled = fireEvent.keyDown(document.body, { key: "Escape" });

      expect(notCancelled).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(trigger()).toHaveFocus();
    });

    it("closes on the X, returning the focus", async () => {
      fetchMyWork.mockResolvedValue(work());
      renderPanel();
      await openPanel();

      fireEvent.click(screen.getByRole("button", { name: "Close My work" }));

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(trigger()).toHaveFocus();
    });

    it("closes on a pointer press outside, not inside, not on the button", async () => {
      fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(1)] } }));
      renderPanel();
      await openPanel();

      fireEvent.pointerDown(screen.getByText("Work item 1"));
      fireEvent.pointerDown(trigger());
      expect(dialog()).toBeInTheDocument();

      fireEvent.pointerDown(screen.getByRole("button", { name: "outside" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  describe("placement", () => {
    it("stays inside a narrow and short window, the list scrolling inside", async () => {
      window.innerWidth = 320;
      window.innerHeight = 200;
      fetchMyWork.mockResolvedValue(work({ work_items: { items: [workItem(1)] } }));
      renderPanel();
      await openPanel();

      const style = dialog().style;
      expect(style.width).toBe("296px");
      expect(style.left).toBe("12px");
      expect(style.top).toBe("12px");
      expect(style.maxHeight).toBe("176px");
      expect(dialog().parentElement).toBe(document.body);
      expect(screen.getByRole("tabpanel")).toHaveClass("mywork-body");
    });

    it("opens above the button with `top` unset when there is more room there", async () => {
      window.innerWidth = 1024;
      window.innerHeight = 700;
      fetchMyWork.mockResolvedValue(work());
      renderPanel();
      const button = trigger();
      button.getBoundingClientRect = () =>
        ({ top: 600, bottom: 632, left: 700, right: 800, width: 100, height: 32, x: 700, y: 600, toJSON: () => ({}) }) as DOMRect;

      await openPanel();

      expect(dialog().style.top).toBe("auto");
      expect(dialog().style.bottom).toBe("108px");
      expect(dialog().style.maxHeight).toBe("580px");
    });
  });
});

describe("My work in the top bar", () => {
  const props = {
    chartsVisible: false,
    theme: "dark" as const,
    colorTheme: "bahonavi" as const,
    valueMode: "count" as const,
    isAdmin: false,
    editMode: false,
    unlockPopoverOpen: false,
    refreshing: false,
    onRefreshData: vi.fn(),
    onToggleCharts: vi.fn(),
    onChangeValueMode: vi.fn(),
    onChangeTheme: vi.fn(),
    onChangeColorTheme: vi.fn(),
    onOpenAdmin: vi.fn(),
    onNewIssue: vi.fn(),
    issues: [],
    onShowIssue: vi.fn(),
    onToggleEditMode: vi.fn(),
    onCloseUnlockPopover: vi.fn(),
    onLogin: vi.fn(),
    onUnlocked: vi.fn(),
  };

  it("sits next to New issue", () => {
    render(<TopBar {...props} />);
    const newIssue = screen.getByRole("button", { name: /New issue/ });
    expect(newIssue.nextElementSibling).toBe(screen.getByRole("button", { name: "My work" }));
  });

  it("opens from the top bar and fetches nothing before", async () => {
    fetchMyWork.mockResolvedValue(work());
    render(<TopBar {...props} />);
    expect(fetchMyWork).not.toHaveBeenCalled();
    await waitFor(() => expect(fetchGitLabUser).not.toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "My work" }));

    expect(await screen.findByRole("tablist")).toBeInTheDocument();
  });
});
