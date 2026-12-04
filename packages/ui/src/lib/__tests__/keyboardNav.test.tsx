import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { App } from "../../App";
import { setHost, type InsightsHost } from "../host";
import type { DashboardPayload, IssueItem, RuleSetsResponse } from "../types";

const fetchDashboard = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: async () => ({ authenticated: false }),
  fetchRules: async () => rules,
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
}));

vi.mock("../../components/IssueDrawer", () => ({
  IssueDrawer: ({
    issue,
    onClose,
    onShowIssue,
    onBack,
    previous,
  }: {
    issue: IssueItem;
    onClose: () => void;
    onShowIssue: (id: number) => void;
    onBack: () => void;
    previous: IssueItem | null;
  }) => (
    <aside aria-label="drawer">
      <h2>{issue.title}</h2>
      <button type="button" onClick={() => onShowIssue(issue.id > 105 ? issue.id - 5 : issue.id + 5)}>
        related
      </button>
      {previous && (
        <button type="button" onClick={onBack}>
          back
        </button>
      )}
      <button type="button" onClick={onClose}>
        close
      </button>
    </aside>
  ),
}));
vi.mock("../../components/NewIssueDialog", () => ({
  NewIssueDialog: () => <div role="dialog" aria-label="New issue" />,
}));
vi.mock("../../components/OverviewWorkspace", () => ({
  OverviewWorkspace: ({ issuePanel }: { issuePanel: React.ReactNode }) => <>{issuePanel}</>,
}));

const COUNT = 25;
const item = (n: number) => ({
  id: 100 + n,
  iid: n,
  project_id: 3,
  title: `Issue ${100 + n}`,
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: ["bug"],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  web_url: `https://gitlab.example.com/g/p/-/issues/${n}`,
  assignee: "Ada",
  milestone: "M1",
  milestone_id: 1,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 3,
  cycle_time: null,
  is_stale: false,
  issue_type: "Bug",
  impact: null,
  priority: n % 2 === 0 ? "High" : "Low",
  priority_rank: n % 2 === 0 ? 1 : 2,
  team: "Core",
  stage: n <= 12 ? "Todo" : "Doing",
  stage_type: "active",
  stage_order: n <= 12 ? 1 : 2,
  days_in_stage: n,
  quality_signals: [],
  quality_hints: [],
});

const payload = {
  issues: Array.from({ length: COUNT }, (_, i) => item(i + 1)),
  filter_options: { teams: ["Core"], contexts: [], milestones: ["M1"], min_date: null, max_date: null },
  label_styles: {},
  stages: [],
  palettes: { light: {}, dark: {}, priority_order: [] },
  sync_status: { status: "ok", last_sync: "now", projects: [] },
  version: "1",
  generated_at: "2026-01-02T00:00:00Z",
} as unknown as DashboardPayload;

const rules = {
  rule_sets: [],
  load_errors: {},
  source: "user",
  default_name: "default",
  palette_defaults: { light: {}, dark: {} },
} as unknown as RuleSetsResponse;

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });
const intoDrawer = () => press("l", { ctrlKey: true });
const type = (keys: string) => {
  for (const key of keys) press(key);
};

const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) =>
    Number(row.dataset.issueId),
  );
const cardIds = () =>
  [...document.querySelectorAll<HTMLElement>(".board-card[data-issue-id]")].map((card) =>
    Number(card.dataset.issueId),
  );
const cursor = () => {
  const el = document.querySelector<HTMLElement>('[aria-current="true"][data-issue-id]');
  return el ? Number(el.dataset.issueId) : null;
};
const announcement = () =>
  document.querySelector('.issue-panel [aria-live="polite"]')?.textContent ?? "";
const search = () => screen.getByRole("combobox", { name: "Search issues" }) as HTMLInputElement;
const drawerTitle = () => screen.queryByRole("heading", { level: 2 })?.textContent ?? null;

async function renderApp(url = "/") {
  window.history.replaceState(null, "", url);
  render(<App />);
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
  // The table reports its rows from an effect; let it settle before a key is pressed.
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  fetchDashboard.mockReset().mockResolvedValue(payload);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("list cursor in the table", () => {
  it("starts hidden and moves with j and k, the arrows, gg and G", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    expect(cursor()).toBeNull();

    press("j");
    expect(cursor()).toBe(ids[0]);
    type("j");
    expect(cursor()).toBe(ids[1]);
    press("k");
    expect(cursor()).toBe(ids[0]);
    press("k");
    expect(cursor()).toBe(ids[0]);

    type("jjj");
    expect(cursor()).toBe(ids[3]);
    press("ArrowDown");
    expect(cursor()).toBe(ids[4]);
    press("ArrowUp");
    expect(cursor()).toBe(ids[3]);

    press("G", { shiftKey: true });
    expect(cursor()).toBe(ids[ids.length - 1]);
    type("gg");
    expect(cursor()).toBe(ids[0]);
    press("G", { shiftKey: true });
    expect(cursor()).toBe(ids[ids.length - 1]);
  });

  it("marks the row with aria-current and announces the issue politely", async () => {
    await renderApp();
    press("j");
    const row = document.querySelector<HTMLElement>("tbody tr[aria-current='true']");
    expect(row).not.toBeNull();
    expect(row).toHaveClass("issue-row-cursor");
    const id = Number(row?.dataset.issueId);
    expect(announcement()).toBe(`Issue #${id - 100} Issue ${id}`);
    expect(document.querySelectorAll("[aria-current='true']").length).toBe(1);
  });

  it("leaves Arrow keys, PageDown and Space to the page until the keyboard has put the cursor there", async () => {
    await renderApp();
    expect(press("ArrowDown")).toBe(true);
    expect(press("PageDown")).toBe(true);
    expect(press(" ")).toBe(true);
    expect(cursor()).toBeNull();
    press("j");
    expect(press("ArrowDown")).toBe(false);
    expect(press("PageDown")).toBe(false);
  });

  it("follows the sorted order of the table, not the data order", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const defaultFirst = rowIds()[0];
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    await act(async () => {});
    const sorted = rowIds();
    expect(sorted[0]).not.toBe(defaultFirst);
    press("j");
    expect(cursor()).toBe(sorted[0]);
    type("jjjj");
    expect(cursor()).toBe(sorted[4]);

    press("G", { shiftKey: true });
    expect(cursor()).toBe(sorted[sorted.length - 1]);

    // The reversed order moves the issue off the first page: the cursor goes to the first row.
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    await act(async () => {});
    const reversed = rowIds();
    expect(reversed).not.toEqual(sorted);
    expect(cursor()).toBe(reversed.includes(sorted[sorted.length - 1] ?? 0) ? sorted[sorted.length - 1] : reversed[0]);
  });

  it("is limited to the current page, and ] and [ change the page", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const first = rowIds();
    expect(first).toHaveLength(10);

    press("j");
    type("jjjjjjjjj");
    expect(cursor()).toBe(first[9]);
    press("j");
    expect(cursor()).toBe(first[9]);

    press("]");
    await waitFor(() => expect(rowIds()).not.toEqual(first));
    const second = rowIds();
    await waitFor(() => expect(cursor()).toBe(second[0]));
    expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument();

    press("[");
    await waitFor(() => expect(rowIds()).toEqual(first));
    await waitFor(() => expect(cursor()).toBe(first[0]));

    press("]");
    await waitFor(() => expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument());
    press("]");
    await waitFor(() => expect(screen.getByText(/21–25 of 25/)).toBeInTheDocument());
    press("]");
    expect(screen.getByText(/21–25 of 25/)).toBeInTheDocument();
  });

  it("goes to the first and last issue of the whole list across pages", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const first = rowIds();
    press("]");
    await waitFor(() => expect(rowIds()).not.toEqual(first));
    const second = rowIds();
    press("]");
    await waitFor(() => expect(rowIds()).not.toEqual(second));
    const third = rowIds();
    expect(third).toHaveLength(5);
    press("[");
    press("[");
    await waitFor(() => expect(rowIds()).toEqual(first));

    press("j");
    press("G", { shiftKey: true });
    await waitFor(() => expect(rowIds()).toEqual(third));
    await waitFor(() => expect(cursor()).toBe(third[4]));
    expect(screen.getByText(/21–25 of 25/)).toBeInTheDocument();

    type("gg");
    await waitFor(() => expect(rowIds()).toEqual(first));
    await waitFor(() => expect(cursor()).toBe(first[0]));

    press("G", { shiftKey: true });
    await waitFor(() => expect(cursor()).toBe(third[4]));
  });

  it("follows the cursor issue to its page when the page size shrinks under it", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const all = rowIds();
    expect(all).toHaveLength(25);
    fireEvent.click(screen.getByRole("button", { name: "20" }));
    press("j");
    type("jjjjjjjjjjjjjjjjjjj");
    expect(cursor()).toBe(all[19]);

    fireEvent.click(screen.getByRole("button", { name: "10" }));
    await act(async () => {});
    expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument();
    expect(rowIds()).toEqual(all.slice(10, 20));
    expect(cursor()).toBe(all[19]);
  });

  it("falls back to the first row when the cursor issue is gone from the list", async () => {
    await renderApp();
    press("j");
    type("jj");
    fireEvent.change(search(), { target: { value: `Issue ${rowIds()[7]}` } });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(cursor()).toBe(rowIds()[0]);
  });

  it("pages half a page with Ctrl-d and Ctrl-u, and with PageDown and PageUp", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const ids = rowIds();
    press("j");
    press("d", { ctrlKey: true });
    expect(cursor()).toBe(ids[5]);
    press("u", { ctrlKey: true });
    expect(cursor()).toBe(ids[0]);
    press("PageDown");
    expect(cursor()).toBe(ids[5]);
    press("PageUp");
    expect(cursor()).toBe(ids[0]);
  });

  it("keeps the cursor on the same issue when a filter still shows it and moves it when not", async () => {
    await renderApp("/?f_priority=High");
    const high = rowIds();
    press("j");
    type("jj");
    const onIssue = cursor();
    expect(onIssue).toBe(high[2]);

    press("x");
    await waitFor(() => expect(window.location.search).not.toContain("f_priority"));
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(high.length));
    expect(cursor()).toBe(onIssue);

    fireEvent.change(search(), { target: { value: `Issue ${rowIds()[7]}` } });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(cursor()).toBe(rowIds()[0]);
  });

  it("moves the cursor to the issue a click opens or lands in, in the table and the board", async () => {
    await renderApp();
    type("jjj");
    const third = rowIds()[2];
    expect(cursor()).toBe(third);

    const sixth = rowIds()[5]!;
    const row = document.querySelector(`tbody tr[data-issue-id="${sixth}"]`)!;
    fireEvent.click(row.querySelector(".issue-link")!);
    expect(cursor()).toBe(sixth);
    press("j");
    expect(cursor()).toBe(rowIds()[6]);

    const second = rowIds()[1]!;
    fireEvent.click(document.querySelector(`tbody tr[data-issue-id="${second}"] td`)!);
    expect(cursor()).toBe(second);

    type("gb");
    await act(async () => {});
    press("j");
    const card = cardIds()[3]!;
    fireEvent.click(document.querySelector(`.board-card[data-issue-id="${card}"]`)!);
    expect(cursor()).toBe(card);
  });

  it("does not show a cursor after a click while the keyboard has not put one there", async () => {
    await renderApp();
    fireEvent.click(document.querySelector("tbody tr[data-issue-id] .issue-link")!);
    expect(cursor()).toBeNull();
  });

  it("opens the issue in the drawer with Enter and o", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("Enter");
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    cleanup();

    await renderApp();
    press("j");
    press("j");
    press("o");
    expect(drawerTitle()).toBe(`Issue ${rowIds()[1]}`);
  });

  it("opens the cursor issue with Space like Enter and keeps the list context", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    const covered = (id: number) =>
      within(document.querySelector(`[data-issue-id="${id}"]`) as HTMLElement)
        .getByRole("button", { name: /as covered today/ })
        .getAttribute("aria-label")
        ?.startsWith("Unmark");
    press("j");
    press("j");
    expect(covered(ids[1])).toBe(false);
    press(" ");
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(covered(ids[1])).toBe(true);

    // The list keeps the keys: the cursor moves and the drawer stays on the opened issue.
    press("ArrowDown");
    expect(cursor()).toBe(ids[2]);
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    press("G", { shiftKey: true });
    expect(cursor()).toBe(ids[ids.length - 1]);
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(covered(ids[2])).toBe(false);

    // Ctrl+l moves the keys to the drawer: arrows stay with the drawer, J and K walk its issues without marking them.
    press("l", { ctrlKey: true });
    press("ArrowDown");
    expect(cursor()).toBe(ids[ids.length - 1]);
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
    expect(covered(ids[2])).toBe(false);
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
  });

  it("does not open with Space without a cursor, and leaves Space to a focused button", async () => {
    await renderApp();
    press(" ");
    expect(drawerTitle()).toBeNull();
    press("j");
    expect(press(" ", {}, screen.getByRole("button", { name: "Open" }))).toBe(true);
    expect(drawerTitle()).toBeNull();
  });

  it("does not mark issues as covered when j and k move the cursor, only when Enter or Space opens one", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    const covered = (id: number) =>
      within(document.querySelector(`[data-issue-id="${id}"]`) as HTMLElement)
        .getByRole("button", { name: /as covered today/ })
        .getAttribute("aria-label")
        ?.startsWith("Unmark");
    press("j");
    press("j");
    press("j");
    expect([covered(ids[0]), covered(ids[1]), covered(ids[2])]).toEqual([false, false, false]);
    press("Enter");
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
    expect(covered(ids[2])).toBe(true);
    // Stepping through the list, or through the issues of the drawer, is not viewing them either.
    press("j");
    expect(cursor()).toBe(ids[3]);
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
    expect(covered(ids[3])).toBe(false);
    press("l", { ctrlKey: true });
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[3]}`);
    expect(covered(ids[3])).toBe(false);
    press("Enter");
    expect(covered(ids[3])).toBe(true);
  });

  it("puts the cursor on the first result when Enter is pressed in the search box", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const box = screen.getByRole("combobox", { name: "Search issues" });
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "Issue 1" } });
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
    const results = rowIds();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box).not.toHaveFocus();
    expect(cursor()).toBe(results[0]);
    press("j");
    expect(cursor()).toBe(results[1]);
  });

  it("keeps the pane when the drawer navigates to a related issue or back", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    press("j");
    press(" ");
    press("l", { ctrlKey: true });
    const related = ids[0] > 105 ? ids[0] - 5 : ids[0] + 5;
    fireEvent.click(screen.getByRole("button", { name: "related" }));
    expect(drawerTitle()).toBe(`Issue ${related}`);
    // The drawer context still applies: the list-only arrow key does not move the cursor.
    press("ArrowDown");
    expect(cursor()).toBe(ids[0]);
    expect(drawerTitle()).toBe(`Issue ${related}`);

    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("ArrowDown");
    expect(cursor()).toBe(ids[0]);
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
  });

  it("keeps stepping through issues across the edge of a page, without marking them", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const first = rowIds();
    type("jjjjjjjjjj");
    expect(cursor()).toBe(first[9]);
    press(" ");
    expect(drawerTitle()).toBe(`Issue ${first[9]}`);
    press("l", { ctrlKey: true });
    press("J", { shiftKey: true });
    await waitFor(() => expect(rowIds()).not.toEqual(first));
    const second = rowIds();
    await waitFor(() => expect(cursor()).toBe(second[0]));
    expect(drawerTitle()).toBe(`Issue ${second[0]}`);
    press("J", { shiftKey: true });
    expect(cursor()).toBe(second[1]);
    expect(drawerTitle()).toBe(`Issue ${second[1]}`);
  });

  it("does not take Enter from a focused button", async () => {
    await renderApp();
    press("j");
    expect(press("Enter", {}, screen.getByRole("button", { name: "Open" }))).toBe(true);
    expect(drawerTitle()).toBeNull();
  });

  it("scrolls to the cursor when a key moves it, not when the list changes under it", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    await renderApp();
    press("j");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    scrollIntoView.mockClear();

    // A sort re-renders the list (the page follows the cursor issue), and a filter that hides
    // the issue moves the cursor by itself.
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    await act(async () => {});
    fireEvent.change(search(), { target: { value: `Issue ${rowIds()[0]}` } });
    await waitFor(() => expect(rowIds()).toHaveLength(1));
    expect(cursor()).toBe(rowIds()[0]);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("hides the cursor with Escape", async () => {
    await renderApp();
    press("j");
    expect(cursor()).not.toBeNull();
    press("Escape");
    expect(cursor()).toBeNull();
  });
});

describe("list cursor on the board", () => {
  async function boardApp() {
    await renderApp();
    type("gb");
    await waitFor(() => expect(cardIds().length).toBeGreaterThan(0));
  }
  const lane = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".board-lane")]
      .map((el) => [...el.querySelectorAll<HTMLElement>(".board-card")].map((c) => Number(c.dataset.issueId)))
      .at(name === "Todo" ? 0 : 1) ?? [];

  it("moves between columns with h and l and within a column with j and k", async () => {
    await boardApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const todo = lane("Todo");
    const doing = lane("Doing");
    expect(todo.length).toBeGreaterThan(0);
    expect(doing.length).toBeGreaterThan(0);

    press("j");
    expect(cursor()).toBe(todo[0]);
    type("jj");
    expect(cursor()).toBe(todo[2]);
    press("l");
    expect(cursor()).toBe(doing[2]);
    press("l");
    expect(cursor()).toBe(doing[2]);
    press("k");
    expect(cursor()).toBe(doing[1]);
    press("h");
    expect(cursor()).toBe(todo[1]);
    press("h");
    expect(cursor()).toBe(todo[1]);
    press("G", { shiftKey: true });
    expect(cursor()).toBe(todo[todo.length - 1]);
    type("gg");
    expect(cursor()).toBe(todo[0]);
  });

  it("goes to the first and last card of the column across board pages", async () => {
    await boardApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const firstPage = lane("Todo");
    expect(firstPage).toHaveLength(10);
    press("j");
    press("G", { shiftKey: true });
    await waitFor(() => expect(lane("Todo")).toHaveLength(2));
    const secondPage = lane("Todo");
    await waitFor(() => expect(cursor()).toBe(secondPage[1]));
    type("gg");
    await waitFor(() => expect(lane("Todo")).toEqual(firstPage));
    await waitFor(() => expect(cursor()).toBe(firstPage[0]));
    press("G", { shiftKey: true });
    await waitFor(() => expect(cursor()).toBe(secondPage[1]));
  });

  it("follows the cursor card to its page when the cards per lane shrink", async () => {
    await boardApp();
    fireEvent.click(screen.getByRole("button", { name: "20" }));
    const todo = lane("Todo");
    expect(todo).toHaveLength(12);
    press("j");
    type("jjjjjjjjjjj");
    expect(cursor()).toBe(todo[11]);

    fireEvent.click(screen.getByRole("button", { name: "10" }));
    await act(async () => {});
    expect(lane("Todo")).toEqual(todo.slice(10));
    expect(cursor()).toBe(todo[11]);
  });

  it("marks the card with aria-current", async () => {
    await boardApp();
    press("j");
    const card = document.querySelector<HTMLElement>(".board-card[aria-current='true']");
    expect(card).toHaveClass("board-card-cursor");
  });

  it("keeps l for the next column in the list and for labels only when the drawer is open", async () => {
    await boardApp();
    press("j");
    const before = cursor();
    press("l");
    expect(cursor()).not.toBe(before);
  });
});

describe("drawer navigation", () => {
  it("steps through the visible list with J and K, staying put at the ends", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("Enter");
    intoDrawer();
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);

    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(cursor()).toBe(ids[1]);
    expect(window.location.search).toBe(`?issue=${ids[1]}`);
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("G", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
  });

  it("crosses to the next and previous page at the edge of the page, in the table", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const first = rowIds();
    press("j");
    type("jjjjjjjjj");
    press("Enter");
    intoDrawer();
    expect(drawerTitle()).toBe(`Issue ${first[9]}`);

    press("J", { shiftKey: true });
    await waitFor(() => expect(rowIds()).not.toEqual(first));
    const second = rowIds();
    await waitFor(() => expect(drawerTitle()).toBe(`Issue ${second[0]}`));
    expect(cursor()).toBe(second[0]);
    expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument();

    press("K", { shiftKey: true });
    await waitFor(() => expect(rowIds()).toEqual(first));
    await waitFor(() => expect(drawerTitle()).toBe(`Issue ${first[9]}`));
    expect(cursor()).toBe(first[9]);
  });

  it("stays on the last issue of the last page and the first of the first", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    press("j");
    press("Enter");
    intoDrawer();
    const top = drawerTitle();
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(top);
    expect(screen.getByText(/1–10 of 25/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    press("]");
    await waitFor(() => expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument());
    press("]");
    await waitFor(() => expect(screen.getByText(/21–25 of 25/)).toBeInTheDocument());
    press("G", { shiftKey: true });
    press("Enter");
    intoDrawer();
    const bottom = drawerTitle();
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(bottom);
    expect(screen.getByText(/21–25 of 25/)).toBeInTheDocument();
  });

  it("crosses to the next board page in the same column, and stays where the column has no more", async () => {
    await renderApp();
    type("gb");
    await waitFor(() => expect(cardIds().length).toBeGreaterThan(0));
    const page1 = cardIds();
    const todo = [...document.querySelectorAll(".board-lane")][0] as HTMLElement;
    const todoIds = [...todo.querySelectorAll<HTMLElement>(".board-card")].map((c) => Number(c.dataset.issueId));
    expect(todoIds).toHaveLength(10);

    press("j");
    type("jjjjjjjjj");
    press("Enter");
    intoDrawer();
    expect(drawerTitle()).toBe(`Issue ${todoIds[9]}`);
    press("J", { shiftKey: true });
    await waitFor(() => expect(cardIds()).not.toEqual(page1));
    const lane = [...document.querySelectorAll(".board-lane")][0] as HTMLElement;
    const next = Number((lane.querySelector(".board-card") as HTMLElement).dataset.issueId);
    await waitFor(() => expect(drawerTitle()).toBe(`Issue ${next}`));
    expect(cursor()).toBe(next);

    // The Todo column has 12 issues: page 2 holds two, so the second one is the end.
    press("J", { shiftKey: true });
    const last = drawerTitle();
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(last);
    press("K", { shiftKey: true });
    press("K", { shiftKey: true });
    await waitFor(() => expect(cardIds()).toEqual(page1));
    expect(drawerTitle()).toBe(`Issue ${todoIds[9]}`);
  });

  it("keeps the drawer issue and steps on from it when the page size shrinks under it", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const all = rowIds();
    fireEvent.click(screen.getByRole("button", { name: "20" }));
    press("j");
    type("jjjjjjjjjjjjjjjjjjj");
    press("Enter");
    intoDrawer();
    expect(drawerTitle()).toBe(`Issue ${all[19]}`);

    fireEvent.click(screen.getByRole("button", { name: "10" }));
    await act(async () => {});
    expect(rowIds()).toEqual(all.slice(10, 20));
    expect(cursor()).toBe(all[19]);
    expect(drawerTitle()).toBe(`Issue ${all[19]}`);

    press("J", { shiftKey: true });
    await waitFor(() => expect(drawerTitle()).toBe(`Issue ${all[20]}`));
    expect(cursor()).toBe(all[20]);
  });

  it("does not pull the page back to the drawer issue when the user turns the page", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    const first = rowIds();
    press("j");
    press("Enter");
    intoDrawer();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await act(async () => {});
    expect(rowIds()).not.toEqual(first);
    expect(screen.getByText(/11–20 of 25/)).toBeInTheDocument();
  });

  it("does not use arrows, so the drawer can scroll", async () => {
    await renderApp();
    press("j");
    press("Enter");
    intoDrawer();
    expect(press("ArrowDown")).toBe(true);
    expect(drawerTitle()).toBe(`Issue ${rowIds()[0]}`);
  });

  it("does nothing for the editor keys in the list", async () => {
    await renderApp();
    press("j");
    for (const key of ["a", "m", "d", "e", "r"]) expect(press(key)).toBe(true);
    expect(drawerTitle()).toBeNull();
  });
});

describe("g prefix and views", () => {
  it("shows the keys that can follow, and hides them on Escape and after a timeout", async () => {
    await renderApp();
    const region = () => document.querySelector(".which-key-region") as HTMLElement;
    // The live region is always in the page, empty until a sequence is pending.
    expect(region()).toHaveAttribute("role", "status");
    expect(region()).toBeEmptyDOMElement();

    press("g");
    const hint = region();
    expect(within(hint).getByText("Table view")).toBeInTheDocument();
    expect(within(hint).getByText("Board view")).toBeInTheDocument();
    expect(within(hint).getByText("Open in GitLab")).toBeInTheDocument();
    expect(hint).not.toHaveAttribute("aria-label");
    press("Escape");
    expect(region()).toBeEmptyDOMElement();

    vi.useFakeTimers();
    try {
      press("g");
      expect(within(region()).getByText("Table view")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1100);
      });
      expect(region()).toBeEmptyDOMElement();
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches views with gt and gb and toggles the charts with gc", async () => {
    await renderApp();
    const view = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });
    type("gb");
    expect(view("Board")).toHaveAttribute("aria-pressed", "true");
    type("gt");
    expect(view("Table")).toHaveAttribute("aria-pressed", "true");

    const charts = screen.getByRole("button", { name: "Charts" });
    const shown = charts.getAttribute("aria-pressed");
    type("gc");
    expect(charts.getAttribute("aria-pressed")).not.toBe(shown);
    type("gc");
    expect(charts.getAttribute("aria-pressed")).toBe(shown);
  });

  it("focuses the scope search with gs", async () => {
    await renderApp();
    type("gs");
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: /Filter scope/ }),
    );
  });

  /** A host that offers `openExternal`, as the VS Code and desktop shells do. */
  const hostWith = (openExternal: (url: string) => Promise<void>) => {
    const unused = vi.fn(async () => undefined);
    setHost({
      kind: "vscode",
      listProfiles: vi.fn(async () => [{ id: "p", name: "P", kind: "local" }]),
      saveProfile: unused,
      deleteProfile: unused,
      activeProfileId: vi.fn(async () => "p"),
      switchProfile: unused,
      validateGitLab: vi.fn(),
      discoverProjects: vi.fn(async () => []),
      capabilities: { openExternal },
    } as unknown as InsightsHost);
    onTestFinished(() => setHost(null));
  };

  it("opens the cursor issue in GitLab through the host with gx", async () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    await renderApp();
    press("j");
    const n = cursor() ?? 0;
    type("gx");
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`https://gitlab.example.com/g/p/-/issues/${n - 100}`);
  });

  it("opens the issue of the drawer in GitLab with gx", async () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    await renderApp("/?issue=105");
    await screen.findByLabelText("drawer");
    type("gx");
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://gitlab.example.com/g/p/-/issues/5");
  });

  it("opens a new tab in the browser, where there is no host", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await renderApp();
    press("j");
    const n = cursor() ?? 0;
    type("gx");
    expect(open).toHaveBeenCalledWith(`https://gitlab.example.com/g/p/-/issues/${n - 100}`, "_blank", "noopener,noreferrer");
  });

  it("says to select an issue first when there is none for gx", async () => {
    const openExternal = vi.fn(async () => undefined);
    hostWith(openExternal);
    await renderApp();
    type("gx");
    expect(await screen.findByText("Select an issue first (j/k)")).toBeInTheDocument();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("shows the error when the host cannot open the link", async () => {
    hostWith(async () => {
      throw new Error("The link is refused");
    });
    await renderApp();
    press("j");
    type("gx");
    expect(await screen.findByText("The link is refused")).toBeInTheDocument();
  });
});

describe("search prefixes", () => {
  it("focuses the search with /", async () => {
    await renderApp();
    expect(press("/")).toBe(false);
    expect(document.activeElement).toBe(search());
  });

  it.each([
    ["@", "assignee"],
    ["~", "label"],
    ["%", "milestone"],
  ])("pre-fills %s and opens the %s suggestions", async (prefix) => {
    await renderApp();
    press(prefix);
    expect(search()).toHaveFocus();
    await waitFor(() => expect(search()).toHaveValue(prefix));
    expect(search()).toHaveAttribute("aria-expanded", "true");
  });

  it("appends the prefix to the text with a space", async () => {
    await renderApp();
    act(() => search().focus());
    fireEvent.change(search(), { target: { value: "login" } });
    act(() => search().blur());
    press("@");
    await waitFor(() => expect(search()).toHaveValue("login @"));
    act(() => search().blur());
    press("%");
    await waitFor(() => expect(search()).toHaveValue("login @ %"));
  });

  it("types keys into the search instead of running them", async () => {
    await renderApp();
    press("/");
    press("j", {}, search());
    press("G", {}, search());
    expect(cursor()).toBeNull();
  });
});

describe("filters", () => {
  it("removes the last facet chip with x and clears the facets with X", async () => {
    await renderApp("/?f_priority=High&f_issue_type=Bug");
    expect(screen.getByRole("button", { name: /Priority: High/ })).toBeInTheDocument();
    press("x");
    await waitFor(() => expect(window.location.search).not.toContain("f_issue_type"));
    expect(window.location.search).toContain("f_priority");

    press("X", { shiftKey: true });
    await waitFor(() => expect(window.location.search).not.toContain("f_priority"));
  });

  it("leaves the scope chips alone: x skips them and X keeps them", async () => {
    await renderApp("/?f_priority=High&f_issue_type=Bug&g_team=Core&g_milestone=M1");
    await screen.findByRole("button", { name: /Domain \/ Team: Core/ });
    press("x");
    await waitFor(() => expect(window.location.search).not.toContain("f_issue_type"));
    expect(window.location.search).toContain("g_team=Core");
    expect(window.location.search).toContain("g_milestone=M1");

    press("X", { shiftKey: true });
    await waitFor(() => expect(window.location.search).not.toContain("f_priority"));
    expect(window.location.search).toContain("g_team=Core");
    expect(window.location.search).toContain("g_milestone=M1");
    expect(screen.getByRole("button", { name: /Milestone: M1/ })).toBeInTheDocument();
  });

  it("does nothing but say so when only scope chips are left", async () => {
    await renderApp("/?g_team=Core&g_milestone=M1");
    await screen.findByRole("button", { name: /Domain \/ Team: Core/ });
    press("x");
    expect(await screen.findByText("No filter to remove")).toBeInTheDocument();
    press("X", { shiftKey: true });
    expect(window.location.search).toContain("g_team=Core");
    expect(window.location.search).toContain("g_milestone=M1");
    expect(screen.getByRole("button", { name: /Milestone: M1/ })).toBeInTheDocument();
  });

  it("says so without any filter", async () => {
    await renderApp();
    press("x");
    expect(await screen.findByText("No filter to remove")).toBeInTheDocument();
    press("X", { shiftKey: true });
  });

  it("keeps the Clear all button clearing the scope too", async () => {
    await renderApp("/?f_priority=High&g_team=Core");
    fireEvent.click(await screen.findByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(window.location.search).not.toContain("g_team"));
    expect(window.location.search).not.toContain("f_priority");
  });
});

describe("new issue", () => {
  it("opens the dialog with c", async () => {
    await renderApp();
    press("c");
    expect(screen.getByRole("dialog", { name: "New issue" })).toBeInTheDocument();
  });
});

describe("copy", () => {
  const clipboard = (impl: () => Promise<void>) => {
    const writeText = vi.fn(impl);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
  };

  it("copies the reference with yy and the link with yu, and says so", async () => {
    const writeText = clipboard(() => Promise.resolve());
    await renderApp();
    type("yy");
    expect(writeText).not.toHaveBeenCalled();

    press("j");
    const n = (cursor() ?? 0) - 100;
    type("yy");
    expect(writeText).toHaveBeenLastCalledWith(`g/p#${n}`);
    expect(await screen.findByText(`Copied g/p#${n}`)).toBeInTheDocument();
    type("yu");
    expect(writeText).toHaveBeenLastCalledWith(`https://gitlab.example.com/g/p/-/issues/${n}`);
    expect(await screen.findByText(/^Copied https:/)).toBeInTheDocument();
  });

  it("copies the issue of the drawer", async () => {
    const writeText = clipboard(() => Promise.resolve());
    await renderApp("/?issue=105");
    await screen.findByLabelText("drawer");
    await act(async () => type("yy"));
    expect(writeText).toHaveBeenCalledWith("g/p#5");
  });

  it("uses #iid when the link does not tell the project", async () => {
    fetchDashboard.mockResolvedValue({
      ...payload,
      issues: payload.issues.map((i) => ({ ...i, web_url: "https://example.com/x" })),
    });
    const writeText = clipboard(() => Promise.resolve());
    await renderApp();
    press("j");
    await act(async () => type("yy"));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^#\d+$/));
  });

  it("shows the error when there is no clipboard at all, as outside a secure context", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await renderApp();
    press("j");
    expect(() => type("yy")).not.toThrow();
    expect(await screen.findByText(/Could not copy/)).toBeInTheDocument();
  });

  it("shows a short error when the clipboard fails", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    await renderApp();
    press("j");
    type("yy");
    expect(await screen.findByText(/Could not copy/)).toBeInTheDocument();
  });
});

describe("cheat sheet and preference", () => {
  const sheet = () => screen.queryByRole("dialog", { name: "Keyboard shortcuts" });

  it("opens with ? as a modal dialog listing the bindings by group", async () => {
    await renderApp();
    const opener = document.body;
    press("?", { shiftKey: true }, opener);
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    for (const group of ["Move", "Search & filters", "Issue", "Views"]) {
      expect(within(dialog).getByRole("heading", { name: group })).toBeInTheDocument();
    }
    expect(within(dialog).getByText("Next issue")).toBeInTheDocument();
    expect(within(dialog).getByText("Copy the issue link")).toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox", { name: "Keyboard shortcuts (vim-style)" })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("traps Tab, closes with Escape and with ?, and gives the focus back", async () => {
    await renderApp();
    const trigger = screen.getByRole("button", { name: "Charts" });
    trigger.focus();
    press("?", { shiftKey: true }, trigger);
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    const close = within(dialog).getByRole("button", { name: "Close" });
    const checkbox = within(dialog).getByRole("checkbox");

    press("Tab", { shiftKey: true }, close);
    expect(document.activeElement).toBe(checkbox);
    checkbox.focus();
    press("Tab", {}, checkbox);
    expect(document.activeElement).toBe(close);

    press("Escape", {}, close);
    expect(sheet()).toBeNull();
    expect(trigger).toHaveFocus();

    press("?", { shiftKey: true }, trigger);
    expect(sheet()).not.toBeNull();
    press("?", { shiftKey: true }, screen.getByRole("button", { name: "Close" }));
    expect(sheet()).toBeNull();
  });

  it("turns every single-key binding off, keeps Ctrl/Cmd+K, and remembers the choice", async () => {
    await renderApp();
    press("?", { shiftKey: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Keyboard shortcuts (vim-style)" }));
    expect(localStorage.getItem("insights_keyboard_shortcuts")).toBe("off");
    press("Escape", {}, screen.getByRole("button", { name: "Close" }));

    for (const key of ["j", "/", "?", "c", "g", "x"]) press(key);
    press("d", { ctrlKey: true });
    expect(cursor()).toBeNull();
    expect(sheet()).toBeNull();
    expect(screen.queryByRole("dialog", { name: "New issue" })).toBeNull();
    expect(search()).not.toHaveFocus();

    press("k", { ctrlKey: true });
    expect(search()).toHaveFocus();

    cleanup();
    await renderApp();
    press("j");
    expect(cursor()).toBeNull();
  });

  it("hides the cursor when the preference is turned off", async () => {
    await renderApp();
    press("j");
    expect(cursor()).not.toBeNull();
    press("?", { shiftKey: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Keyboard shortcuts (vim-style)" }));
    expect(cursor()).toBeNull();
  });

  it("has the toggle in the appearance menu too, and a way to open the cheat sheet", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /^Appearance/ }));
    const menu = screen.getByRole("dialog", { name: "Appearance and color themes" });
    const toggle = within(menu).getByRole("checkbox", { name: "Keyboard shortcuts (vim-style)" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(localStorage.getItem("insights_keyboard_shortcuts")).toBe("off");
    fireEvent.click(within(menu).getByRole("button", { name: "Show shortcuts" }));
    expect(sheet()).not.toBeNull();
    expect(screen.queryByRole("dialog", { name: "Appearance and color themes" })).toBeNull();
  });

  it("is quiet while a dialog is open", async () => {
    await renderApp();
    press("c");
    expect(screen.getByRole("dialog", { name: "New issue" })).toBeInTheDocument();
    press("j");
    expect(cursor()).toBeNull();
  });

  it("keeps the cursor when Escape closes the column picker", async () => {
    await renderApp();
    press("j");
    const marked = cursor();
    expect(marked).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    expect(press("Escape")).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Table columns" })).toBeNull();
    expect(cursor()).toBe(marked);
  });

  it("still focuses the search with Ctrl+K", async () => {
    await renderApp();
    press("k", { ctrlKey: true });
    expect(search()).toHaveFocus();
  });
});
