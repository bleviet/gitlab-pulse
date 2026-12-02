import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { SetupBanner } from "../../components/SetupBanner";
import { setupDismissKey } from "../setupNudge";
import type { DashboardPayload, RuleSetsResponse } from "../types";

const fetchDashboard = vi.fn();
const fetchAdminStatus = vi.fn();
const fetchRules = vi.fn();
const adminLogin = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: () => fetchAdminStatus(),
  fetchRules: () => fetchRules(),
  adminLogin: (password: string) => adminLogin(password),
  previewRuleSet: () => new Promise(() => undefined),
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
}));

vi.mock("../../components/IssueDrawer", () => ({ IssueDrawer: () => null }));
vi.mock("../../components/OverviewWorkspace", () => ({ OverviewWorkspace: () => null }));

function issue(id: number, labels: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    iid: id,
    project_id: 3,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    closed_at: null,
    labels,
    contexts: [],
    assignee: null,
    milestone: null,
    team: "Core",
    issue_type: null,
    priority: "Unset",
    stage: "Backlog",
    quality_signals: [],
    quality_hints: [],
    child_ids: [],
    parent_id: null,
    ...extra,
  };
}

function payloadOf(issues: unknown[]): DashboardPayload {
  return {
    issues,
    filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: null, max_date: null },
    label_styles: {},
    stages: [],
    palettes: { light: {}, dark: {}, priority_order: [] },
    sync_status: { status: "ok", last_sync: "now", projects: [] },
    version: "1",
    generated_at: "2026-01-02T00:00:00Z",
  } as unknown as DashboardPayload;
}

function rulesOf(revision: string): RuleSetsResponse {
  return {
    rule_sets: [
      {
        name: "default",
        revision,
        rule: {
          project_ids: [],
          team: "Core",
          classification: [],
          contexts: { rules: [], require_assignment: false },
          workflow: { stages: [] },
          validation: {
            required_labels: {},
            required_fields: {},
            stale_threshold_days: 14,
            max_cycle_time_days: 30,
          },
          colors: {},
        },
      },
    ],
    load_errors: {},
    source: "user",
    default_name: "default",
    palette_defaults: { light: {}, dark: {} },
  } as unknown as RuleSetsResponse;
}

const foreign = payloadOf([
  issue(1, ["bug", "In Progress"]),
  issue(2, ["bug", "P1"]),
]);
const scoped = payloadOf([
  issue(1, ["type::bug", "type::feature"]),
  issue(2, ["type::bug"]),
]);

const BANNER = /aren't used by any rule yet/;

describe("SetupBanner", () => {
  it("states the count and offers setup and dismissal", () => {
    const onSetup = vi.fn();
    const onDismiss = vi.fn();
    render(<SetupBanner count={3} onSetup={onSetup} onDismiss={onDismiss} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "3 of your labels aren't used by any rule yet.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up your view" }));
    expect(onSetup).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("uses the singular for one label", () => {
    render(<SetupBanner count={1} onSetup={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("1 of your labels isn't used by any rule yet.");
  });
});

describe("setup banner in the app", () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    fetchDashboard.mockReset().mockResolvedValue(foreign);
    fetchAdminStatus.mockReset().mockResolvedValue({ authenticated: true });
    fetchRules.mockReset().mockResolvedValue(rulesOf("r1"));
    adminLogin.mockReset().mockResolvedValue({ authenticated: true });
  });
  afterEach(() => localStorage.clear());

  it("shows the number of unused labels", async () => {
    render(<App />);
    expect(await screen.findByText("3 of your labels aren't used by any rule yet.")).toBeInTheDocument();
  });

  it("stays hidden when the data has no issues", async () => {
    fetchDashboard.mockResolvedValue(payloadOf([]));
    render(<App />);
    await screen.findByText(/No analytics data available yet/);
    await waitFor(() => expect(fetchRules).toHaveBeenCalled());
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("stays hidden when every label is used", async () => {
    fetchDashboard.mockResolvedValue(
      payloadOf([issue(1, ["type::bug"], { issue_type: "Bug", priority: "P1", stage: "Review" })]),
    );
    fetchRules.mockResolvedValue({
      ...rulesOf("r1"),
      rule_sets: [
        {
          ...rulesOf("r1").rule_sets[0],
          rule: {
            ...rulesOf("r1").rule_sets[0].rule,
            classification: [
              { name: "type", values: [{ name: "Bug", labels: ["type::bug"], title: [] }] },
            ],
          },
        },
      ],
    });
    render(<App />);
    await waitFor(() => expect(fetchRules).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Unlock rules to edit" });
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("remembers a dismissal and shows the banner again when the rules change", async () => {
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(BANNER)).toBeNull();
    const key = setupDismissKey(rulesOf("r1").rule_sets);
    expect(localStorage.getItem(`insights_setup_banner_dismissed:${key}`)).toBe("1");
    unmount();

    render(<App />);
    await waitFor(() => expect(fetchRules).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "Unlock rules to edit" });
    expect(screen.queryByText(BANNER)).toBeNull();
    unmount();

    fetchRules.mockResolvedValue(rulesOf("r2"));
    render(<App />);
    expect(await screen.findByText(BANNER)).toBeInTheDocument();
  });

  it("unlocks edit mode and opens the suggestions of the most relevant section", async () => {
    fetchDashboard.mockResolvedValue(scoped);
    render(<App />);
    await waitFor(() => expect(screen.getByText("Admin")).toBeInTheDocument());
    fireEvent.click(await screen.findByRole("button", { name: "Set up your view" }));

    expect(await screen.findByRole("region", { name: "Rule edit mode" })).toBeInTheDocument();
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Open Mix Rules" })).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Suggestions from your labels" });
    expect(group).toHaveTextContent("type::feature");
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.length).toBeGreaterThan(0);
    boxes.forEach((box) => expect(box).toBeChecked());
  });

  it("asks for the admin password first when locked, then continues into the editor", async () => {
    fetchDashboard.mockResolvedValue(scoped);
    fetchAdminStatus.mockResolvedValue({ authenticated: false });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Set up your view" }));

    expect(await screen.findByRole("dialog", { name: "Unlock rule editing" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Rule edit mode" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Admin Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Authenticate" }));

    expect(await screen.findByRole("region", { name: "Rule edit mode" })).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "Open Mix Rules" })).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Suggestions from your labels" })).toBeInTheDocument();
  });
});
