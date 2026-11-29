import type { SyncStatus } from "./types";

export type FreshnessTone = "fresh" | "aging" | "stale" | "syncing" | "error" | "unknown";

export interface Freshness {
  tone: FreshnessTone;
  label: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const FRESH_LIMIT_MS = 15 * MINUTE_MS;

export function formatAge(ms: number): string {
  if (ms < MINUTE_MS) return "just now";
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)}m ago`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)}h ago`;
  return `${Math.floor(ms / DAY_MS)}d ago`;
}

export function freshnessOf(
  sync: SyncStatus | undefined,
  nowMs: number,
  running: boolean,
): Freshness {
  if (running) return { tone: "syncing", label: "Syncing…" };

  const syncedAtMs = sync?.last_sync_at ? Date.parse(sync.last_sync_at) : NaN;
  const ageMs = Number.isNaN(syncedAtMs) ? null : Math.max(0, nowMs - syncedAtMs);

  if (sync?.projects?.some((project) => project.last_error)) {
    return {
      tone: "error",
      label: ageMs === null ? "Sync error" : `Sync error · ${formatAge(ageMs)}`,
    };
  }
  if (ageMs === null) {
    const legacy = sync?.last_sync;
    return {
      tone: "unknown",
      label: !legacy || legacy === "Never" ? "Never synced" : `Last sync: ${legacy}`,
    };
  }
  if (ageMs < FRESH_LIMIT_MS) return { tone: "fresh", label: `Updated ${formatAge(ageMs)}` };
  if (ageMs <= DAY_MS) return { tone: "aging", label: `Updated ${formatAge(ageMs)}` };
  return { tone: "stale", label: `Stale · ${formatAge(ageMs)}` };
}
