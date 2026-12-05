import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { installEscapeAlias } from "../escapeAlias";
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
const items = (id: string) => [...(panel(id)?.querySelectorAll<HTMLElement>("[data-panel-item]") ?? [])];
const itemCursor = () => document.querySelector<HTMLElement>("[data-panel-cursor]");
const focusedPanel = () => (document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.panel ?? null) : null);
const badges = () => [...document.querySelectorAll(".panel-badge")].map((el) => el.textContent);
const live = () => document.querySelector(".analytics-cockpit-inner > [aria-live='polite']")?.textContent ?? "";
const pressedIn = (id: string) => items(id).filter((el) => el.getAttribute("aria-pressed") === "true");

async function renderApp(url = "/") {
  window.history.replaceState(null, "", url);
  render(<App />);
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
  await act(async () => {});
}

beforeEach(() => {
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
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("panel numbers", () => {
  it("numbers the panels in screen order and shows the badges", async () => {
    await renderApp();
    expect(badges()).toEqual(["[1]", "[2]", "[3]", "[4]", "[5]", "[6]"]);
    const order = [...document.querySelectorAll(".panel-badge")].map((el) => el.closest<HTMLElement>("[data-panel]")?.dataset.panel);
    expect(order).toEqual(["releases", "mix", "workflow", "velocity", "quality", "unscheduled"]);
    for (const badge of document.querySelectorAll(".panel-badge")) expect(badge).toHaveAttribute("aria-hidden", "true");
  });

  it("has no sixth panel where the unscheduled milestones are a popover (board view)", async () => {
    await renderApp();
    type("gb");
    await waitFor(() => expect(panel("unscheduled")).toBeNull());
    expect(badges()).toEqual(["[1]", "[2]", "[3]", "[4]", "[5]"]);
    press("6");
    expect(focusedPanel()).toBeNull();
    press("5");
    expect(focusedPanel()).toBe("quality");
  });

  it("focuses the panel with its number, with a visible cursor on its first item and an announcement", async () => {
    await renderApp();
    press("2");
    expect(focusedPanel()).toBe("mix");
    expect(itemCursor()).toBe(items("mix")[0]);
    expect(live()).toBe(items("mix")[0]?.getAttribute("aria-label"));
    press("3");
    expect(focusedPanel()).toBe("workflow");
    expect(live()).toMatch(/^Stage: Todo, \d+ issues$/);
    expect(document.querySelectorAll("[data-panel-cursor]")).toHaveLength(1);
    // Only the new panel carries the keyboard outline.
    expect([...document.querySelectorAll("[data-panel-focus]")].map((el) => el.getAttribute("data-panel"))).toEqual(["workflow"]);
  });

  it("does nothing and shows no badges while the shortcuts are off", async () => {
    localStorage.setItem("insights_keyboard_shortcuts", "off");
    await renderApp();
    expect(badges()).toEqual([]);
    press("2");
    expect(focusedPanel()).toBeNull();
  });

  it("shows hidden charts first, then focuses the panel; the releases panel needs no charts", async () => {
    await renderApp();
    type("gc");
    await waitFor(() => expect(panel("mix")).toBeNull());
    expect(badges()).toEqual(["[1]"]);

    press("1");
    expect(focusedPanel()).toBe("releases");
    expect(panel("mix")).toBeNull();

    press("3");
    await waitFor(() => expect(focusedPanel()).toBe("workflow"));
    expect(panel("mix")).not.toBeNull();
    expect(itemCursor()).toBe(items("workflow")[0]);
  });
});

describe("charts collapse handle", () => {
  const hide = () => screen.queryByRole("button", { name: "Hide charts" });
  const show = () => screen.queryByRole("button", { name: "Show charts" });

  it("hides the charts with the handle, shows them with the tab, and gc still toggles", async () => {
    await renderApp();
    const handle = hide();
    expect(handle).toHaveAttribute("aria-expanded", "true");
    expect(handle).toHaveAttribute("title", "Hide charts (g c)");
    expect(handle?.getAttribute("aria-controls")).toBe(panel("mix")?.closest("aside")?.id);
    expect(show()).toBeNull();

    fireEvent.click(handle as HTMLElement);
    await waitFor(() => expect(panel("mix")).toBeNull());
    expect(hide()).toBeNull();
    expect(show()).toHaveAttribute("aria-expanded", "false");
    expect(show()).toHaveAttribute("title", "Show charts (g c)");

    fireEvent.click(show() as HTMLElement);
    await waitFor(() => expect(panel("mix")).not.toBeNull());
    expect(show()).toBeNull();
    expect(hide()).not.toBeNull();

    type("gc");
    await waitFor(() => expect(show()).not.toBeNull());
    expect(panel("mix")).toBeNull();
    type("gc");
    await waitFor(() => expect(hide()).not.toBeNull());
    expect(panel("mix")).not.toBeNull();
  });

  it("puts the handle below the chart strip in the board view", async () => {
    await renderApp();
    type("gb");
    await waitFor(() => expect(panel("unscheduled")).toBeNull());
    expect(hide()?.closest(".analytics-strip-wrap")).not.toBeNull();
    fireEvent.click(hide() as HTMLElement);
    await waitFor(() => expect(show()).not.toBeNull());
  });
});

describe("leaving a panel", () => {
  it("returns to the list with 0 and keeps the list cursor where it was", async () => {
    await renderApp();
    const ids = rowIds();
    type("jj");
    expect(cursor()).toBe(ids[1]);
    press("2");
    expect(focusedPanel()).toBe("mix");
    press("j");
    expect(cursor()).toBe(ids[1]);
    press("0");
    expect(focusedPanel()).toBeNull();
    expect(itemCursor()).toBeNull();
    expect(cursor()).toBe(ids[1]);
    press("j");
    expect(cursor()).toBe(ids[2]);
  });

  it("shows a hidden list cursor on the first row", async () => {
    await renderApp();
    type("j");
    press("Escape");
    expect(cursor()).toBeNull();
    press("4");
    expect(focusedPanel()).toBe("velocity");
    press("0");
    expect(cursor()).toBe(rowIds()[0]);
  });

  it("leaves with Escape and Ctrl+[ without changing the filters", async () => {
    await renderApp();
    press("2");
    press("Escape");
    expect(focusedPanel()).toBeNull();
    expect(window.location.search).toBe("");
    const uninstall = installEscapeAlias(window);
    press("2");
    fireEvent.keyDown(document.body, { key: "[", ctrlKey: true });
    uninstall();
    expect(focusedPanel()).toBeNull();
    expect(window.location.search).toBe("");
    expect(cursor()).toBe(rowIds()[0]);
  });
});

describe("items inside a panel", () => {
  it("moves with j, k, h, l and the arrows, without going past the ends, and announces the item", async () => {
    await renderApp();
    press("2");
    const list = items("mix");
    expect(list.length).toBeGreaterThan(3);
    press("j");
    expect(itemCursor()).toBe(list[1]);
    expect(live()).toBe(list[1]?.getAttribute("aria-label"));
    press("l");
    expect(itemCursor()).toBe(list[2]);
    press("ArrowDown");
    expect(itemCursor()).toBe(list[3]);
    press("ArrowLeft");
    press("h");
    press("k");
    expect(itemCursor()).toBe(list[0]);
    press("ArrowUp");
    expect(itemCursor()).toBe(list[0]);
    press("ArrowRight");
    expect(itemCursor()).toBe(list[1]);
    expect(cursor()).toBeNull();
  });

  it("starts on the item whose filter is on", async () => {
    await renderApp();
    type("2jj");
    press(" ");
    const chosen = itemCursor();
    expect(pressedIn("mix")).toEqual([chosen]);
    press("Escape");
    press("2");
    expect(itemCursor()).toBe(chosen);
  });

  it("starts the daily chart on the latest day with new or closed issues", async () => {
    await renderApp();
    press("4");
    const counted = items("velocity")
      .map((el) => el.getAttribute("aria-label") ?? "")
      .filter((label) => Number(/: (\d+) /.exec(label)?.[1]) > 0);
    expect(counted.length).toBeGreaterThan(0);
    expect(itemCursor()?.getAttribute("aria-label")).toBe(counted.at(-1));
  });

  it.each([
    ["releases", "1"],
    ["mix", "2"],
    ["workflow", "3"],
    ["velocity", "4"],
    ["quality", "5"],
    ["unscheduled", "6"],
  ])("%s: Space toggles the filter and stays, Enter applies and returns, Escape leaves", async (id, digit) => {
    await renderApp();
    press(digit);
    expect(focusedPanel()).toBe(id);
    expect(items(id).length).toBeGreaterThan(0);
    if (items(id).length > 1 && id !== "releases") press("j");
    const target = itemCursor();
    expect(target).not.toBeNull();

    press(" ");
    expect(pressedIn(id)).toEqual([target]);
    expect(focusedPanel()).toBe(id);
    expect(itemCursor()).toBe(target);

    press(" ");
    expect(pressedIn(id)).toEqual([]);
    expect(focusedPanel()).toBe(id);

    press("Escape");
    expect(focusedPanel()).toBeNull();
    expect(pressedIn(id)).toEqual([]);

    press(digit);
    if (items(id).length > 1 && id !== "releases") press("j");
    press("Enter");
    expect(pressedIn(id)).toEqual([target]);
    expect(focusedPanel()).toBeNull();
    if (rowIds().length > 0) expect(cursor()).not.toBeNull();

    // Enter on an item that is already on keeps it on.
    press(digit);
    expect(itemCursor()).toBe(target);
    press("Enter");
    expect(pressedIn(id)).toEqual([target]);
    expect(focusedPanel()).toBeNull();
  });

  it("leaves Space and Enter to a focused chart button", async () => {
    await renderApp();
    const button = items("quality")[0];
    if (!button) throw new Error("no quality item");
    expect(press(" ", {}, button)).toBe(true);
    expect(press("Enter", {}, button)).toBe(true);
  });
});
