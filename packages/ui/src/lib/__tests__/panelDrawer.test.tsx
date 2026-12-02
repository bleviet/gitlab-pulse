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
const items = (id: string) => [...(panel(id)?.querySelectorAll<HTMLElement>("[data-panel-item]") ?? [])];
const itemCursor = () => document.querySelector<HTMLElement>("[data-panel-cursor]");
const focusedPanel = () => (document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.panel ?? null) : null);
const pressedIn = (id: string) => items(id).filter((el) => el.getAttribute("aria-pressed") === "true");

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

describe("panels and the drawer", () => {
  it("does not enter panel mode by a mouse click on a panel: Enter still opens the list issue, no filter is applied", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    fireEvent.click(document.querySelector('[data-panel="workflow"] .pulse-panel-title') as Element);
    (panel("workflow") as HTMLElement).focus();
    await act(async () => {});
    press("Enter");
    expect(window.location.search).not.toContain("f_");
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
  });

  it("keeps j and k on the list after a click on a panel", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    (panel("workflow") as HTMLElement).focus();
    await act(async () => {});
    press("j");
    expect(cursor()).toBe(ids[1]);
    expect(document.querySelector("[data-panel-cursor]")).toBeNull();
  });

  it("leaves the panel with Escape while a preview is open, and the second Escape closes the preview", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press(" ");
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("2");
    expect(focusedPanel()).toBe("mix");
    press("Escape", {}, document.activeElement as Element);
    expect(focusedPanel()).toBeNull();
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("Escape");
    expect(drawerTitle()).toBeNull();
    expect(cursor()).toBe(ids[0]);
  });

  it.each([
    ["j Space Enter Escape Space", ["j", " ", "Enter", "Escape", " "]],
    ["j Enter Escape Space", ["j", "Enter", "Escape", " "]],
    ["j Space Space Space", ["j", " ", " ", " "]],
  ])("previews again after the drawer closed: %s", async (_name, keys) => {
    await renderApp();
    const ids = rowIds();
    for (const key of keys) {
      press(key);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    }
    const open = keys.filter((k) => k === " ").length % 2 === 1 && !keys.includes("Escape");
    const expectOpen = keys.includes("Escape") ? keys[keys.length - 1] === " " : open;
    expect(drawerTitle()).toBe(expectOpen ? `Issue ${ids[0]}` : null);
    expect(cursor()).toBe(ids[0]);
  });

  it("closes the drawer with Escape while focus sits in a panel but panel mode is off", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    (document.querySelector(".release-timeline-svg") as SVGSVGElement).focus();
    expect(document.activeElement?.closest("[data-panel]")).not.toBeNull();
    const target = () => document.activeElement as Element;
    press(" ", {}, target());
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
    press("Enter", {}, target());
    press("Escape", {}, target());
    expect(drawerTitle()).toBeNull();
    press(" ", {}, target());
    expect(drawerTitle()).toBe(`Issue ${ids[0]}`);
  });

  it("closes a preview with Escape from the list and keeps the cursor", async () => {
    await renderApp();
    const ids = rowIds();
    type("jj");
    press(" ");
    expect(drawerTitle()).toBe(`Issue ${ids[1]}`);
    press("Escape");
    expect(drawerTitle()).toBeNull();
    expect(cursor()).toBe(ids[1]);
  });

  it("ends the panel mode when its panel goes away (6, then the board view)", async () => {
    await renderApp();
    const ids = rowIds();
    press("j");
    press("6");
    expect(focusedPanel()).toBe("unscheduled");
    press("g");
    press("b");
    await waitFor(() => expect(panel("unscheduled")).toBeNull());
    press("j");
    await waitFor(() => expect(document.querySelector("[data-issue-id]")).not.toBeNull());
    expect(itemCursor()).toBeNull();
    expect(cursor()).not.toBe(ids[0]);
  });

  it("makes the unscheduled tray of the releases panel an item", async () => {
    await renderApp();
    const last = items("releases").at(-1);
    expect(last?.getAttribute("aria-label")).toMatch(/unscheduled milestones/);
  });

  it("toggles a milestone with Space after the timeline was dragged", async () => {
    await renderApp();
    const svg = document.querySelector<SVGSVGElement>(".release-timeline-svg") as SVGSVGElement;
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 500 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 510, buttons: 1 });
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 510 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    press("1");
    expect(focusedPanel()).toBe("releases");
    expect(items("releases")[0]?.getAttribute("aria-label")).toMatch(/^Milestone/);
    press(" ");
    expect(pressedIn("releases")).toHaveLength(1);
  });
});
