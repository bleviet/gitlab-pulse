import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { App } from "../../App";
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

const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) =>
    Number(row.dataset.issueId),
  );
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

const rowOf = (id: number) => document.querySelector<HTMLElement>(`tbody tr[data-issue-id="${id}"]`) as HTMLElement;
const isCovered = (id: number) =>
  within(rowOf(id)).getByRole("button", { name: /as covered today/ }).getAttribute("aria-label")?.startsWith("Unmark") ?? false;
const isViewing = (id: number) => rowOf(id).textContent?.includes("Viewing") ?? false;
const toastText = () => document.querySelector(".insights-toast")?.textContent ?? "";
const undoButton = () => screen.queryByRole("button", { name: "Undo" });

async function coverThree() {
  fireEvent.click(screen.getByRole("button", { name: "30" }));
  const ids = rowIds();
  press("j");
  press("Enter");
  press("j");
  press("Enter");
  press("j");
  press("Enter");
  return ids;
}

describe("Enter in the drawer", () => {
  it("marks the issue shown after J as covered and viewing", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    press("j");
    press("Enter");
    press("l", { ctrlKey: true });
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(isCovered(ids[1])).toBe(false);
    press("Enter");
    expect(isCovered(ids[1])).toBe(true);
    expect(isViewing(ids[1])).toBe(true);
    expect(isViewing(ids[0])).toBe(false);
    press("J", { shiftKey: true });
    press("o");
    expect(isCovered(ids[2])).toBe(true);
  });

  it("leaves Enter to a focused button", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    press("j");
    press("Enter");
    press("j");
    press("Enter", {}, screen.getByRole("button", { name: "close" }));
    expect(isCovered(ids[1])).toBe(false);
  });
});

describe("v, V, R and u", () => {
  it("v toggles the cursor issue and the drawer issue, with a toast", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    press("v");
    expect(toastText()).toBe("Select an issue first (j/k)");
    press("j");
    press("v");
    expect(isCovered(ids[0])).toBe(true);
    expect(isViewing(ids[0])).toBe(false);
    expect(toastText()).toBe("Marked #" + (ids[0] - 100) + " as covered");
    press("v");
    expect(isCovered(ids[0])).toBe(false);
    expect(toastText()).toBe("Unmarked #" + (ids[0] - 100));
    press("Enter");
    // In the list the drawer stays on its issue and v marks the row under the cursor.
    press("j");
    press("v");
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    expect(isCovered(ids[1])).toBe(true);
    expect(isCovered(ids[0])).toBe(true);
    // In the drawer pane J steps on from the drawer's issue and v acts on the drawer's issue.
    press("l", { ctrlKey: true });
    press("J", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    press("v");
    expect(isCovered(ids[1])).toBe(false);
  });

  it("V cycles the covered filter only when something is covered", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    press("V", { shiftKey: true });
    expect(toastText()).toBe("Nothing covered today");
    press("j");
    press("v");
    press("V", { shiftKey: true });
    expect(toastText()).toBe("Showing remaining issues");
    expect(rowIds()).toHaveLength(COUNT - 1);
    press("V", { shiftKey: true });
    expect(toastText()).toBe("Showing issues covered today");
    expect(rowIds()).toHaveLength(1);
    press("V", { shiftKey: true });
    expect(rowIds()).toHaveLength(COUNT);
  });

  it("R resets with an undo toast and u restores the exact state", async () => {
    await renderApp();
    const ids = await coverThree();
    press("Escape");
    press("R", { shiftKey: true });
    expect(toastText()).toContain("Covered reset (3 issues) — press u to undo");
    expect(undoButton()).not.toBeNull();
    expect([isCovered(ids[0]), isCovered(ids[2]), isViewing(ids[2])]).toEqual([false, false, false]);
    press("u");
    expect(toastText()).toBe("Covered restored");
    expect([isCovered(ids[0]), isCovered(ids[1]), isCovered(ids[2])]).toEqual([true, true, true]);
    expect(isViewing(ids[2])).toBe(true);
    press("u");
    expect(toastText()).toBe("Covered restored");
  });

  it("R with nothing covered only says so", async () => {
    await renderApp();
    press("R", { shiftKey: true });
    expect(toastText()).toBe("Nothing covered today");
    expect(undoButton()).toBeNull();
    press("u");
    expect(toastText()).toBe("Nothing covered today");
  });

  it("the Undo button and the reset button restore the covered issues", async () => {
    await renderApp();
    const ids = await coverThree();
    fireEvent.click(screen.getByRole("button", { name: "Reset today's covered issues" }));
    expect(isCovered(ids[0])).toBe(false);
    expect(toastText()).toContain("Covered reset (3 issues)");
    const undo = undoButton() as HTMLElement;
    expect(document.activeElement).not.toBe(undo);
    fireEvent.click(undo);
    expect(isCovered(ids[0])).toBe(true);
    expect(undoButton()).toBeNull();
    expect(document.querySelector(".insights-toast-region")).toHaveAttribute("role", "status");
  });

  it("u works in the drawer and does not disturb yu or Ctrl-u", async () => {
    await renderApp();
    const ids = await coverThree();
    press("R", { shiftKey: true });
    press("u");
    expect(isCovered(ids[0])).toBe(true);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    press("y");
    press("u");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("/issues/")));
    press("u", { ctrlKey: true });
    expect(toastText()).not.toBe("Covered restored");
  });

  it("the undo ends after eight seconds", async () => {
    await renderApp();
    const ids = await coverThree();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    press("R", { shiftKey: true });
    act(() => {
      vi.advanceTimersByTime(8001);
    });
    expect(undoButton()).toBeNull();
    press("u");
    expect(isCovered(ids[0])).toBe(false);
  });

  it("a new change discards the pending undo", async () => {
    await renderApp();
    const ids = await coverThree();
    press("R", { shiftKey: true });
    press("j");
    press("v");
    expect(isCovered(ids[0])).toBe(false);
    press("u");
    expect(isCovered(ids[3])).toBe(true);
    expect(isCovered(ids[0])).toBe(false);
    expect(toastText()).not.toBe("Covered restored");
  });

  it("does nothing in a text field or with the shortcuts off", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "30" }));
    const ids = rowIds();
    press("j");
    press("v", {}, search());
    expect(isCovered(ids[0])).toBe(false);
    cleanup();
    localStorage.setItem("insights_keyboard_shortcuts", "off");
    await renderApp();
    press("v");
    press("R", { shiftKey: true });
    expect(toastText()).toBe("");
  });
});
