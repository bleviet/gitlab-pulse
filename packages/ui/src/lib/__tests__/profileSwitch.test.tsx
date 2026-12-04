import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { fetchProjectLabels, getTransport, setTransport } from "../api";
import { HttpTransport, type InsightsHostEvent, type InsightsTransport } from "../transport";
import { setHost, type Profile, type InsightsHost } from "../host";
import type { DashboardPayload, MyWork, RuleSetsResponse } from "../types";

const fetchDashboard = vi.fn();
const fetchAdminStatus = vi.fn();
const fetchRules = vi.fn();
const fetchMyWork = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: () => fetchAdminStatus(),
  fetchRules: () => fetchRules(),
  fetchMyWork: () => fetchMyWork(),
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
}));

vi.mock("../../components/IssueDrawer", () => ({
  IssueDrawer: () => <div data-testid="issue-drawer" />,
}));
vi.mock("../../components/OverviewWorkspace", () => ({ OverviewWorkspace: () => null }));

const issue = {
  id: 101,
  iid: 7,
  project_id: 3,
  title: "Login fails",
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: [],
  contexts: [],
  assignee: null,
  milestone: null,
  team: "Core",
  quality_signals: [],
  quality_hints: [],
  child_ids: [],
  parent_id: null,
};

const payload = {
  issues: [issue],
  filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: null, max_date: null },
  label_styles: {},
  stages: [],
  palettes: { light: {}, dark: {}, priority_order: [] },
  sync_status: { status: "ok", last_sync: "now", projects: [] },
  version: "1",
  generated_at: "2026-01-02T00:00:00Z",
} as unknown as DashboardPayload;

const rules = {
  rule_sets: [
    {
      name: "default",
      revision: "r",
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

const work: Profile = { id: "w", name: "Work", kind: "local" };
const lab: Profile = { id: "r", name: "Lab", kind: "remote", serverUrl: "https://lab.example.com" };

function fakeHost(): InsightsHost {
  let active = "w";
  return {
    kind: "desktop",
    listProfiles: async () => [work, lab],
    saveProfile: async () => undefined,
    deleteProfile: async () => undefined,
    activeProfileId: async () => active,
    switchProfile: async (id) => {
      active = id;
    },
    validateGitLab: async () => ({ name: "", username: "", avatar_url: null, web_url: null, scopes: null }),
    discoverProjects: async () => [],
    capabilities: {},
  };
}

describe("switching profile resets instance state", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?issue=101");
    fetchDashboard.mockReset().mockResolvedValue(payload);
    fetchAdminStatus.mockReset().mockResolvedValue({ authenticated: true });
    fetchRules.mockReset().mockResolvedValue(rules);
    setHost(fakeHost());
  });
  afterEach(() => {
    setHost(null);
    window.history.replaceState(null, "", "/");
  });

  it("re-checks admin status, leaves edit mode, closes the drawer and reloads the dashboard", async () => {
    render(<App />);

    expect(await screen.findByTestId("issue-drawer")).toBeInTheDocument();
    await screen.findByRole("button", { name: "Instance: Local · Work" });
    await waitFor(() => expect(screen.getByText("Admin")).toBeInTheDocument());

    await waitFor(() => expect(fetchRules).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Unlock rules to edit" }));
    expect(await screen.findByRole("region", { name: "Rule edit mode" })).toBeInTheDocument();
    expect(fetchRules).toHaveBeenCalledTimes(2);

    const dashboardCalls = fetchDashboard.mock.calls.length;
    const adminCalls = fetchAdminStatus.mock.calls.length;
    fetchAdminStatus.mockResolvedValue({ authenticated: false });

    fireEvent.click(screen.getByRole("button", { name: "Instance: Local · Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Remote · lab.example.com" }));

    await waitFor(() => expect(fetchAdminStatus.mock.calls.length).toBe(adminCalls + 1));
    await waitFor(() => expect(fetchDashboard.mock.calls.length).toBe(dashboardCalls + 1));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Rule edit mode" })).toBeNull());
    expect(screen.queryByTestId("issue-drawer")).toBeNull();
    expect(window.location.search).not.toContain("issue=");
    expect(await screen.findByText("Ops")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unlock rules to edit" })).toBeInTheDocument();
  });

  it("forgets cached GitLab lists, so the pickers ask the new instance", async () => {
    const original = getTransport();
    const transport = new HttpTransport();
    const labels = vi.spyOn(transport, "fetchProjectLabels").mockResolvedValue([]);
    setTransport(transport);
    try {
      render(<App />);
      await screen.findByRole("button", { name: "Instance: Local · Work" });
      await fetchProjectLabels(3);
      await fetchProjectLabels(3);
      expect(labels).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "Instance: Local · Work" }));
      fireEvent.click(screen.getByRole("button", { name: "Remote · lab.example.com" }));
      await waitFor(() => expect(screen.queryByTestId("issue-drawer")).toBeNull());

      await fetchProjectLabels(3);
      expect(labels).toHaveBeenCalledTimes(2);
    } finally {
      setTransport(original);
    }
  });
});

describe("switching profile resets My work", () => {
  const mine = (title: string) =>
    ({
      user: { name: "Me", username: "me", avatar_url: null, web_url: null },
      work_items: { items: [], more: false },
      assigned_merge_requests: { items: [], more: false },
      review_requests: { items: [], more: false },
      todos: {
        items: [
          {
            id: 1,
            action_name: "assigned",
            target_type: "Issue",
            target_id: null,
            title,
            web_url: null,
            project_path: null,
            author_name: null,
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        more: false,
      },
    }) as MyWork;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    fetchDashboard.mockReset().mockResolvedValue(payload);
    fetchAdminStatus.mockReset().mockResolvedValue({ authenticated: true });
    fetchRules.mockReset().mockResolvedValue(rules);
    fetchMyWork.mockReset();
    setHost(fakeHost());
  });
  afterEach(() => {
    setHost(null);
  });

  async function openMyWorkOfWork() {
    fetchMyWork.mockResolvedValueOnce(mine("Work's private to-do"));
    render(<App />);
    await screen.findByRole("button", { name: "Instance: Local · Work" });
    fireEvent.click(screen.getByRole("button", { name: "My work" }));
    await screen.findByRole("tablist");
    fireEvent.click(screen.getByRole("tab", { name: /To-do list/ }));
    expect(screen.getByText("Work's private to-do")).toBeInTheDocument();
  }

  function expectNothingOfWorkLeft() {
    expect(screen.queryByRole("dialog", { name: "My work" })).toBeNull();
    fetchMyWork.mockReturnValueOnce(new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: "My work" }));
    expect(screen.getByText("Loading your work...")).toBeInTheDocument();
    expect(screen.queryByText("Work's private to-do")).toBeNull();
  }

  it("closes the panel and drops its lists when the profile is switched in the UI", async () => {
    await openMyWorkOfWork();

    fireEvent.click(screen.getByRole("button", { name: "Instance: Local · Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Remote · lab.example.com" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "My work" })).toBeNull());

    expectNothingOfWorkLeft();
  });

  it("does the same when the host reports a profile change, and ignores a read of the old profile", async () => {
    const handlers = new Set<(event: InsightsHostEvent) => void>();
    const emit = (event: InsightsHostEvent) => handlers.forEach((handler) => handler(event));
    const original = getTransport();
    setTransport({
      subscribeHostEvents: (handler: (event: InsightsHostEvent) => void) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    } as unknown as InsightsTransport);
    try {
      await openMyWorkOfWork();
      let finish: (work: MyWork) => void = () => undefined;
      fetchMyWork.mockReturnValueOnce(new Promise<MyWork>((resolve) => (finish = resolve)));
      fireEvent.click(screen.getByRole("button", { name: "Refresh my work" }));

      const dashboardCalls = fetchDashboard.mock.calls.length;
      act(() => emit({ type: "profile" }));
      expect(fetchDashboard.mock.calls.length).toBe(dashboardCalls + 1);
      await act(async () => finish(mine("Work's private to-do")));

      expectNothingOfWorkLeft();
    } finally {
      setTransport(original);
    }
  });
});
