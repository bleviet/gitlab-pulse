import { formatAge } from "./shared";

export type TrayState =
  | { kind: "none" }
  | { kind: "syncing"; done?: number; total?: number }
  | { kind: "idle"; lastSyncAt: string | null };

/** The disabled first tray menu entry and the tray tooltip, e.g. `Pulse · Updated 4m ago`. */
export function formatTrayStatus(state: TrayState, nowMs: number): string {
  switch (state.kind) {
    case "none":
      return "Pulse · Set up";
    case "syncing":
      return state.total !== undefined && state.total > 0
        ? `Pulse · Syncing ${state.done ?? 0}/${state.total}`
        : "Pulse · Syncing…";
    case "idle": {
      const at = state.lastSyncAt === null ? NaN : Date.parse(state.lastSyncAt);
      return Number.isNaN(at)
        ? "Pulse · Not synced"
        : `Pulse · Updated ${formatAge(Math.max(0, nowMs - at))}`;
    }
  }
}
