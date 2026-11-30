import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import type { DashboardPayload } from "../types";

const fetchRules = vi.fn();
const fetchDashboard = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  IS_DEMO: true,
  fetchDashboard: () => fetchDashboard(),
  fetchRules: () => fetchRules(),
}));

vi.mock("../../components/OverviewWorkspace", () => ({ OverviewWorkspace: () => null }));

describe("setup banner in demo mode", () => {
  it("is not shown and no rules are fetched", async () => {
    fetchDashboard.mockResolvedValue({
      issues: [
        {
          id: 1,
          iid: 1,
          project_id: 3,
          title: "Issue",
          state: "opened",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
          closed_at: null,
          labels: ["bug", "In Progress", "P1"],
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
        },
      ],
      filter_options: { teams: ["Core"], contexts: [], milestones: [], min_date: null, max_date: null },
      label_styles: {},
      stages: [],
      palettes: { light: {}, dark: {}, priority_order: [] },
      sync_status: { status: "ok", last_sync: "now", projects: [] },
      version: "1",
      generated_at: "2026-01-02T00:00:00Z",
    } as unknown as DashboardPayload);
    render(<App />);
    await waitFor(() => expect(fetchDashboard).toHaveBeenCalled());
    await screen.findByText(/Demo · synthetic data/);
    expect(screen.queryByText(/aren't used by any rule yet/)).toBeNull();
    expect(fetchRules).not.toHaveBeenCalled();
  });
});
