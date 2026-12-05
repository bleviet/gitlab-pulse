import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import type { DashboardPayload, IssueItem, RuleSetsResponse } from "../types";
import { setTableRows } from "./pageRows";

const fetchDashboard = vi.fn();
const tableColumns = vi.hoisted(() => ({ calls: 0, seen: new Set<unknown>() }));

vi.mock("@tanstack/react-table", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-table")>();
  return {
    ...actual,
    useReactTable: ((options: Parameters<typeof actual.useReactTable>[0]) => {
      tableColumns.calls += 1;
      tableColumns.seen.add(options.columns);
      return actual.useReactTable(options);
    }) as typeof actual.useReactTable,
  };
});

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
  issues: [
    ...Array.from({ length: COUNT }, (_, i) => item(i + 1)),
    { ...item(COUNT + 1), state: "closed", closed_at: "2026-01-03T00:00:00Z" },
  ],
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

const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) =>
    Number(row.dataset.issueId),
  );
const rowOf = (id: number) => document.querySelector<HTMLElement>(`tbody tr[data-issue-id="${id}"]`) as HTMLElement;
const search = () => screen.getByRole("combobox", { name: "Search issues" }) as HTMLInputElement;
const strip = () => screen.queryByRole("region", { name: "Reminders due" });
const stored = () => JSON.parse(localStorage.getItem("insights_reminders") ?? "null") as { items: Array<Record<string, unknown>> } | null;

function seed(items: Array<Record<string, unknown>>) {
  localStorage.setItem("insights_reminders", JSON.stringify({ v: 1, items }));
}

async function renderApp(url = "/") {
  window.history.replaceState(null, "", url);
  render(<App />);
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
  setTableRows(30);
  await act(async () => {});
}

// 2026-12-09 is a Wednesday. Only Date is faked, so waitFor and effects keep running.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0));
  localStorage.clear();
  fetchDashboard.mockReset().mockResolvedValue(payload);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("b opens the reminder dialog", () => {
  it("sets a reminder on the cursor row with one click on a quick date", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("b");
    const dialog = screen.getByRole("dialog", { name: "Remind me" });
    expect(dialog).toHaveTextContent(`#${ids[0] - 100}`);
    expect(dialog).toHaveTextContent(`Issue ${ids[0]}`);
    expect(within(dialog).getByRole("button", { name: /Tomorrow/ })).toHaveTextContent("Dec 10");
    expect(within(dialog).getByRole("button", { name: /Next Monday/ })).toHaveTextContent("Dec 14");
    expect(within(dialog).getByRole("button", { name: /In a week/ })).toHaveTextContent("Dec 16");
    expect(within(dialog).queryByRole("button", { name: "Remove" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: /Next Monday/ }));

    expect(screen.queryByRole("dialog", { name: "Remind me" })).toBeNull();
    expect(stored()?.items).toEqual([
      expect.objectContaining({ issueId: ids[0], date: "2026-12-14", title: `Issue ${ids[0]}` }),
    ]);
    expect(within(rowOf(ids[0])).getByRole("button", { name: "Reminder on December 14" })).toHaveTextContent("Dec 14");
  });

  it("does nothing without a cursor", async () => {
    await renderApp();
    press("b");
    expect(screen.queryByRole("dialog", { name: "Remind me" })).toBeNull();
  });

  it("closes on Escape and saves a typed date and note", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("b");
    press("Escape", {}, screen.getByRole("dialog", { name: "Remind me" }));
    expect(screen.queryByRole("dialog", { name: "Remind me" })).toBeNull();

    press("b");
    const dialog = screen.getByRole("dialog", { name: "Remind me" });
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const date = within(dialog).getByLabelText("Date");
    expect(date).toHaveAttribute("min", "2026-12-09");
    fireEvent.change(date, { target: { value: "2026-12-08" } });
    expect(save).toBeDisabled();
    fireEvent.change(date, { target: { value: "2026-12-20" } });
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "  ask Ada  " } });
    fireEvent.click(save);
    expect(stored()?.items).toEqual([expect.objectContaining({ issueId: ids[0], date: "2026-12-20", note: "ask Ada" })]);
    expect(within(rowOf(ids[0])).getByRole("button", { name: "Reminder on December 20: ask Ada" })).toBeInTheDocument();
  });

  it("replaces and removes a reminder from the chip", async () => {
    seed([{ issueId: 101, date: "2026-12-20", note: "old" }]);
    await renderApp();
    const chip = within(rowOf(101)).getByRole("button", { name: "Reminder on December 20: old" });
    fireEvent.click(chip);
    expect(screen.queryByLabelText("drawer")).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Remind me" });
    expect(within(dialog).getByLabelText("Date")).toHaveValue("2026-12-20");
    expect(within(dialog).getByLabelText("Note (optional)")).toHaveValue("old");
    fireEvent.click(within(dialog).getByRole("button", { name: /Tomorrow/ }));
    expect(stored()?.items).toEqual([expect.objectContaining({ issueId: 101, date: "2026-12-10", note: "old" })]);

    fireEvent.click(within(rowOf(101)).getByRole("button", { name: /Reminder on December 10/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Remind me" })).getByRole("button", { name: "Remove" }));
    expect(stored()?.items).toEqual([]);
    expect(within(rowOf(101)).queryByRole("button", { name: /Reminder on/ })).toBeNull();
  });
});

describe("chips", () => {
  it("shows a due reminder as Due and a future one with its date", async () => {
    seed([
      { issueId: 101, date: "2026-12-09", note: "now" },
      { issueId: 102, date: "2026-12-24" },
    ]);
    await renderApp();
    const due = within(rowOf(101)).getByRole("button", { name: "Due, reminder on December 9: now" });
    expect(due).toHaveTextContent("Due");
    expect(due).toHaveClass("is-due");
    expect(due).toHaveAttribute("title", "Due December 9 - now");
    const later = within(rowOf(102)).getByRole("button", { name: "Reminder on December 24" });
    expect(later).toHaveTextContent("Dec 24");
    expect(later).not.toHaveClass("is-due");
  });

  it("shows on a board card", async () => {
    seed(Array.from({ length: COUNT }, (_, i) => ({ issueId: 101 + i, date: "2026-12-24" })));
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    const card = document.querySelector<HTMLElement>(".board-card") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Reminder on December 24" }));
    expect(screen.getByRole("dialog", { name: "Remind me" })).toBeInTheDocument();
  });
});

describe("the reminders strip", () => {
  it("shows due reminders by date, even when a filter hides the issue", async () => {
    seed([
      { issueId: 105, date: "2026-12-09", note: "check logs" },
      { issueId: 104, date: "2026-12-01" },
      { issueId: 106, date: "2026-12-30" },
    ]);
    await renderApp();
    fireEvent.change(search(), { target: { value: "Issue 120" } });
    await waitFor(() => expect(rowIds()).toEqual([120]));
    const region = strip() as HTMLElement;
    expect(within(region).getByRole("heading", { name: "Reminders due (2)" })).toBeInTheDocument();
    const rows = within(region).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Issue 104");
    expect(rows[0]).toHaveTextContent("Dec 1");
    expect(rows[1]).toHaveTextContent("Issue 105");
    expect(rows[1]).toHaveTextContent("check logs");
    expect(rows[1]).toHaveTextContent("#5");
  });

  it("is not shown when nothing is due", async () => {
    seed([{ issueId: 105, date: "2026-12-10" }]);
    await renderApp();
    expect(strip()).toBeNull();
  });

  it("opens the issue from its title", async () => {
    seed([{ issueId: 105, date: "2026-12-09" }]);
    await renderApp();
    fireEvent.click(within(strip() as HTMLElement).getByRole("button", { name: "Issue 105" }));
    expect(screen.getByLabelText("drawer")).toHaveTextContent("Issue 105");
  });

  it("Done removes the reminder", async () => {
    seed([{ issueId: 105, date: "2026-12-09" }]);
    await renderApp();
    fireEvent.click(within(strip() as HTMLElement).getByRole("button", { name: "Done" }));
    expect(strip()).toBeNull();
    expect(stored()?.items).toEqual([]);
  });

  it("snoozes by one day and by one week from today", async () => {
    seed([
      { issueId: 105, date: "2026-12-01" },
      { issueId: 106, date: "2026-12-02" },
    ]);
    await renderApp();
    const region = strip() as HTMLElement;
    const [first, second] = within(region).getAllByRole("listitem");
    fireEvent.click(within(first as HTMLElement).getByRole("button", { name: "Snooze 1 day" }));
    expect(stored()?.items.find((r) => r.issueId === 105)?.date).toBe("2026-12-10");
    expect(strip()).toHaveTextContent("Reminders due (1)");
    fireEvent.click(within(second as HTMLElement).getByRole("button", { name: "Snooze 1 week" }));
    expect(stored()?.items.find((r) => r.issueId === 106)?.date).toBe("2026-12-16");
    expect(strip()).toBeNull();
  });

  it("labels a closed issue and one that is not in the synced data", async () => {
    seed([
      { issueId: 126, date: "2026-12-09" },
      { issueId: 999, date: "2026-12-09", ref: "g/gone#9", title: "Moved away" },
    ]);
    await renderApp();
    const rows = within(strip() as HTMLElement).getAllByRole("listitem");
    const closed = rows.find((row) => row.textContent?.includes("Issue 126")) as HTMLElement;
    expect(closed).toHaveTextContent("closed");
    expect(closed).not.toHaveTextContent("not in the synced data");
    const missing = rows.find((row) => row.textContent?.includes("Moved away")) as HTMLElement;
    expect(missing).toHaveTextContent("g/gone#9");
    expect(missing).toHaveTextContent("not in the synced data");
    expect(within(missing).queryByRole("button", { name: "Moved away" })).toBeNull();
  });
});

describe("the top bar bell and the Reminders filter", () => {
  it("is hidden without reminders", async () => {
    await renderApp();
    expect(screen.queryByRole("button", { name: /^Reminders/ })).toBeNull();
  });

  it("counts due reminders and filters to the issues that have one", async () => {
    seed([
      { issueId: 101, date: "2026-12-09" },
      { issueId: 102, date: "2026-12-01" },
      { issueId: 103, date: "2026-12-30" },
    ]);
    await renderApp();
    const bell = screen.getByRole("button", { name: "Reminders, 2 due" });
    expect(bell).toHaveTextContent("2");
    expect(bell.querySelector(".topbar-reminders-count")).toHaveClass("topbar-reminders-count-due");
    expect(bell).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(bell);
    await waitFor(() => expect(rowIds().sort()).toEqual([101, 102, 103]));
    expect(bell).toHaveAttribute("aria-pressed", "true");
    expect(window.location.search).not.toMatch(/remind/i);
    const chip = screen.getByRole("button", { name: "Reminders", description: "Remove filter" });
    fireEvent.click(chip);
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(3));
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();

    fireEvent.click(bell);
    await waitFor(() => expect(rowIds()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(3));
    expect(bell).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the number of reminders in a neutral badge when nothing is due, and drops the filter with the last reminder", async () => {
    seed([
      { issueId: 101, date: "2026-12-30" },
      { issueId: 102, date: "2026-12-31" },
    ]);
    await renderApp();
    const bell = screen.getByRole("button", { name: "Reminders, 2 set" });
    expect(bell).toHaveTextContent("2");
    expect(bell.querySelector(".topbar-reminders-count")).not.toHaveClass("topbar-reminders-count-due");
    fireEvent.click(within(rowOf(102)).getByRole("button", { name: /Reminder on/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Remind me" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reminders, 1 set" })).toHaveTextContent("1"));
    fireEvent.click(bell);
    await waitFor(() => expect(rowIds()).toEqual([101]));
    fireEvent.click(within(rowOf(101)).getByRole("button", { name: /Reminder on/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Remind me" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: /^Reminders/ })).toBeNull();
  });

  it("x removes the Reminders filter first", async () => {
    seed([{ issueId: 101, date: "2026-12-30" }]);
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Reminders, 1 set" }));
    await waitFor(() => expect(rowIds()).toEqual([101]));
    press("x");
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(1));
  });
});

describe("storage events", () => {
  it("shows a reminder written by another tab", async () => {
    await renderApp();
    expect(within(rowOf(101)).queryByRole("button", { name: /Reminder on/ })).toBeNull();
    seed([{ issueId: 101, date: "2026-12-24" }]);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "insights_reminders" }));
    });
    expect(within(rowOf(101)).getByRole("button", { name: "Reminder on December 24" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reminders, 1 set" })).toBeInTheDocument();

    localStorage.removeItem("insights_reminders");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "insights_reminders" }));
    });
    expect(screen.queryByRole("button", { name: /^Reminders/ })).toBeNull();
  });

  it("ignores other keys", async () => {
    await renderApp();
    seed([{ issueId: 101, date: "2026-12-24" }]);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
    });
    expect(within(rowOf(101)).queryByRole("button", { name: /Reminder on/ })).toBeNull();
  });
});

describe("more keyboard cases", () => {
  it("X clears the Reminders filter", async () => {
    seed([{ issueId: 101, date: "2026-12-30" }]);
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Reminders, 1 set" }));
    await waitFor(() => expect(rowIds()).toEqual([101]));
    press("X", { shiftKey: true });
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("b does nothing when the shortcuts are off", async () => {
    localStorage.setItem("insights_keyboard_shortcuts", "off");
    await renderApp();
    press("j");
    press("b");
    expect(screen.queryByRole("dialog", { name: "Remind me" })).toBeNull();
  });

  it("b in the drawer pane targets the open issue, not the cursor", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("Enter");
    press("l", { ctrlKey: true });
    press("J", { shiftKey: true });
    expect(screen.getByLabelText("drawer")).toHaveTextContent(`Issue ${ids[1]}`);
    press("b");
    const dialog = screen.getByRole("dialog", { name: "Remind me" });
    expect(dialog).toHaveTextContent(`Issue ${ids[1]}`);
    fireEvent.click(within(dialog).getByRole("button", { name: /Tomorrow/ }));
    expect(stored()?.items).toEqual([expect.objectContaining({ issueId: ids[1] })]);
  });

  it("keeps the table columns stable while the cursor moves", async () => {
    await renderApp();
    press("j");
    await act(async () => {});
    tableColumns.calls = 0;
    tableColumns.seen.clear();
    press("j");
    press("j");
    press("k");
    await act(async () => {});
    expect(tableColumns.calls).toBeGreaterThan(0);
    expect(tableColumns.seen.size).toBe(1);
  });

  it("takes the new day when the page becomes visible again", async () => {
    seed([{ issueId: 101, date: "2026-12-10" }]);
    await renderApp();
    expect(strip()).toBeNull();
    vi.setSystemTime(new Date(2026, 11, 10, 8, 0, 0));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(strip()).toHaveTextContent("Reminders due (1)");
  });

  it("moves focus to the next row after Done, and out of the strip after the last one", async () => {
    seed([
      { issueId: 101, date: "2026-12-01" },
      { issueId: 102, date: "2026-12-02" },
    ]);
    await renderApp();
    const [first] = within(strip() as HTMLElement).getAllByRole("listitem");
    fireEvent.click(within(first as HTMLElement).getByRole("button", { name: "Done" }));
    const [last] = within(strip() as HTMLElement).getAllByRole("listitem");
    expect(last).toContainElement(document.activeElement as HTMLElement);
    fireEvent.click(within(last as HTMLElement).getByRole("button", { name: "Done" }));
    expect(strip()).toBeNull();
    expect(document.activeElement).toHaveClass("issue-panel-body");
  });
});
