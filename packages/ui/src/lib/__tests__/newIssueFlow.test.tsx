import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import type { CreatedIssue, DashboardPayload } from "../types";

const fetchDashboard = vi.fn();
const syncProject = vi.fn();
const order: string[] = [];

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: async () => ({ authenticated: false }),
  fetchRules: async () => ({ rule_sets: [], load_errors: {}, source: "template", default_name: null, palette_defaults: { light: {}, dark: {} } }),
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
  syncProject: (projectId: number) => syncProject(projectId),
}));

const created: CreatedIssue = { id: 900, iid: 15, project_id: 3, web_url: "https://gitlab.example.com/g/p/-/issues/15" };

vi.mock("../../components/NewIssueDialog", () => ({
  NewIssueDialog: ({ onCreated, onClose }: { onCreated: (c: CreatedIssue) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="New issue">
      <button type="button" onClick={() => onCreated(created)}>
        Create (stub)
      </button>
      <button type="button" onClick={onClose}>
        Close (stub)
      </button>
    </div>
  ),
}));
vi.mock("../../components/IssueDrawer", () => ({
  IssueDrawer: ({ issue }: { issue: { id: number } }) => <div data-testid="issue-drawer">{issue.id}</div>,
}));
vi.mock("../../components/OverviewWorkspace", () => ({ OverviewWorkspace: () => null }));

const issue = (id: number) => ({
  id,
  iid: id,
  project_id: 3,
  title: `Issue ${id}`,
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
});

const payloadWith = (ids: number[]) =>
  ({
    issues: ids.map(issue),
    filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: null, max_date: null },
    label_styles: {},
    stages: [],
    palettes: { light: {}, dark: {}, priority_order: [] },
    sync_status: { status: "ok", last_sync: "now", projects: [] },
    version: "1",
    generated_at: "2026-01-02T00:00:00Z",
  }) as unknown as DashboardPayload;

describe("creating an issue from the top bar", () => {
  beforeEach(() => {
    order.length = 0;
    window.history.replaceState(null, "", "/");
    syncProject.mockReset().mockImplementation(async () => {
      order.push("sync");
      return { success: true };
    });
    fetchDashboard.mockReset().mockImplementation(async () => {
      order.push("load");
      return payloadWith([101]);
    });
  });
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  const openDialog = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "New issue" }));
    return screen.findByRole("dialog", { name: "New issue" });
  };

  it("opens the dialog from the New issue button and closes it again", async () => {
    render(<App />);
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Close (stub)" }));
    expect(screen.queryByRole("dialog", { name: "New issue" })).toBeNull();
  });

  it("closes the dialog, syncs the project, reloads the dashboard and opens the new issue in the drawer", async () => {
    render(<App />);
    await openDialog();
    await waitFor(() => expect(order).toEqual(["load"]));
    fetchDashboard.mockImplementation(async () => {
      order.push("load");
      return payloadWith([101, 900]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Create (stub)" }));

    expect(screen.queryByRole("dialog", { name: "New issue" })).toBeNull();
    expect(await screen.findByTestId("issue-drawer")).toHaveTextContent("900");
    expect(syncProject).toHaveBeenCalledWith(3);
    expect(order).toEqual(["load", "sync", "load"]);
    expect(screen.queryByText(/was created in GitLab/)).toBeNull();
  });

  it("links to the issue in GitLab when the reloaded dashboard leaves it out, and the notice can be dismissed", async () => {
    render(<App />);
    await openDialog();

    fireEvent.click(screen.getByRole("button", { name: "Create (stub)" }));

    // The app also keeps empty status regions for its keyboard messages.
    const notice = (await screen.findByText(/was created in GitLab/)).closest<HTMLElement>('[role="status"]');
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("Issue #15 was created in GitLab but is not shown here");
    expect(screen.getByRole("link", { name: "Open in GitLab" })).toHaveAttribute("href", created.web_url);
    expect(screen.queryByTestId("issue-drawer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/was created in GitLab/)).toBeNull();
  });

  it.each([
    ["rejects", () => syncProject.mockReset().mockRejectedValue(new Error("not tracked"))],
    ["reports success: false", () => syncProject.mockReset().mockResolvedValue({ success: false })],
  ])("blames the sync, not the rules, when the sync %s and the issue is absent", async (_name, failSync) => {
    failSync();
    render(<App />);
    await openDialog();

    fireEvent.click(screen.getByRole("button", { name: "Create (stub)" }));

    // The app also keeps empty status regions for its keyboard messages.
    const notice = (await screen.findByText(/was created in GitLab/)).closest<HTMLElement>('[role="status"]');
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent(
      "Issue #15 was created in GitLab but is not shown here yet: the dashboard could not sync the project. It appears after the next sync.",
    );
    expect(notice).not.toHaveTextContent("rules or scope");
    expect(screen.getByRole("link", { name: "Open in GitLab" })).toHaveAttribute("href", created.web_url);
  });

  it("still reloads and shows the issue when the sync fails", async () => {
    syncProject.mockReset().mockRejectedValue(new Error("not tracked"));
    render(<App />);
    await openDialog();
    fetchDashboard.mockResolvedValue(payloadWith([101, 900]));

    fireEvent.click(screen.getByRole("button", { name: "Create (stub)" }));

    expect(await screen.findByTestId("issue-drawer")).toHaveTextContent("900");
  });
});
