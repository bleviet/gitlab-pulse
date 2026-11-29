import { describe, expect, it } from "vitest";
import { formatAge, freshnessOf } from "../freshness";
import type { SyncStatus } from "../types";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

function syncedAgo(ms: number, extra: Partial<SyncStatus> = {}): SyncStatus {
  return {
    status: "ok",
    last_sync: "whatever",
    last_sync_at: new Date(NOW - ms).toISOString(),
    ...extra,
  };
}

describe("formatAge", () => {
  it("returns 'just now' below one minute", () => {
    expect(formatAge(0)).toBe("just now");
    expect(formatAge(59_999)).toBe("just now");
  });

  it("formats minutes, hours and days at their boundaries", () => {
    expect(formatAge(MIN)).toBe("1m ago");
    expect(formatAge(3 * MIN)).toBe("3m ago");
    expect(formatAge(HOUR - 1)).toBe("59m ago");
    expect(formatAge(HOUR)).toBe("1h ago");
    expect(formatAge(6 * HOUR)).toBe("6h ago");
    expect(formatAge(24 * HOUR - 1)).toBe("23h ago");
    expect(formatAge(24 * HOUR)).toBe("1d ago");
    expect(formatAge(50 * HOUR)).toBe("2d ago");
  });
});

describe("freshnessOf", () => {
  it("reports syncing while the scheduler runs, regardless of data", () => {
    expect(freshnessOf(syncedAgo(HOUR), NOW, true)).toEqual({
      tone: "syncing",
      label: "Syncing…",
    });
    expect(freshnessOf(undefined, NOW, true).tone).toBe("syncing");
  });

  it("is fresh below 15 minutes and aging from 15 minutes", () => {
    expect(freshnessOf(syncedAgo(14 * MIN + 59_000), NOW, false)).toEqual({
      tone: "fresh",
      label: "Updated 14m ago",
    });
    expect(freshnessOf(syncedAgo(15 * MIN), NOW, false)).toEqual({
      tone: "aging",
      label: "Updated 15m ago",
    });
    expect(freshnessOf(syncedAgo(10_000), NOW, false).label).toBe("Updated just now");
  });

  it("is aging up to 24 hours and stale beyond", () => {
    expect(freshnessOf(syncedAgo(24 * HOUR), NOW, false)).toEqual({
      tone: "aging",
      label: "Updated 1d ago",
    });
    expect(freshnessOf(syncedAgo(24 * HOUR + 1), NOW, false)).toEqual({
      tone: "stale",
      label: "Stale · 1d ago",
    });
    expect(freshnessOf(syncedAgo(50 * HOUR), NOW, false).label).toBe("Stale · 2d ago");
  });

  it("reports error when any project has last_error", () => {
    const sync = syncedAgo(2 * HOUR, {
      projects: [
        { project_id: 1, last_updated_at: null, last_sync_at: null, issue_count: 3, last_error: null },
        { project_id: 2, last_updated_at: null, last_sync_at: null, issue_count: 0, last_error: "403" },
      ],
    });
    expect(freshnessOf(sync, NOW, false)).toEqual({
      tone: "error",
      label: "Sync error · 2h ago",
    });
  });

  it("falls back to the legacy last_sync string without last_sync_at", () => {
    expect(freshnessOf({ status: "ok", last_sync: "2026-03-09 10:00" }, NOW, false)).toEqual({
      tone: "unknown",
      label: "Last sync: 2026-03-09 10:00",
    });
    expect(freshnessOf({ status: "ok", last_sync: "Never" }, NOW, false)).toEqual({
      tone: "unknown",
      label: "Never synced",
    });
    expect(
      freshnessOf({ status: "ok", last_sync: "Never", last_sync_at: null }, NOW, false).tone,
    ).toBe("unknown");
    expect(freshnessOf(undefined, NOW, false).tone).toBe("unknown");
  });

  it("clamps timestamps in the future to just now", () => {
    expect(freshnessOf(syncedAgo(-5 * MIN), NOW, false).label).toBe("Updated just now");
  });
});
