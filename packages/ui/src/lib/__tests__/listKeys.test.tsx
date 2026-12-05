import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { App } from "../../App";
import { MergeRequestPanel } from "../../components/MergeRequestPanel";
import { TodoPanel } from "../../components/TodoPanel";
import { clearGitLabToken, setGitLabToken } from "../gitlabToken";
import { setHost, type InsightsHost } from "../host";
import { createKeymap } from "../keymap";
import { NO_MERGE_REQUEST_FILTERS, type MergeRequestFilters, type MergeRequestSort } from "../mergeRequests";
import type { DoneTodos } from "../todos";
import type { DashboardPayload, GitLabUser, IssueItem, MergeRequestItem, MyTodo } from "../types";
import { dispatchCommand } from "../vimKeys";
import { deferred, GITLAB, issue, mergeRequest, todo } from "./listTestData";

const fetchDashboard = vi.fn();
const fetchMe = vi.fn();
const fetchTodos = vi.fn();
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
    fetchGitLabUser: async () => ({ name: "Me", username: "me", avatar_url: null, web_url: null, scopes: null }),
    markTodoDone: (id: number) => markTodoDone(id),
    searchIssueTextIds: async () => ({ hits: [] }),
    fetchIssueTextSnippets: async () => ({ snippets: [] }),
  };
});

vi.mock("../../components/IssueDrawer", () => ({
  IssueDrawer: ({ issue: open }: { issue: IssueItem }) => <aside aria-label="drawer">{open.title}</aside>,
}));
vi.mock("../../components/OverviewWorkspace", () => ({
  OverviewWorkspace: ({ issuePanel }: { issuePanel: React.ReactNode }) => <>{issuePanel}</>,
}));

const me: GitLabUser = { name: "Me", username: "me", avatar_url: null, web_url: null };
const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });
const run = (id: Parameters<typeof dispatchCommand>[0], key = ""): boolean => {
  let handled = false;
  act(() => {
    handled = dispatchCommand(id, key);
  });
  return handled;
};
const rowIds = () => [...document.querySelectorAll<HTMLElement>("tbody tr[data-row-id]")].map((r) => Number(r.dataset.rowId));
const cursorIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[aria-current='true']")].map((r) => Number(r.dataset.rowId));
const announcement = () => document.querySelector<HTMLElement>("[aria-live='polite']")?.textContent;
const scrolled = vi.fn();
const listBody = () => document.querySelector<HTMLElement>(".issue-panel-body");

const hostWith = (openExternal: (url: string) => Promise<void>) => {
  setHost({
    kind: "vscode",
    listProfiles: vi.fn(async () => [{ id: "p", name: "P", kind: "local" }]),
    activeProfileId: vi.fn(async () => "p"),
    capabilities: { openExternal },
  } as unknown as InsightsHost);
  onTestFinished(() => setHost(null));
};

beforeEach(() => {
  demo.on = false;
  clearGitLabToken();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  fetchDashboard.mockReset();
  fetchMe.mockReset().mockResolvedValue(me);
  fetchTodos.mockReset().mockResolvedValue({ items: [todo(1)], more: false });
  markTodoDone.mockReset();
  scrolled.mockReset();
  Element.prototype.scrollIntoView = scrolled;
});

afterEach(() => {
  setHost(null);
  clearGitLabToken();
  window.history.replaceState(null, "", "/");
});

describe("the bindings", () => {
  it("binds g i, g m and g d in every context, and M and D in the list only", () => {
    for (const context of ["list", "drawer", "zone", "panel"] as const) {
      for (const [second, id] of [
        ["i", "view.issues"],
        ["m", "view.mergeRequests"],
        ["d", "view.todos"],
      ] as const) {
        const keymap = createKeymap();
        expect(keymap.feed("g", context)).toMatchObject({ kind: "pending" });
        expect(keymap.feed(second, context)).toMatchObject({ kind: "command", id });
      }
    }
    expect(createKeymap().feed("M", "list")).toMatchObject({ kind: "command", id: "list.mine" });
    expect(createKeymap().feed("D", "list")).toMatchObject({ kind: "command", id: "todo.done" });
    for (const context of ["drawer", "zone", "panel"] as const) {
      expect(createKeymap().feed("M", context).kind).toBe("none");
      expect(createKeymap().feed("D", context).kind).toBe("none");
    }
  });
});

describe("merge requests", () => {
  const many = (count: number, extra: (n: number) => Partial<MergeRequestItem> = () => ({})) =>
    Array.from({ length: count }, (_, i) =>
      // Newest update first, as the payload has them: the display order is the id order.
      mergeRequest(i + 1, { updated_at: `2026-02-${String(28 - Math.floor(i / 2)).padStart(2, "0")}T00:00:00Z`, ...extra(i + 1) }),
    );

  function Harness({
    mergeRequests,
    shortcutsEnabled = true,
    onNotify = vi.fn(),
  }: {
    mergeRequests: MergeRequestItem[];
    shortcutsEnabled?: boolean;
    onNotify?: (message: string, tone?: "error") => void;
  }) {
    const [filters, setFilters] = useState<MergeRequestFilters>(NO_MERGE_REQUEST_FILTERS);
    const [sort, setSort] = useState<MergeRequestSort | null>(null);
    return (
      <MergeRequestPanel
        mergeRequests={mergeRequests}
        issues={[]}
        filters={filters}
        onChangeFilters={setFilters}
        sort={sort}
        onChangeSort={setSort}
        me={null}
        controls={null}
        scopeActive={false}
        onShowIssue={vi.fn()}
        shortcutsEnabled={shortcutsEnabled}
        onNotify={onNotify}
      />
    );
  }

  it("moves a row cursor with j and k, starting on the first row and stopping at the ends of the page", () => {
    render(<Harness mergeRequests={many(25)} />);
    expect(cursorIds()).toEqual([]);

    run("move.down", "j");
    expect(cursorIds()).toEqual([1]);
    run("move.down", "j");
    run("move.down", "j");
    expect(cursorIds()).toEqual([3]);
    run("move.up", "k");
    expect(cursorIds()).toEqual([2]);
    run("move.first", "g");
    run("move.up", "k");
    expect(cursorIds()).toEqual([1]);
    for (let i = 0; i < 30; i++) run("move.down", "j");
    expect(cursorIds()).toEqual([20]);
    expect(screen.getByText("1–20 of 25")).toBeInTheDocument();
  });

  it("uses arrows, Space and the page keys only once the cursor is shown", () => {
    render(<Harness mergeRequests={many(25)} />);
    for (const [id, key] of [
      ["move.down", "ArrowDown"],
      ["move.up", "ArrowUp"],
      ["move.halfDown", "PageDown"],
      ["move.halfUp", "PageUp"],
      ["issue.open", "Space"],
    ] as const) {
      expect(dispatchCommand(id, key)).toBe(false);
    }
    expect(cursorIds()).toEqual([]);

    run("move.down", "j");
    run("move.down", "ArrowDown");
    expect(cursorIds()).toEqual([2]);
    run("move.halfDown", "PageDown");
    expect(cursorIds()).toEqual([12]);
    run("move.halfUp", "Ctrl-u");
    expect(cursorIds()).toEqual([2]);
  });

  it("jumps over the whole list with gg and G and turns the page", () => {
    render(<Harness mergeRequests={many(45)} />);
    run("move.last", "G");
    expect(screen.getByText("41–45 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([45]);
    run("move.first", "g");
    expect(screen.getByText("1–20 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([1]);
  });

  it("turns the page with ] and [ and puts the cursor on its first row, leaving the ends alone", () => {
    render(<Harness mergeRequests={many(45)} />);
    run("page.prev", "[");
    expect(screen.getByText("1–20 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([]);

    run("page.next", "]");
    expect(screen.getByText("21–40 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([21]);
    run("page.next", "]");
    run("page.next", "]");
    expect(screen.getByText("41–45 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([41]);
    run("page.prev", "[");
    expect(screen.getByText("21–40 of 45")).toBeInTheDocument();
    expect(cursorIds()).toEqual([21]);
  });

  it("hides the cursor with Escape, which then is left to others", () => {
    render(<Harness mergeRequests={many(3)} />);
    expect(dispatchCommand("cursor.clear", "Escape")).toBe(false);
    run("move.down", "j");
    expect(run("cursor.clear", "Escape")).toBe(true);
    expect(cursorIds()).toEqual([]);
  });

  it("focuses and selects the search box with /", () => {
    render(<Harness mergeRequests={many(3)} />);
    const box = screen.getByRole("searchbox", { name: "Search merge requests" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Merge" } });
    run("search.focus", "/");
    expect(box).toHaveFocus();
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(5);
  });

  it("opens the merge request in GitLab through the host with Enter, o and Space", () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    render(<Harness mergeRequests={many(3)} />);
    expect(dispatchCommand("issue.open", "Enter")).toBe(false);

    run("move.down", "j");
    run("move.down", "j");
    for (const key of ["Enter", "o", "Space"]) run("issue.open", key);
    expect(openExternal).toHaveBeenCalledTimes(3);
    expect(openExternal).toHaveBeenCalledWith(`${GITLAB}/g/p/-/merge_requests/2`);
  });

  it("shows the error of a failing open as a toast, and says when there is no link", async () => {
    hostWith(async () => {
      throw new Error("no browser");
    });
    const onNotify = vi.fn();
    render(<Harness mergeRequests={[mergeRequest(1), mergeRequest(2, { web_url: "javascript:alert(1)" })]} onNotify={onNotify} />);
    run("move.down", "j");
    run("issue.open", "Enter");
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith("no browser", "error"));
    run("move.down", "j");
    run("issue.open", "Enter");
    expect(onNotify).toHaveBeenCalledWith("This merge request has no link", "error");
  });

  it("announces the row under the cursor, and marks it like the issue list does", () => {
    render(<Harness mergeRequests={many(3)} />);
    expect(announcement()).toBe("");
    run("move.down", "j");
    expect(announcement()).toBe("Merge request !1 Merge request 1");
    const row = document.querySelector("tr[data-row-id='1']");
    expect(row).toHaveClass("issue-row-cursor");
    expect(row).toHaveAttribute("aria-current", "true");
  });

  it("scrolls only when a key moved the cursor, and follows its row by id when the data changes", () => {
    const { rerender } = render(<Harness mergeRequests={many(3)} />);
    run("move.down", "j");
    run("move.down", "j");
    expect(scrolled).toHaveBeenCalledTimes(2);

    // A new merge request comes in at the top: the cursor stays on the same one.
    rerender(<Harness mergeRequests={[mergeRequest(9, { updated_at: "2026-03-01T00:00:00Z" }), ...many(3)]} />);
    expect(rowIds()[0]).toBe(9);
    expect(cursorIds()).toEqual([2]);
    expect(scrolled).toHaveBeenCalledTimes(2);

    // Its row leaves the list: the cursor goes with it.
    rerender(<Harness mergeRequests={[mergeRequest(9), mergeRequest(1)]} />);
    expect(cursorIds()).toEqual([]);
  });

  it("hides the cursor when its row leaves the list, and the keys start on the page again", () => {
    const { rerender } = render(<Harness mergeRequests={many(45)} />);
    run("move.last", "G");
    rerender(<Harness mergeRequests={many(44)} />);
    expect(cursorIds()).toEqual([]);
    run("move.down", "j");
    expect(screen.getByText("41–44 of 44")).toBeInTheDocument();
  });

  it("moves the focus off a clicked title when a key moves the cursor, so Enter opens the cursor's row", () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    render(<Harness mergeRequests={many(3)} />);
    const clicked = screen.getAllByRole("link")[0] as HTMLElement;
    clicked.focus();
    expect(clicked).toHaveFocus();

    run("move.down", "j");
    expect(listBody()).toHaveFocus();
    run("issue.open", "Enter");
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${GITLAB}/g/p/-/merge_requests/1`);
  });

  it("acts only on a row of the page on screen", () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    render(<Harness mergeRequests={many(45)} />);
    run("move.down", "j");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("21–40 of 45")).toBeInTheDocument();
    expect(announcement()).toBe("");

    expect(dispatchCommand("issue.open", "Enter")).toBe(false);
    expect(dispatchCommand("move.down", "ArrowDown")).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    run("move.down", "j");
    expect(cursorIds()).toEqual([21]);
  });

  it("leaves the search box with Escape, and goes to the first row with Enter", () => {
    render(<Harness mergeRequests={many(3)} />);
    const box = screen.getByRole("searchbox", { name: "Search merge requests" }) as HTMLInputElement;
    run("search.focus", "/");
    fireEvent.change(box, { target: { value: "Merge" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).not.toHaveFocus();
    expect(box).toHaveValue("Merge");
    expect(cursorIds()).toEqual([]);

    box.focus();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box).not.toHaveFocus();
    expect(cursorIds()).toEqual([1]);
  });

  it("keeps the focus in the search box on Enter when nothing matches, or the shortcuts are off", () => {
    const { rerender } = render(<Harness mergeRequests={many(3)} />);
    const box = screen.getByRole("searchbox", { name: "Search merge requests" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "zzz" } });
    box.focus();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box).toHaveFocus();

    fireEvent.change(box, { target: { value: "" } });
    rerender(<Harness mergeRequests={many(3)} shortcutsEnabled={false} />);
    box.focus();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box).toHaveFocus();
    expect(cursorIds()).toEqual([]);
  });

  it("scrolls to the cursor when the page follows it by itself", () => {
    const { rerender } = render(<Harness mergeRequests={many(45)} />);
    run("move.last", "G");
    expect(scrolled).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText("21–40 of 45")).toBeInTheDocument();
    // A turn by the mouse does not scroll.
    expect(scrolled).toHaveBeenCalledTimes(1);

    rerender(<Harness mergeRequests={many(45)} />);
    expect(screen.getByText("41–45 of 45")).toBeInTheDocument();
    expect(scrolled).toHaveBeenCalledTimes(2);
  });

  it("moves a shown cursor to a clicked row, and shows none when it was hidden", () => {
    render(<Harness mergeRequests={many(5)} />);
    fireEvent.click(screen.getByText("Merge request 4"));
    expect(cursorIds()).toEqual([]);

    run("move.down", "j");
    fireEvent.click(screen.getByText("Merge request 4"));
    expect(cursorIds()).toEqual([4]);
    run("move.down", "j");
    expect(cursorIds()).toEqual([5]);
  });

  it("brings the cursor back with list.focus, panel.leave and panel.apply: on its row, else the first", () => {
    render(<Harness mergeRequests={many(5)} />);
    for (const id of ["list.focus", "panel.leave", "panel.apply"] as const) {
      run("cursor.clear", "Escape");
      expect(run(id)).toBe(true);
      expect(cursorIds()).toEqual([1]);
    }
    run("move.down", "j");
    run("list.focus");
    expect(cursorIds()).toEqual([2]);
  });

  it("has no cursor while the shortcuts are off", () => {
    const { rerender } = render(<Harness mergeRequests={many(3)} />);
    run("move.down", "j");
    expect(cursorIds()).toEqual([1]);
    rerender(<Harness mergeRequests={many(3)} shortcutsEnabled={false} />);
    expect(cursorIds()).toEqual([]);
    expect(announcement()).toBe("");
    run("move.down", "j");
    expect(cursorIds()).toEqual([]);
  });
});

describe("to-dos", () => {
  const doneIds = (): DoneTodos => new Map();
  const items = (count: number, extra: (n: number) => Partial<MyTodo> = () => ({})) =>
    Array.from({ length: count }, (_, i) => todo(i + 1, extra(i + 1)));

  async function renderTodos({
    list = items(3),
    issues = [],
    onNotify = vi.fn(),
    ids = doneIds(),
  }: { list?: MyTodo[]; issues?: IssueItem[]; onNotify?: (m: string, tone?: "error") => void; ids?: DoneTodos } = {}) {
    fetchTodos.mockResolvedValue({ items: list, more: false });
    const onShowIssue = vi.fn();
    const view = render(
      <TodoPanel issues={issues} doneIds={ids} controls={null} onShowIssue={onShowIssue} onNotify={onNotify} />,
    );
    await screen.findByText(list[0]?.title ?? "To-dos");
    return { onShowIssue, onNotify, ...view };
  }

  it("moves, pages, jumps and announces like the merge requests", async () => {
    await renderTodos({ list: items(45) });
    run("move.down", "j");
    run("move.halfDown", "PageDown");
    expect(cursorIds()).toEqual([11]);
    expect(announcement()).toBe("To-do: Todo 11");
    run("page.next", "]");
    expect(cursorIds()).toEqual([21]);
    run("move.last", "G");
    expect(cursorIds()).toEqual([45]);
    run("move.first", "g");
    expect(cursorIds()).toEqual([1]);
    run("cursor.clear", "Escape");
    expect(cursorIds()).toEqual([]);
    expect(announcement()).toBe("");
  });

  it("focuses the search box with /", async () => {
    await renderTodos();
    run("search.focus", "/");
    expect(screen.getByRole("searchbox", { name: "Search to-dos" })).toHaveFocus();
  });

  it("opens a to-do of a dashboard issue in the drawer and anything else in GitLab", async () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    const { onShowIssue } = await renderTodos({
      list: [todo(1, { target_id: 11 }), todo(2, { target_type: "MergeRequest", target_id: 11 }), todo(3, { target_id: 77 })],
      issues: [issue(11)],
    });

    run("move.down", "j");
    run("issue.open", "Enter");
    expect(onShowIssue).toHaveBeenCalledExactlyOnceWith(11);
    expect(openExternal).not.toHaveBeenCalled();

    run("move.down", "j");
    run("issue.open", "o");
    run("move.down", "j");
    run("issue.open", "Space");
    expect(openExternal).toHaveBeenNthCalledWith(1, `${GITLAB}/g/p/-/issues/102`);
    expect(openExternal).toHaveBeenNthCalledWith(2, `${GITLAB}/g/p/-/issues/103`);
    expect(onShowIssue).toHaveBeenCalledTimes(1);
  });

  it("shows the error of a failing open as a toast", async () => {
    hostWith(async () => {
      throw new Error("no browser");
    });
    const onNotify = vi.fn();
    await renderTodos({ onNotify });
    run("move.down", "j");
    run("issue.open", "Enter");
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith("no browser", "error"));
  });

  describe("D", () => {
    it("asks for a cursor first", async () => {
      const { onNotify } = await renderTodos();
      expect(run("todo.done", "D")).toBe(true);
      expect(onNotify).toHaveBeenCalledWith("Select a to-do first (j/k)");
      expect(markTodoDone).not.toHaveBeenCalled();
    });

    it("marks the to-do under the cursor as done and moves the cursor to the next row", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos();
      run("move.down", "j");
      run("move.down", "j");
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      expect(markTodoDone).toHaveBeenCalledExactlyOnceWith(2);
      await waitFor(() => expect(rowIds()).toEqual([1, 3]));
      expect(cursorIds()).toEqual([3]);
      expect(announcement()).toBe("To-do: Todo 3");
    });

    it("moves the cursor to the previous row when the last one was marked", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos();
      run("move.last", "G");
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      await waitFor(() => expect(rowIds()).toEqual([1, 2]));
      expect(cursorIds()).toEqual([2]);
    });

    it("sends no second request while one runs", async () => {
      const pending = deferred<{ ok: boolean }>();
      markTodoDone.mockReturnValue(pending.promise);
      await renderTodos();
      run("move.down", "j");
      run("todo.done", "D");
      run("todo.done", "D");
      expect(markTodoDone).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Mark as done: Todo 1" })).toBeDisabled();
      await act(async () => pending.resolve({ ok: true }));
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(cursorIds()).toEqual([2]);
    });

    it("never leaves the focus on a button, so the next Enter or Space cannot mark another to-do", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos();
      run("move.down", "j");
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(document.activeElement?.tagName).not.toBe("BUTTON");
      expect(document.activeElement?.closest(".todo-done")).toBeNull();

      // Focus that sat in the removed row goes to the list, not to the next row's button.
      screen.getByRole("button", { name: "Mark as done: Todo 3" }).focus();
      run("move.last", "G");
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      await waitFor(() => expect(rowIds()).toEqual([2]));
      expect(document.activeElement?.closest(".todo-done")).toBeNull();
    });

    it("puts the focus on the list when a key shows the cursor after a click on Mark as done", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      const { onShowIssue } = await renderTodos({
        list: [todo(1, { target_id: 11 }), todo(2, { target_id: 12 }), todo(3, { target_id: 13 })],
        issues: [issue(11), issue(12), issue(13)],
      });
      // The mouse keeps its focus behavior while no cursor is shown: the next row's button.
      const button = screen.getByRole("button", { name: "Mark as done: Todo 1" });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(screen.getByRole("button", { name: "Mark as done: Todo 2" })).toHaveFocus();

      run("move.down", "j");
      expect(listBody()).toHaveFocus();
      run("issue.open", "Enter");
      expect(onShowIssue).toHaveBeenCalledExactlyOnceWith(12);
      expect(markTodoDone).toHaveBeenCalledTimes(1);
    });

    it("puts the focus on the list after a click on Mark as done while the cursor is shown", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      const { onShowIssue } = await renderTodos({
        list: [todo(1, { target_id: 11 }), todo(2, { target_id: 12 }), todo(3, { target_id: 13 })],
        issues: [issue(11), issue(12), issue(13)],
      });
      run("move.down", "j");
      const button = screen.getByRole("button", { name: "Mark as done: Todo 1" });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(listBody()).toHaveFocus();

      run("move.down", "j");
      run("issue.open", "Enter");
      expect(onShowIssue).toHaveBeenCalledExactlyOnceWith(13);
      expect(markTodoDone).toHaveBeenCalledTimes(1);
    });

    it("puts the focus on the list when D is pressed with a button of another row focused", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos();
      run("move.down", "j");
      screen.getByRole("button", { name: "Mark as done: Todo 3" }).focus();
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(listBody()).toHaveFocus();
    });

    it("acts only on a row of the page on screen", async () => {
      const { onNotify } = await renderTodos({ list: items(45) });
      run("move.down", "j");
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.getByText("21–40 of 45")).toBeInTheDocument();

      expect(run("todo.done", "D")).toBe(true);
      expect(onNotify).toHaveBeenCalledWith("Select a to-do first (j/k)");
      expect(markTodoDone).not.toHaveBeenCalled();
      expect(dispatchCommand("issue.open", "o")).toBe(false);
    });

    it("stays on the page when a to-do is marked as done there by mouse while the cursor is on another page", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos({ list: items(45) });
      run("move.down", "j");
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      fireEvent.click(screen.getByRole("button", { name: "Mark as done: Todo 23" }));
      await waitFor(() => expect(rowIds()).not.toContain(23));
      expect(rowIds()[0]).toBe(21);
      expect(cursorIds()).toEqual([24]);
    });

    it("keeps the mouse focus behavior: the next row's button gets the focus", async () => {
      markTodoDone.mockResolvedValue({ ok: true });
      await renderTodos();
      const button = screen.getByRole("button", { name: "Mark as done: Todo 1" });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(rowIds()).toEqual([2, 3]));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mark as done: Todo 2" }));
    });

    it("keeps the row and shows the error when GitLab refuses", async () => {
      markTodoDone.mockRejectedValue(new Error("nope"));
      await renderTodos();
      run("move.down", "j");
      await act(async () => {
        dispatchCommand("todo.done", "D");
      });
      expect(await screen.findByText("nope")).toBeInTheDocument();
      expect(rowIds()).toEqual([1, 2, 3]);
      expect(cursorIds()).toEqual([1]);
    });
  });
});

describe("in the app", () => {
  const payload = {
    issues: [issue(1, { assignee: "me" }), issue(2, { assignee: "ann" })],
    merge_requests: [
      mergeRequest(10, { author: "me" }),
      mergeRequest(11, { author: "ann" }),
      mergeRequest(12, { author: "ann", reviewers: ["bob"] }),
    ],
    filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: "2026-01-01", max_date: "2026-01-31" },
    label_styles: {},
    stages: [],
    palettes: { light: {}, dark: {}, priority_order: [] },
    sync_status: { status: "ok", last_sync: "now", projects: [] },
    version: "1",
    generated_at: "2026-01-02T00:00:00Z",
  } as unknown as DashboardPayload;

  const pressed = () =>
    within(screen.getByRole("group", { name: "List" }))
      .getAllByRole("button")
      .find((b) => b.getAttribute("aria-pressed") === "true")?.textContent;
  const account = () => screen.getByRole("button", { name: /^Account:/ });
  const mineChip = () => screen.queryByRole("button", { name: /Assignee: me|Mine: @me/ });

  async function show(search = "") {
    fetchDashboard.mockResolvedValue(payload);
    window.history.replaceState(null, "", `/${search}`);
    render(<App />);
    await screen.findByRole("group", { name: "List" });
    // The list registers its keys in an effect, which can run after it appeared.
    await act(async () => undefined);
  }
  const sequence = (...keys: string[]) => keys.forEach((key) => press(key));

  it("switches the list with g i, g m and g d, as the switch does", async () => {
    setGitLabToken("glpat-a");
    await show();
    sequence("g", "m");
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(pressed()).toBe("Merge requests");
    await waitFor(() => expect(window.location.search).toBe("?list=merge-requests"));

    sequence("g", "d");
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
    expect(pressed()).toBe("To-dos");

    sequence("g", "i");
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(pressed()).toBe("Issues");
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("switches the list from the merge requests too", async () => {
    await show("?list=merge-requests");
    sequence("g", "d");
    expect(await screen.findByText("Todo 1")).toBeInTheDocument();
  });

  it("does nothing in the static demo", async () => {
    demo.on = true;
    fetchDashboard.mockResolvedValue(payload);
    render(<App />);
    expect(await screen.findByRole("region", { name: "Issues" })).toBeInTheDocument();
    sequence("g", "m");
    sequence("g", "d");
    sequence("M");
    expect(screen.getByRole("region", { name: "Issues" })).toBeInTheDocument();
    expect(fetchTodos).not.toHaveBeenCalled();
  });

  it("does nothing before the data is loaded", async () => {
    fetchDashboard.mockReturnValue(new Promise(() => undefined));
    render(<App />);
    expect(await screen.findByText("Loading analytics dataset...")).toBeInTheDocument();
    sequence("g", "d");
    sequence("M");
    expect(fetchTodos).not.toHaveBeenCalled();
    expect(screen.getByText("Loading analytics dataset...")).toBeInTheDocument();
  });

  it("toggles Mine with M on the issues and on the merge requests", async () => {
    setGitLabToken("glpat-a");
    await show();
    await waitFor(() => expect(account()).toHaveAttribute("aria-label", "Account: @me"));

    press("M", { shiftKey: true });
    expect(mineChip()).not.toBeNull();
    expect(window.location.search).toContain("f_assignee=me");
    press("M", { shiftKey: true });
    expect(mineChip()).toBeNull();

    sequence("g", "m");
    await screen.findByRole("region", { name: "Merge requests" });
    press("M", { shiftKey: true });
    expect(mineChip()).not.toBeNull();
    expect(screen.getByText("1 merge request")).toBeInTheDocument();
  });

  it("opens the account menu with the connect form on M when the identity is unknown", async () => {
    await show();
    press("M", { shiftKey: true });
    expect(screen.getByRole("dialog", { name: "GitLab account" })).toBeInTheDocument();
    expect(account()).toHaveAttribute("aria-expanded", "true");
    expect(mineChip()).toBeNull();
  });

  it("does nothing with M in the to-dos", async () => {
    setGitLabToken("glpat-a");
    await show("?list=todos");
    await screen.findByText("Todo 1");
    press("M", { shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("drives the merge requests with the keys", async () => {
    await show("?list=merge-requests");
    press("j");
    expect(cursorIds()).toEqual([10]);
    press("j");
    press("ArrowDown");
    expect(cursorIds()).toEqual([12]);
    press("k");
    expect(cursorIds()).toEqual([11]);
    press("/");
    expect(screen.getByRole("searchbox", { name: "Search merge requests" })).toHaveFocus();
  });

  it("scrolls the page with the arrow keys until the cursor is shown", async () => {
    await show("?list=merge-requests");
    expect(press("ArrowDown")).toBe(true);
    expect(cursorIds()).toEqual([]);
    expect(press("j")).toBe(false);
    expect(press("ArrowDown")).toBe(false);
    expect(cursorIds()).toEqual([11]);
  });

  it("opens a to-do for an issue of the dashboard in the drawer with Enter, and marks done with D", async () => {
    setGitLabToken("glpat-a");
    markTodoDone.mockResolvedValue({ ok: true });
    fetchTodos.mockResolvedValue({ items: [todo(1, { target_id: 2 }), todo(2)], more: false });
    await show("?list=todos");
    await screen.findByText("Todo 1");

    press("D", { shiftKey: true });
    expect(markTodoDone).not.toHaveBeenCalled();
    press("j");
    press("Enter");
    expect(await screen.findByLabelText("drawer")).toHaveTextContent("Issue 2");

    press("D", { shiftKey: true });
    expect(markTodoDone).toHaveBeenCalledExactlyOnceWith(1);
    await waitFor(() => expect(rowIds()).toEqual([2]));
    expect(cursorIds()).toEqual([2]);
  });

  it("does nothing with D in the other lists", async () => {
    setGitLabToken("glpat-a");
    await show("?list=merge-requests");
    press("j");
    press("D", { shiftKey: true });
    expect(markTodoDone).not.toHaveBeenCalled();
    expect(screen.queryByText(/Select a to-do first/)).toBeNull();
    sequence("g", "i");
    await screen.findByRole("region", { name: "Issues" });
    press("D", { shiftKey: true });
    expect(screen.queryByText(/Select a to-do first/)).toBeNull();
  });

  it("shows the toast for D without a cursor", async () => {
    setGitLabToken("glpat-a");
    await show("?list=todos");
    await screen.findByText("Todo 1");
    press("D", { shiftKey: true });
    expect(await screen.findByText("Select a to-do first (j/k)")).toBeInTheDocument();
  });

  it("moves the keys to the list when g i, g m or g d is pressed in the drawer pane", async () => {
    setGitLabToken("glpat-a");
    fetchTodos.mockResolvedValue({ items: [todo(1, { target_id: 2 })], more: false });
    await show("?list=todos");
    await screen.findByText("Todo 1");
    press("j");
    press("Enter");
    await screen.findByLabelText("drawer");
    press("l", { ctrlKey: true });
    expect(document.querySelector(".insights-app")).toHaveAttribute("data-key-pane", "drawer");

    sequence("g", "m");
    expect(await screen.findByRole("region", { name: "Merge requests" })).toBeInTheDocument();
    expect(document.querySelector(".insights-app")).toHaveAttribute("data-key-pane", "list");
    expect(screen.getByLabelText("drawer")).toBeInTheDocument();
  });

  it("ignores a repeated D, so a held key marks one to-do", async () => {
    setGitLabToken("glpat-a");
    markTodoDone.mockResolvedValue({ ok: true });
    fetchTodos.mockResolvedValue({ items: [todo(1), todo(2), todo(3)], more: false });
    await show("?list=todos");
    await screen.findByText("Todo 1");
    press("j");

    press("D", { shiftKey: true, repeat: true });
    expect(markTodoDone).not.toHaveBeenCalled();
    press("D", { shiftKey: true });
    await waitFor(() => expect(rowIds()).toEqual([2, 3]));
    press("D", { shiftKey: true, repeat: true });
    press("D", { shiftKey: true, repeat: true });
    expect(markTodoDone).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("opens the cursor's row with a real Enter after a click on Mark as done", async () => {
    setGitLabToken("glpat-a");
    markTodoDone.mockResolvedValue({ ok: true });
    fetchTodos.mockResolvedValue({ items: [todo(1), todo(2), todo(3, { target_id: 2 })], more: false });
    await show("?list=todos");
    await screen.findByText("Todo 1");
    press("j");
    const button = screen.getByRole("button", { name: "Mark as done: Todo 1" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(rowIds()).toEqual([2, 3]));

    press("j");
    press("j", {}, document.activeElement ?? document.body);
    press("Enter", {}, document.activeElement ?? document.body);
    expect(await screen.findByLabelText("drawer")).toHaveTextContent("Issue 2");
    expect(markTodoDone).toHaveBeenCalledTimes(1);
  });

  it("hides the cursor when the shortcuts are turned off", async () => {
    await show("?list=merge-requests");
    press("j");
    expect(cursorIds()).toEqual([10]);
    press("?", { shiftKey: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Keyboard shortcuts (vim-style)" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(cursorIds()).toEqual([]);
  });
});
