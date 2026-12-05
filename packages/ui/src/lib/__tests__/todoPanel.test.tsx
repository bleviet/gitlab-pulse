import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TodoPanel } from "../../components/TodoPanel";
import { ApiError } from "../transport";
import { clearGitLabToken, getGitLabToken, setGitLabToken } from "../gitlabToken";
import type { DoneTodos } from "../todos";
import type { IssueItem, MyTodo, MyTodoList } from "../types";
import { dispatchCommand } from "../vimKeys";
import { deferred, GITLAB, issue, todo } from "./listTestData";

const fetchTodos = vi.fn();
const markTodoDone = vi.fn();
const fetchGitLabUser = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchTodos: () => fetchTodos(),
  markTodoDone: (id: number) => markTodoDone(id),
  fetchGitLabUser: (token?: string | null) => fetchGitLabUser(token),
}));

const list = (items: MyTodo[], more = false): MyTodoList => ({ items, more });

function renderPanel(issues: IssueItem[] = [], doneIds: DoneTodos = new Map()) {
  const onShowIssue = vi.fn();
  const onNotify = vi.fn();
  const view = render(
    <TodoPanel issues={issues} doneIds={doneIds} controls={<span>switch</span>} onShowIssue={onShowIssue} onNotify={onNotify} />,
  );
  return { onShowIssue, onNotify, ...view };
}

const refresh = () => screen.getByRole("button", { name: "Refresh to-dos" });
const rowOf = (title: string) => screen.getByText(title).closest("tr") as HTMLElement;

beforeEach(() => {
  clearGitLabToken();
  fetchTodos.mockReset();
  markTodoDone.mockReset();
  fetchGitLabUser.mockReset();
  fetchGitLabUser.mockResolvedValue({ name: "Me", username: "me", avatar_url: null, web_url: null, scopes: null });
});

afterEach(() => clearGitLabToken());

describe("TodoPanel", () => {
  it("reads when shown, once, and lists title, reason and date; one project leaves its column out", async () => {
    fetchTodos.mockResolvedValue(list([todo(1, { created_at: "2026-02-03T00:00:00Z" })]));
    renderPanel();
    expect(screen.getByText("Loading your to-dos...")).toBeInTheDocument();

    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(fetchTodos).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Title",
      "Reason",
      "Date",
      "Mark as done",
    ]);
    const row = rowOf("Todo 1");
    expect(within(row).getByText("Ann assigned you")).toBeInTheDocument();
    expect(within(row).queryByText("g/p")).toBeNull();
    expect(within(row).getByText("Feb 3, 2026")).toBeInTheDocument();
    expect(screen.getByText("1 to-do")).toBeInTheDocument();
    expect(screen.getByText("switch")).toBeInTheDocument();
  });

  it("opens an issue target of the dashboard in the drawer; others and modified clicks keep the GitLab link", async () => {
    fetchTodos.mockResolvedValue(
      list([todo(1, { target_id: 11 }), todo(2, { target_type: "MergeRequest", target_id: 11 }), todo(3, { target_id: 77 })]),
    );
    const { onShowIssue } = renderPanel([issue(11)]);
    await screen.findByText("Todo 1");

    const first = screen.getByRole("link", { name: "Todo 1" });
    expect(first).toHaveAttribute("href", `${GITLAB}/g/p/-/issues/101`);
    expect(fireEvent.click(first, { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(screen.getByRole("link", { name: "Todo 2" }))).toBe(true);
    expect(fireEvent.click(screen.getByRole("link", { name: "Todo 3" }))).toBe(true);
    expect(onShowIssue).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Todo 2" })).toHaveAttribute("rel", expect.stringContaining("noopener"));

    expect(fireEvent.click(first)).toBe(false);
    expect(onShowIssue).toHaveBeenCalledWith(11);
  });

  it("links http(s) URLs only", async () => {
    fetchTodos.mockResolvedValue(list([todo(1, { web_url: "javascript:alert(1)" })]));
    renderPanel();
    await screen.findByText("Todo 1");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the Project column for several projects; the search finds a project and a reason, and clears", async () => {
    fetchTodos.mockResolvedValue(
      list([
        todo(1),
        todo(2, { project_path: "g/q", action_name: "mentioned" }),
        todo(3, { action_name: "build_failed", author_name: null, title: "Pipeline broke" }),
      ]),
    );
    renderPanel();
    await screen.findByText("Todo 1");
    expect(screen.getByText("3 to-dos")).toBeInTheDocument();

    expect(screen.getByRole("columnheader", { name: "Project" })).toBeInTheDocument();
    expect(within(rowOf("Todo 2")).getByText("g/q")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search to-dos" });

    fireEvent.change(search, { target: { value: "g/q" } });
    expect(screen.getByText("1 to-do")).toBeInTheDocument();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(search).toHaveValue("");

    fireEvent.change(search, { target: { value: "pipeline failed" } });
    expect(screen.getByText("Pipeline broke")).toBeInTheDocument();
    expect(screen.queryByText("Todo 1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search to-dos" }), { target: { value: "zzz" } });
    expect(screen.getByText("No matching to-dos.")).toBeInTheDocument();
  });

  it("x and X clear the search, and say so when there is none", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2, { title: "Login" })]));
    const { onNotify } = renderPanel();
    await screen.findByText("Todo 1");
    const search = screen.getByRole("searchbox", { name: "Search to-dos" });

    fireEvent.change(search, { target: { value: "login" } });
    expect(screen.getByText("1 to-do")).toBeInTheDocument();
    act(() => void dispatchCommand("filter.removeLast"));
    expect(search).toHaveValue("");
    expect(screen.getByText("2 to-dos")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "login" } });
    act(() => void dispatchCommand("filter.clearAll"));
    expect(search).toHaveValue("");

    act(() => void dispatchCommand("filter.removeLast"));
    expect(onNotify).toHaveBeenCalledWith("No filter to remove");
    act(() => void dispatchCommand("filter.clearAll"));
    expect(onNotify).toHaveBeenCalledWith("No filter to clear");
  });

  it("shows a plus when GitLab has more than the 2,000 to-dos read, and pages them", async () => {
    const long = "y".repeat(255);
    fetchTodos.mockResolvedValue(list(Array.from({ length: 2000 }, (_, i) => todo(i + 1, { title: `${i + 1} ${long}` })), true));
    renderPanel();
    await screen.findByRole("link", { name: new RegExp(`^1 ${long}$`) });

    expect(screen.getByText("2000+ to-dos")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(21);
    expect(screen.getByText("1–20 of 2,000")).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    fetchTodos.mockResolvedValue(list([]));
    renderPanel();
    expect(await screen.findByText("Your to-do list is empty.")).toBeInTheDocument();
  });

  it("removes a to-do after it is marked as done", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
    const pending = deferred<{ ok: boolean }>();
    markTodoDone.mockReturnValue(pending.promise);
    renderPanel();
    await screen.findByText("Todo 1");

    fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 1" }));
    expect(markTodoDone).toHaveBeenCalledWith(1);
    expect(screen.getByRole("button", { name: "Mark as done: Todo 1" })).toBeDisabled();
    await act(async () => pending.resolve({ ok: true }));

    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("1 to-do")).toBeInTheDocument();
  });

  it("keeps the row and says why when marking as done fails, and names the api scope on 403", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
    markTodoDone.mockRejectedValueOnce(new ApiError("GitLab request failed.", 502));
    markTodoDone.mockRejectedValueOnce(new ApiError("GitLab denied this action for your account.", 403));
    renderPanel();
    await screen.findByText("Todo 1");

    fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 1" }));
    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark as done: Todo 1" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 2" }));
    expect(await screen.findByText(/needs a personal access token with the api scope/)).toBeInTheDocument();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
  });

  it("shows the token form on 401 and reads again after connecting", async () => {
    fetchTodos.mockRejectedValueOnce(new ApiError("A personal GitLab access token is required for this action.", 401));
    fetchTodos.mockResolvedValueOnce(list([todo(1)]));
    renderPanel();

    expect(await screen.findByText("Connect your GitLab account to see your to-dos.")).toBeInTheDocument();
    expect(screen.getByText("read_api")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Connect GitLab account"), { target: { value: "  glpat-new " } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(fetchGitLabUser).toHaveBeenCalledWith("glpat-new");
    expect(getGitLabToken()).toBe("glpat-new");
    expect(fetchTodos).toHaveBeenCalledTimes(2);
  });

  it("explains a rejected saved token", async () => {
    setGitLabToken("glpat-old");
    fetchGitLabUser.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    fetchTodos.mockRejectedValue(new ApiError("GitLab rejected the access token.", 401));
    renderPanel();
    expect(await screen.findByText(/GitLab did not accept the saved token/)).toBeInTheDocument();
    // Dropping the rejected token must not read again and replace the message.
    await waitFor(() => expect(getGitLabToken()).toBeNull());
    expect(screen.getByText(/GitLab did not accept the saved token/)).toBeInTheDocument();
    expect(fetchTodos).toHaveBeenCalledTimes(1);
  });

  it("names the read_api scope on 403 and shows other errors, keeping the old rows on a failed refresh", async () => {
    fetchTodos.mockResolvedValueOnce(list([todo(1)]));
    renderPanel();
    await screen.findByText("Todo 1");

    fetchTodos.mockRejectedValueOnce(new ApiError("GitLab request failed.", 502));
    fireEvent.click(refresh());
    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab request failed.");
    expect(screen.getByText("Todo 1")).toBeInTheDocument();

    fetchTodos.mockRejectedValueOnce(new ApiError("denied", 403));
    fireEvent.click(refresh());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("read_api"));
  });

  it("shows the old to-dos while a refresh runs and replaces them with the new ones", async () => {
    fetchTodos.mockResolvedValueOnce(list([todo(1)]));
    renderPanel();
    await screen.findByText("Todo 1");

    const second = deferred<MyTodoList>();
    fetchTodos.mockReturnValueOnce(second.promise);
    fireEvent.click(refresh());
    expect(screen.getByText("Todo 1")).toBeInTheDocument();
    expect(refresh()).toBeDisabled();
    await act(async () => second.resolve(list([todo(2)])));
    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
  });

  it("ignores an answer that arrives after the list was left, and starts empty when shown again", async () => {
    const late = deferred<MyTodoList>();
    fetchTodos.mockReturnValueOnce(late.promise);
    const first = renderPanel();
    first.unmount();
    await act(async () => late.resolve(list([todo(1)])));

    fetchTodos.mockReturnValueOnce(deferred<MyTodoList>().promise);
    renderPanel();
    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("Loading your to-dos...")).toBeInTheDocument();
  });

  it("reads again when the token changed during a request, instead of showing the old answer", async () => {
    setGitLabToken("glpat-a");
    const late = deferred<MyTodoList>();
    fetchTodos.mockReturnValueOnce(late.promise);
    fetchTodos.mockResolvedValueOnce(list([todo(2)]));
    renderPanel();

    setGitLabToken("glpat-b");
    await act(async () => late.resolve(list([todo(1)])));

    expect(await screen.findByText("Todo 2")).toBeInTheDocument();
    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(fetchTodos).toHaveBeenCalledTimes(2);
  });

  it("drops the to-dos of the old token when a refresh after a token change fails", async () => {
    setGitLabToken("glpat-a");
    fetchTodos.mockResolvedValueOnce(list([todo(1)]));
    renderPanel();
    await screen.findByText("Todo 1");

    setGitLabToken("glpat-b");
    fetchTodos.mockRejectedValueOnce(new ApiError("GitLab is not reachable.", 502));
    fireEvent.click(refresh());
    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab is not reachable.");
    expect(screen.queryByText("Todo 1")).toBeNull();
  });

  it("does not bring back a to-do marked done while an older read was on its way", async () => {
    fetchTodos.mockResolvedValueOnce(list([todo(1), todo(2)]));
    renderPanel();
    await screen.findByText("Todo 1");

    const older = deferred<MyTodoList>();
    fetchTodos.mockReturnValueOnce(older.promise);
    fireEvent.click(refresh());
    markTodoDone.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 1" }));
    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());

    await act(async () => older.resolve(list([todo(1), todo(2)])));

    expect(screen.queryByText("Todo 1")).toBeNull();
    expect(screen.getByText("Todo 2")).toBeInTheDocument();
  });

  it("keeps a to-do marked done out of the list when the list is left and shown again before GitLab answers", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
    const pending = deferred<{ ok: boolean }>();
    markTodoDone.mockReturnValue(pending.promise);
    const doneIds: DoneTodos = new Map();
    const first = renderPanel([], doneIds);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as done: Todo 1" }));
    first.unmount();

    renderPanel([], doneIds);
    await screen.findByText("Todo 2");
    expect(screen.queryByText("Todo 1")).toBeNull();
    await act(async () => pending.resolve({ ok: true }));
    expect(screen.queryByText("Todo 1")).toBeNull();
  });

  it("lists a to-do again that GitLab confirmed as done and that was restored there, on the next read", async () => {
    fetchTodos.mockResolvedValueOnce(list([todo(1), todo(2)]));
    markTodoDone.mockResolvedValue({ ok: true });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Mark as done: Todo 1" }));
    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());

    fetchTodos.mockResolvedValueOnce(list([todo(1), todo(2)]));
    fireEvent.click(refresh());

    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
  });

  it("keeps a to-do out of a read while its request still runs", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
    markTodoDone.mockReturnValue(deferred<{ ok: boolean }>().promise);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Mark as done: Todo 1" }));

    fireEvent.click(refresh());

    await waitFor(() => expect(fetchTodos).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());
  });

  it("shows why marking as done failed when a refresh already took the row away", async () => {
    fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
    const pending = deferred<{ ok: boolean }>();
    markTodoDone.mockReturnValue(pending.promise);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Mark as done: Todo 1" }));
    fireEvent.click(refresh());
    await waitFor(() => expect(screen.queryByText("Todo 1")).toBeNull());

    await act(async () => pending.reject(new ApiError("GitLab request failed.", 502)));

    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(screen.getByText("GitLab request failed.")).toBeInTheDocument();
  });

  it("lists a to-do again when marking it as done failed", async () => {
    fetchTodos.mockResolvedValue(list([todo(1)]));
    markTodoDone.mockRejectedValueOnce(new ApiError("GitLab request failed.", 502));
    const doneIds: DoneTodos = new Map();
    const first = renderPanel([], doneIds);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as done: Todo 1" }));
    await screen.findByText("GitLab request failed.");
    expect(doneIds.has(1)).toBe(false);
    first.unmount();

    renderPanel([], doneIds);
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
  });

  it("never stores what it reads in localStorage", async () => {
    fetchTodos.mockResolvedValue(list([todo(1)]));
    renderPanel();
    await screen.findByText("Todo 1");
    const stored = Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`);
    expect(stored.join("\n")).not.toMatch(/Todo/);
  });

  describe("keyboard focus", () => {
    const markDone = async (ids: number[], marked: number) => {
      fetchTodos.mockResolvedValue(list(ids.map((id) => todo(id))));
      markTodoDone.mockResolvedValue({ ok: true });
      renderPanel();
      await screen.findByText(`Todo ${marked}`);
      const button = screen.getByRole("button", { name: `Mark as done: Todo ${marked}` });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByText(`Todo ${marked}`)).toBeNull());
    };

    it("goes to the next to-do's button", async () => {
      await markDone([1, 2, 3], 2);
      expect(screen.getByRole("button", { name: "Mark as done: Todo 3" })).toHaveFocus();
    });

    it("goes to the previous one's when the last row was marked done", async () => {
      await markDone([1, 2, 3], 3);
      expect(screen.getByRole("button", { name: "Mark as done: Todo 2" })).toHaveFocus();
    });

    it("goes to the list when no to-do is left", async () => {
      await markDone([1], 1);
      await screen.findByText("Your to-do list is empty.");
      expect(document.querySelector(".issue-panel-body")).toHaveFocus();
    });

    it("follows the order of the filtered list and across a page", async () => {
      fetchTodos.mockResolvedValue(list(Array.from({ length: 25 }, (_, i) => todo(i + 1))));
      markTodoDone.mockResolvedValue({ ok: true });
      renderPanel();
      await screen.findByText("Todo 20");
      const button = screen.getByRole("button", { name: "Mark as done: Todo 20" });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByText("Todo 20")).toBeNull());
      expect(screen.getByRole("button", { name: "Mark as done: Todo 21" })).toHaveFocus();
    });

    it("leaves the focus alone when the user already moved it elsewhere", async () => {
      fetchTodos.mockResolvedValue(list([todo(1), todo(2)]));
      const pending = deferred<{ ok: boolean }>();
      markTodoDone.mockReturnValue(pending.promise);
      renderPanel();
      await screen.findByText("Todo 1");
      fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 1" }));
      refresh().focus();

      await act(async () => pending.resolve({ ok: true }));

      expect(refresh()).toHaveFocus();
    });
  });
});
