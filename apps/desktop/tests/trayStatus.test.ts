import { describe, expect, it } from "vitest";

import { formatTrayStatus } from "../src/trayStatus";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");

describe("formatTrayStatus", () => {
  it("shows the age of the last sync", () => {
    expect(formatTrayStatus({ kind: "idle", lastSyncAt: "2026-01-01T11:56:00.000Z" }, NOW)).toBe(
      "Pulse · Updated 4m ago",
    );
    expect(formatTrayStatus({ kind: "idle", lastSyncAt: "2026-01-01T11:59:50.000Z" }, NOW)).toBe(
      "Pulse · Updated just now",
    );
  });

  it("covers the states without a sync time", () => {
    expect(formatTrayStatus({ kind: "idle", lastSyncAt: null }, NOW)).toBe("Pulse · Not synced");
    expect(formatTrayStatus({ kind: "none" }, NOW)).toBe("Pulse · Set up");
    expect(formatTrayStatus({ kind: "syncing", done: 2, total: 3 }, NOW)).toBe("Pulse · Syncing 2/3");
    expect(formatTrayStatus({ kind: "syncing" }, NOW)).toBe("Pulse · Syncing…");
  });
});
