import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncFreshnessPill } from "../../components/SyncFreshnessPill";
import type { InsightsHostEvent } from "../transport";
import type { SyncSchedulerStatus, SyncStatus } from "../types";

const fetchSyncSchedulerStatus = vi.fn();
let subscribeHostEvents: ((handler: (event: InsightsHostEvent) => void) => () => void) | undefined;

vi.mock("../api", () => ({
  fetchSyncSchedulerStatus: () => fetchSyncSchedulerStatus(),
  getTransport: () => ({ subscribeHostEvents }),
}));

const NOW = Date.parse("2026-03-10T12:00:00Z");

const syncStatus: SyncStatus = {
  status: "ok",
  last_sync: "2026-03-10 11:55",
  last_sync_at: new Date(NOW - 5 * 60_000).toISOString(),
  last_full_sync_at: new Date(NOW - 3 * 3_600_000).toISOString(),
  projects: [
    {
      project_id: 42,
      last_updated_at: new Date(NOW - 10 * 60_000).toISOString(),
      last_sync_at: new Date(NOW - 5 * 60_000).toISOString(),
      issue_count: 17,
      last_error: null,
    },
    {
      project_id: 77,
      last_updated_at: null,
      last_sync_at: null,
      issue_count: 0,
      last_error: null,
    },
  ],
};

function scheduler(overrides: Partial<SyncSchedulerStatus> = {}): SyncSchedulerStatus {
  return {
    enabled: true,
    interval_minutes: 10,
    full_sync_interval_hours: 24,
    running: false,
    last_started_at: null,
    last_finished_at: null,
    last_success: null,
    last_full_sync_at: null,
    next_run_at: new Date(NOW + 4 * 60_000).toISOString(),
    ...overrides,
  };
}

function renderPill(props: Partial<Parameters<typeof SyncFreshnessPill>[0]> = {}) {
  const onRefreshData = vi.fn();
  const onOpenAdmin = vi.fn();
  render(
    <SyncFreshnessPill
      syncStatus={syncStatus}
      version="1.2.3"
      refreshing={false}
      isAdmin={false}
      onRefreshData={onRefreshData}
      onOpenAdmin={onOpenAdmin}
      {...props}
    />,
  );
  return { onRefreshData, onOpenAdmin };
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("SyncFreshnessPill", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    fetchSyncSchedulerStatus.mockReset();
    fetchSyncSchedulerStatus.mockResolvedValue(scheduler());
    subscribeHostEvents = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the freshness label with an accessible name", async () => {
    renderPill();
    await flush();
    const pill = screen.getByRole("button", { name: "Data freshness: Updated 5m ago" });
    expect(pill).toBeInTheDocument();
  });

  it("shows syncing while the scheduler runs", async () => {
    fetchSyncSchedulerStatus.mockResolvedValue(scheduler({ running: true }));
    renderPill();
    await flush();
    expect(screen.getByRole("button", { name: "Data freshness: Syncing…" })).toBeInTheDocument();
  });

  it("opens the popover with project rows and scheduler info", async () => {
    renderPill();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Data freshness/ }));

    const dialog = screen.getByRole("dialog", { name: "Data freshness" });
    expect(dialog).toHaveTextContent("#42");
    expect(dialog).toHaveTextContent("17");
    expect(dialog).toHaveTextContent("#77");
    expect(dialog).toHaveTextContent("Auto-sync every 10 min · next in 4m");
    expect(dialog).toHaveTextContent("v1.2.3");
    expect(screen.queryByRole("button", { name: "Admin operations" })).toBeNull();
  });

  it("closes on Escape", async () => {
    renderPill();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Data freshness/ }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers admin operations to admins and reload to everyone", async () => {
    const { onRefreshData, onOpenAdmin } = renderPill({ isAdmin: true });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Data freshness/ }));

    fireEvent.click(screen.getByRole("button", { name: "Reload data" }));
    expect(onRefreshData).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Admin operations" }));
    expect(onOpenAdmin).toHaveBeenCalledTimes(1);
  });

  it("reloads data once when the scheduler goes from running to idle", async () => {
    fetchSyncSchedulerStatus.mockResolvedValueOnce(scheduler({ running: true }));
    const { onRefreshData } = renderPill();
    await flush();
    expect(onRefreshData).not.toHaveBeenCalled();

    fetchSyncSchedulerStatus.mockResolvedValue(scheduler({ running: false }));
    await flush(30_000);
    expect(onRefreshData).toHaveBeenCalledTimes(1);

    await flush(30_000);
    expect(onRefreshData).toHaveBeenCalledTimes(1);
  });

  it("keeps the last scheduler value when polling fails", async () => {
    fetchSyncSchedulerStatus.mockResolvedValueOnce(scheduler({ running: true }));
    renderPill();
    await flush();
    fetchSyncSchedulerStatus.mockRejectedValue(new Error("offline"));
    await flush(30_000);
    expect(screen.getByRole("button", { name: "Data freshness: Syncing…" })).toBeInTheDocument();
  });

  describe("with a host that pushes sync events", () => {
    let emit: (event: InsightsHostEvent) => void;
    let unsubscribe: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      unsubscribe = vi.fn();
      subscribeHostEvents = (handler) => {
        emit = handler;
        return unsubscribe;
      };
    });

    it("shows syncing as soon as a sync starts and clears it when it completes", async () => {
      const { onRefreshData } = renderPill();
      await flush();
      expect(screen.getByRole("button", { name: "Data freshness: Updated 5m ago" })).toBeInTheDocument();

      fetchSyncSchedulerStatus.mockResolvedValue(scheduler({ running: true }));
      act(() => emit({ type: "sync", state: "started" }));
      await flush();
      expect(screen.getByRole("button", { name: "Data freshness: Syncing…" })).toBeInTheDocument();

      // The engine emits "completed" before it clears its own running flag, so this read is stale.
      act(() => emit({ type: "sync", state: "completed" }));
      await flush();
      expect(screen.getByRole("button", { name: "Data freshness: Updated 5m ago" })).toBeInTheDocument();
      expect(onRefreshData).not.toHaveBeenCalled();
    });

    it("clears syncing when a sync fails", async () => {
      fetchSyncSchedulerStatus.mockResolvedValueOnce(scheduler({ running: true }));
      renderPill();
      await flush();
      expect(screen.getByRole("button", { name: "Data freshness: Syncing…" })).toBeInTheDocument();

      act(() => emit({ type: "sync", state: "failed", message: "boom" }));
      await flush();
      expect(screen.queryByRole("button", { name: "Data freshness: Syncing…" })).toBeNull();
    });

    it("unsubscribes on unmount", async () => {
      const { unmount } = render(
        <SyncFreshnessPill
          syncStatus={syncStatus}
          refreshing={false}
          isAdmin={false}
          onRefreshData={vi.fn()}
          onOpenAdmin={vi.fn()}
        />,
      );
      await flush();
      unmount();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
  });
});
