import { execFileSync } from "node:child_process";
import { join } from "node:path";

import * as vscode from "vscode";

import { dashboardTab, waitFor } from "./context";
import type { Context } from "./context";

// A namespace import is read-only; the module object itself is what `net` looks `lookup` up on.
const dns = require("node:dns") as { lookup: unknown };

/** Where the "Updated ..." pill sits on the default 1100x720 display with the Explorer open. */
const SYNC_PILL = { x: 396, y: 131 };

const PROFILE_ID = "it-long-remote";
/** A long self-hosted hostname, so the profile badge is as wide as it gets ("Remote · insights-test.team-gitlab.example.com:8501"). */
const LONG_HOST = "insights-test.team-gitlab.example.com";

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Captures the whole X display; the webview is not reachable from the extension host, so a screenshot is the only view of it. */
function capture(dir: string, name: string): void {
  execFileSync("import", ["-window", "root", join(dir, `${name}.png`)]);
}

/** A click at `x`, `y` on the X display, for popovers that only the page itself can open. */
function click(x: number, y: number): void {
  execFileSync("xdotool", ["mousemove", String(x), String(y), "click", "1"]);
}

/**
 * Optional visual check of the dashboard webview: set `INSIGHTS_IT_SCREENSHOT_DIR` (see
 * run-in-docker.sh) to write PNGs of the narrow editor with a long Remote badge, the
 * issue drawer, and the sync popover over the drawer. Does nothing otherwise.
 */
export function registerScreenshotTests(ctx: Context): void {
  const dir = process.env.INSIGHTS_IT_SCREENSHOT_DIR;
  const shoot = dir === undefined || dir === "" ? it.skip : it;

  shoot("captures the dashboard with a long Remote badge, the drawer, and a top bar popover", async () => {
    if (dir === undefined) return;
    const url = new URL(ctx.remoteUrl);
    const originalLookup = dns.lookup as typeof import("node:dns").lookup;
    // Resolves the long host name to the seeded server so the badge text is realistic.
    dns.lookup = ((host: string, ...rest: unknown[]) =>
      (originalLookup as unknown as (...args: unknown[]) => unknown)(host === LONG_HOST ? "127.0.0.1" : host, ...rest)) as typeof dns.lookup;
    try {
      await ctx.api.host.saveProfile({
        id: PROFILE_ID,
        name: "Long Remote",
        kind: "remote",
        serverUrl: `http://${LONG_HOST}:${url.port}`,
      });
      await ctx.api.host.switchProfile(PROFILE_ID);
      const issues = ((await ctx.api.sessions.current?.getDashboard()) as { issues: { id: number }[] }).issues;
      const issueId = issues[0]?.id;
      if (issueId === undefined) throw new Error("the seeded server has no issues");

      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor("the dashboard tab to close", () => dashboardTab() === undefined);
      await vscode.commands.executeCommand("insightsForGitLab.openDashboard");
      await waitFor("the dashboard tab", dashboardTab);
      await pause(4000);
      capture(dir, "vscode-narrow-topbar");

      await vscode.commands.executeCommand("insightsForGitLab.openIssue", issueId);
      await pause(3000);
      capture(dir, "vscode-narrow-drawer");

      click(SYNC_PILL.x, SYNC_PILL.y);
      await pause(1000);
      capture(dir, "vscode-narrow-drawer-sync-popover");
    } finally {
      dns.lookup = originalLookup;
    }
  });
}
