import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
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


const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key, ...init });
/**
 * A browser runs the microtask checkpoint between the listeners of one key press, so React has
 * rendered the drawer's `onClose` before the next listener runs. The capture listener added here
 * after the drawer's own does the same flush.
 */
const pressRaw = (key: string) => {
  const flush = () => flushSync(() => undefined);
  window.addEventListener("keydown", flush, true);
  try {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  } finally {
    window.removeEventListener("keydown", flush, true);
  }
};
const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) =>
    Number(row.dataset.issueId),
  );
const cursor = () => {
  const el = document.querySelector<HTMLElement>('[aria-current="true"][data-issue-id]');
  return el ? Number(el.dataset.issueId) : null;
};

beforeEach(() => {
  localStorage.clear();
  fetchDashboard.mockReset().mockResolvedValue(payload);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("the cursor and the real drawer", () => {
  it("stays on the issue after Escape closes the drawer, also after j and k moved it", async () => {
    window.history.replaceState(null, "", "/");
    render(<App />);
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
    await act(async () => {});
    const ids = rowIds();

    await act(async () => press("j"));
    await act(async () => press("j"));
    await act(async () => press("Enter"));
    await screen.findByRole("complementary", { name: /details$/ });
    await act(async () => {});
    expect(cursor()).toBe(ids[1]);
    await act(async () => pressRaw("Escape"));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: /details$/ })).toBeNull());
    await act(async () => {});
    expect(cursor()).toBe(ids[1]);

    await act(async () => press("Enter"));
    await screen.findByRole("complementary", { name: /details$/ });
    await act(async () => {});
    await act(async () => press("j"));
    expect(cursor()).toBe(ids[2]);
    await act(async () => pressRaw("Escape"));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: /details$/ })).toBeNull());
    await act(async () => {});
    expect(cursor()).toBe(ids[2]);
  });
});
