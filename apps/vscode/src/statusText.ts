import { formatAge } from "../../../packages/ui/src/lib/freshness";

export type StatusState =
  | { kind: "none" }
  | { kind: "unavailable"; reason?: string }
  | { kind: "remote" }
  | { kind: "idle"; lastSyncAt: string | null }
  | { kind: "syncing"; done?: number; total?: number }
  | { kind: "error"; lastSyncAt: string | null };

export interface StatusLabel {
  text: string;
  tooltip: string;
}

function age(lastSyncAt: string | null, nowMs: number): string | null {
  const at = lastSyncAt === null ? NaN : Date.parse(lastSyncAt);
  return Number.isNaN(at) ? null : formatAge(Math.max(0, nowMs - at));
}

/** The status bar text for a sync state, e.g. `$(pulse) Insights · 4m ago`. */
export function formatStatus(state: StatusState, nowMs: number): StatusLabel {
  switch (state.kind) {
    case "none":
      return { text: "$(pulse) Insights · Set up", tooltip: "Insights for GitLab: configure a connection" };
    case "unavailable":
      return {
        text: "$(warning) Insights · Unavailable",
        tooltip: state.reason ?? "This profile could not be opened",
      };
    case "remote":
      return { text: "$(pulse) Insights · Remote", tooltip: "Insights for GitLab: open the dashboard" };
    case "syncing": {
      const progress =
        state.total !== undefined && state.total > 0
          ? `Syncing ${state.done ?? 0}/${state.total}`
          : "Syncing…";
      return { text: `$(sync~spin) Insights · ${progress}`, tooltip: "Insights for GitLab: sync in progress" };
    }
    case "error": {
      const when = age(state.lastSyncAt, nowMs);
      return {
        text: `$(warning) Insights · Sync error${when === null ? "" : ` · ${when}`}`,
        tooltip: "Insights for GitLab: the last sync failed. Open the dashboard for details",
      };
    }
    case "idle": {
      const when = age(state.lastSyncAt, nowMs);
      return {
        text: `$(pulse) Insights · ${when ?? "Not synced"}`,
        tooltip: "Insights for GitLab: open the dashboard",
      };
    }
  }
}
