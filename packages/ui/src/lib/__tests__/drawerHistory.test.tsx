import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    previous,
    onBack,
    next,
    onForward,
    onClose,
    onShowIssue,
  }: {
    issue: IssueItem;
    previous?: IssueItem | null;
    onBack?: () => void;
    next?: IssueItem | null;
    onForward?: () => void;
    onClose: () => void;
    onShowIssue: (id: number) => void;
  }) => (
    <aside aria-label="drawer">
      <h2>{issue.title}</h2>
      {[101, 102, 103].map((id) => (
        <button key={id} type="button" onClick={() => onShowIssue(id)}>
          {`show ${id}`}
        </button>
      ))}
      {previous && (
        <button type="button" onClick={onBack} title={previous.title}>
          {`Back to #${previous.iid}`}
        </button>
      )}
      {next && (
        <button type="button" onClick={onForward} title={next.title}>
          {`Forward to #${next.iid}`}
        </button>
      )}
      <button type="button" onClick={onClose}>
        close
      </button>
    </aside>
  ),
}));
vi.mock("../../components/OverviewWorkspace", () => ({ OverviewWorkspace: () => null }));

const item = (id: number) => ({
  id,
  iid: id - 100,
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

const payload = {
  issues: [item(101), item(102), item(103)],
  filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: null, max_date: null },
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

const title = () => screen.getByRole("heading", { level: 2 });

describe("Back in the issue drawer", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?issue=101");
    fetchDashboard.mockReset().mockResolvedValue(payload);
  });
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("returns through the issues opened from inside the drawer, then disappears", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "Issue 101" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    fireEvent.click(screen.getByRole("button", { name: "show 103" }));
    expect(title()).toHaveTextContent("Issue 103");
    expect(window.location.search).toBe("?issue=103");

    fireEvent.click(screen.getByRole("button", { name: "Back to #2" }));
    expect(title()).toHaveTextContent("Issue 102");
    expect(window.location.search).toBe("?issue=102");
    fireEvent.click(screen.getByRole("button", { name: "Back to #1" }));
    expect(title()).toHaveTextContent("Issue 101");
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("does not push the issue that is already open", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });

    fireEvent.click(screen.getByRole("button", { name: "show 101" }));

    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("clears the trail when the drawer is closed", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    expect(screen.getByRole("button", { name: "Back to #1" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "drawer" })).toBeNull());
    expect(window.location.search).not.toContain("issue=");

    window.history.pushState(null, "", "/?issue=103");
    fireEvent(window, new PopStateEvent("popstate"));
    expect(await screen.findByRole("heading", { level: 2, name: "Issue 103" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("clears the trail on browser navigation", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    expect(screen.getByRole("button", { name: "Back to #1" })).toBeInTheDocument();

    window.history.pushState(null, "", "/?issue=103");
    fireEvent(window, new PopStateEvent("popstate"));

    expect(await screen.findByRole("heading", { level: 2, name: "Issue 103" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("keeps at most 20 issues in the trail", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    for (let i = 0; i < 25; i++) {
      fireEvent.click(screen.getByRole("button", { name: i % 2 === 0 ? "show 102" : "show 101" }));
    }
    let backs = 0;
    for (let back = screen.queryByRole("button", { name: /^Back to/ }); back; back = screen.queryByRole("button", { name: /^Back to/ })) {
      fireEvent.click(back);
      backs++;
    }
    expect(backs).toBe(20);
  });

  it("goes forward again after Back, through the same issues", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    expect(screen.queryByRole("button", { name: /^Forward to/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    fireEvent.click(screen.getByRole("button", { name: "show 103" }));

    fireEvent.click(screen.getByRole("button", { name: "Back to #2" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to #1" }));
    expect(title()).toHaveTextContent("Issue 101");
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Forward to #2" }));
    expect(title()).toHaveTextContent("Issue 102");
    expect(window.location.search).toBe("?issue=102");
    expect(screen.getByRole("button", { name: "Back to #1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forward to #3" }));
    expect(title()).toHaveTextContent("Issue 103");
    expect(screen.queryByRole("button", { name: /^Forward to/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Back to #2" })).toBeInTheDocument();
  });

  it("drops the forward trail when another issue is opened from the drawer", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to #1" }));
    expect(screen.getByRole("button", { name: "Forward to #2" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "show 103" }));
    expect(screen.queryByRole("button", { name: /^Forward to/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Back to #1" })).toBeInTheDocument();
  });

  it("clears the forward trail when the drawer is closed", async () => {
    render(<App />);
    await screen.findByRole("heading", { level: 2, name: "Issue 101" });
    fireEvent.click(screen.getByRole("button", { name: "show 102" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to #1" }));
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "drawer" })).toBeNull());

    window.history.pushState(null, "", "/?issue=101");
    fireEvent(window, new PopStateEvent("popstate"));
    expect(await screen.findByRole("heading", { level: 2, name: "Issue 101" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Forward to/ })).toBeNull();
  });
});
