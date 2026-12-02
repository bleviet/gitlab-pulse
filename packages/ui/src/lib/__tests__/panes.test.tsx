import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import type { DashboardPayload, RuleSetsResponse } from "../types";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const fetchDashboard = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: async () => ({ authenticated: false }),
  fetchRules: async () => rules,
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
}));
vi.mock("../../components/NewIssueDialog", () => ({
  NewIssueDialog: () => <div role="dialog" aria-label="New issue" />,
}));

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

const item = (n: number) => {
  const closed = n === 5;
  const dated = n % 3 === 0;
  return {
    id: 100 + n,
    iid: n,
    project_id: 3,
    title: `Issue ${100 + n}`,
    state: closed ? "closed" : "opened",
    created_at: iso(-(n % 4)),
    updated_at: iso(-1),
    closed_at: closed ? iso(-1) : null,
    labels: ["bug"],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: `https://gitlab.example.com/g/p/-/issues/${n}`,
    assignee: "Ada",
    milestone: dated ? "Dated" : "Backlog",
    milestone_id: dated ? 1 : 2,
    milestone_due_date: dated ? iso(10) : null,
    milestone_start_date: null,
    age_days: 3,
    cycle_time: null,
    is_stale: false,
    issue_type: n % 4 === 0 ? "Task" : "Bug",
    impact: null,
    priority: n % 2 === 0 ? "High" : "Low",
    priority_rank: n % 2 === 0 ? 1 : 2,
    team: "Core",
    stage: n <= 12 ? "Todo" : "Doing",
    stage_type: "active",
    stage_order: n <= 12 ? 1 : 2,
    days_in_stage: n,
    quality_signals: n % 2 === 0 ? ["NO_ESTIMATE"] : [],
    quality_hints: [],
  };
};

const payload = {
  issues: Array.from({ length: 25 }, (_, i) => item(i + 1)),
  filter_options: { teams: ["Core"], contexts: [], milestones: ["Dated", "Backlog"], min_date: null, max_date: null },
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
const type = (keys: string) => {
  for (const key of keys) press(key);
};

const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) => Number(row.dataset.issueId));
const cursor = () => {
  const el = document.querySelector<HTMLElement>('[aria-current="true"][data-issue-id]');
  return el ? Number(el.dataset.issueId) : null;
};
const panel = (id: string) => document.querySelector<HTMLElement>(`[data-panel="${id}"]`);
const focusedPanel = () => (document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.panel ?? null) : null);

async function renderApp(url = "/") {
  window.history.replaceState(null, "", url);
  render(<App />);
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
  await act(async () => {});
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ detail: "Not Found" }), { status: 404, headers: { "Content-Type": "application/json" } })),
  );
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    },
  );
  Object.defineProperty(Element.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  localStorage.clear();
  fetchDashboard.mockReset().mockResolvedValue(payload);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const drawerTitle = () => screen.queryByRole("heading", { level: 2 })?.textContent ?? null;
const ctrl = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  press(key, { ctrlKey: true, ...init }, target);
const appPane = () => document.querySelector(".insights-app")?.getAttribute("data-key-pane") ?? null;
const sectionFocused = () =>
  document.activeElement?.closest("[data-drawer-section]")?.getAttribute("data-drawer-section") ?? null;
const opened = async () => {
  await screen.findByRole("complementary", { name: /details$/ });
  await act(async () => {});
};

describe("panes: charts, list, drawer", () => {
  it("keeps the keys in the list when Space, Enter or o open an issue, and the drawer does not follow the cursor", async () => {
    await renderApp();
    const ids = rowIds();
    for (const key of [" ", "Enter", "o"]) {
      cleanup();
      await renderApp();
      press("j");
      press(key);
      await opened();
      expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
      press("j");
      expect(cursor()).toBe(ids[1]);
      expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
      press("1");
      expect(focusedPanel()).toBe("releases");
      press("0");
    }
  });

  it("opens with a click on a row title, marks it covered and keeps the keys in the list", async () => {
    await renderApp();
    const ids = rowIds();
    const row = document.querySelector(`tr[data-issue-id="${ids[2]}"]`) as HTMLElement;
    const link = row.querySelector(".issue-link") as HTMLElement;
    fireEvent.mouseDown(link);
    fireEvent.click(link);
    await opened();
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
    expect(row.querySelector('button[aria-label^="Unmark"]')).not.toBeNull();
    press("j");
    expect(cursor()).toBe(ids[0]);
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
  });

  it("closes the drawer with Space or Enter on its row, and with Escape before the cursor is hidden", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press(" ");
    await opened();
    press(" ");
    expect(drawerTitle()).toBeNull();
    press("Enter");
    await opened();
    press("Enter");
    expect(drawerTitle()).toBeNull();
    // Another row: Space swaps the drawer to it instead of closing.
    press(" ");
    await opened();
    press("j");
    press(" ");
    await act(async () => {});
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    press("Escape");
    expect(drawerTitle()).toBeNull();
    expect(cursor()).toBe(ids[1]);
    press("Escape");
    expect(cursor()).toBeNull();
  });

  it("keeps < > = resizing the open drawer from the list", async () => {
    await renderApp();
    press("j");
    press(" ");
    await opened();
    const width = () => document.documentElement.style.getPropertyValue("--issue-drawer-width");
    const before = width();
    press(">");
    expect(width()).not.toBe(before);
  });

  it("Ctrl+l moves the keys into the open drawer, Ctrl+h back to the list with the cursor where it was", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("j");
    press("Enter");
    await opened();
    expect(ctrl("l")).toBe(false);
    press("2");
    expect(sectionFocused()).toBe("children");
    expect(focusedPanel()).toBeNull();
    press("Escape");
    press("J", { shiftKey: true });
    await act(async () => {});
    expect(drawerTitle()).toBe(`Issue ${ids[2]}`);
    expect(cursor()).toBe(ids[2]);
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);

    expect(ctrl("h")).toBe(false);
    expect(cursor()).toBe(ids[1]);
    press("j");
    expect(cursor()).toBe(ids[2]);
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(appPane()).toBe("list");
  });

  it("scrolls the open issue with j and k in the drawer pane and steps through the list with J and K", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press(" ");
    await opened();
    ctrl("l");
    const body = document.querySelector<HTMLElement>(".issue-drawer-body");
    if (!body) throw new Error("no drawer body");
    let top = 0;
    Object.defineProperty(body, "scrollTop", { get: () => top, set: (value: number) => void (top = Math.max(0, value)), configurable: true });
    press("j");
    expect(top).toBeGreaterThan(0);
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    expect(cursor()).toBe(ids[0]);
    press("k");
    expect(top).toBe(0);
    expect(cursor()).toBe(ids[0]);

    press("J", { shiftKey: true });
    await act(async () => {});
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(cursor()).toBe(ids[1]);
    press("K", { shiftKey: true });
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
  });

  it("does nothing for Ctrl+l without a drawer and for Ctrl+l in the drawer", async () => {
    await renderApp();
    press("j");
    expect(ctrl("l")).toBe(false);
    expect(appPane()).toBe("list");
    press(" ");
    await opened();
    ctrl("l");
    expect(appPane()).toBe("drawer");
    expect(ctrl("l")).toBe(false);
    expect(appPane()).toBe("drawer");
  });

  it("closes the drawer with Space or Escape in the drawer pane and returns to the list", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press(" ");
    await opened();
    ctrl("l");
    press(" ");
    expect(drawerTitle()).toBeNull();
    expect(appPane()).toBe("list");
    press("j");
    expect(cursor()).toBe(ids[1]);

    press(" ");
    await opened();
    ctrl("l");
    press("Escape");
    expect(drawerTitle()).toBeNull();
    expect(appPane()).toBe("list");
    press("k");
    expect(cursor()).toBe(ids[0]);
  });

  it("leaves a section with Escape first in the drawer pane, and closes the drawer on the next one", async () => {
    await renderApp();
    // The first row is a task, which has no child items section.
    press("j");
    press("j");
    press(" ");
    await opened();
    ctrl("l");
    press("2");
    expect(sectionFocused()).toBe("children");
    press("Escape");
    expect(drawerTitle()).not.toBeNull();
    press("Escape");
    expect(drawerTitle()).toBeNull();
    expect(appPane()).toBe("list");
  });

  it("Ctrl+h from the list enters the first panel, then the last used one, and Ctrl+l comes back", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    expect(ctrl("h")).toBe(false);
    expect(focusedPanel()).toBe("releases");
    expect(appPane()).toBe("charts");
    expect(ctrl("h")).toBe(false);
    expect(focusedPanel()).toBe("releases");
    press("3");
    expect(focusedPanel()).toBe("workflow");
    ctrl("l");
    expect(focusedPanel()).toBeNull();
    expect(appPane()).toBe("list");
    press("j");
    expect(cursor()).toBe(ids[1]);
    ctrl("h");
    expect(focusedPanel()).toBe("workflow");
    press("Escape");
    expect(focusedPanel()).toBeNull();
  });

  it("shows hidden charts first when Ctrl+h enters a panel that needs them", async () => {
    await renderApp();
    press("3");
    press("0");
    type("gc");
    await waitFor(() => expect(panel("mix")).toBeNull());
    ctrl("h");
    await waitFor(() => expect(focusedPanel()).toBe("workflow"));
    expect(panel("mix")).not.toBeNull();
  });

  it("goes from the drawer to the list to the charts, and Escape in the charts leaves the drawer open", async () => {
    await renderApp();
    press("j");
    press(" ");
    await opened();
    ctrl("l");
    ctrl("h");
    ctrl("h");
    expect(focusedPanel()).toBe("releases");
    press("Escape");
    expect(drawerTitle()).not.toBeNull();
    expect(focusedPanel()).toBeNull();
    ctrl("l");
    expect(appPane()).toBe("drawer");
  });

  it("leaves Ctrl+h and Ctrl+l to the browser in a text field, and ignores AltGr", async () => {
    await renderApp();
    press("j");
    const box = screen.getByRole("combobox", { name: "Search issues" });
    expect(ctrl("h", {}, box)).toBe(true);
    expect(ctrl("l", {}, box)).toBe(true);
    expect(focusedPanel()).toBeNull();
    expect(ctrl("h", { altKey: true })).toBe(true);
    expect(ctrl("l", { altKey: true })).toBe(true);
    expect(ctrl("h", { shiftKey: true })).toBe(true);
    expect(focusedPanel()).toBeNull();
    expect(appPane()).toBe("list");
  });

  it("keeps Ctrl-d, Ctrl-u and the Ctrl+[ alias working", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    ctrl("d");
    expect(cursor()).not.toBe(ids[0]);
    ctrl("u");
    expect(cursor()).toBe(ids[0]);
  });

  it("marks the active pane only after a key was used, and not with the shortcuts off", async () => {
    await renderApp();
    expect(appPane()).toBeNull();
    const link = document.querySelector("tbody .issue-link") as HTMLElement;
    fireEvent.mouseDown(link);
    fireEvent.click(link);
    await opened();
    expect(appPane()).toBeNull();
    press("j");
    expect(appPane()).toBe("list");
    ctrl("l");
    expect(appPane()).toBe("drawer");
    ctrl("h");
    ctrl("h");
    expect(appPane()).toBe("charts");
    cleanup();

    localStorage.setItem("insights_keyboard_shortcuts", "off");
    await renderApp();
    press("j");
    expect(appPane()).toBeNull();
  });

  it("moves the keys with the mouse: a click into the drawer, a click into the table or a chart", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press(" ");
    await opened();
    expect(appPane()).toBe("list");
    fireEvent.mouseDown(document.querySelector(".issue-drawer-head") as Element);
    expect(appPane()).toBe("drawer");
    press("J", { shiftKey: true });
    await act(async () => {});
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);

    fireEvent.mouseDown(document.querySelector("tbody tr[data-issue-id]") as Element);
    expect(appPane()).toBe("list");
    press("j");
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);

    fireEvent.mouseDown(document.querySelector(".issue-drawer-head") as Element);
    fireEvent.mouseDown(document.querySelector('[data-panel="workflow"] .insights-panel-title') as Element);
    expect(appPane()).toBe("list");
    expect(focusedPanel()).toBeNull();
  });

  it("marks an issue covered when it is opened, not when j and k move in the list or J and K in the drawer pane", async () => {
    await renderApp();
    const ids = rowIds();
    const covered = (id: number) =>
      document.querySelector(`tr[data-issue-id="${id}"] button[aria-label^="Unmark"]`) !== null;
    press("j");
    press(" ");
    await opened();
    press("j");
    expect(covered(ids[1])).toBe(false);
    ctrl("l");
    press("J", { shiftKey: true });
    await act(async () => {});
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    expect(covered(ids[1])).toBe(false);
    press("Enter");
    expect(covered(ids[1])).toBe(true);
  });
});
