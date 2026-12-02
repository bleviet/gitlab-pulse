import * as assert from "node:assert/strict";

import * as vscode from "vscode";

import { dashboardTab, waitFor } from "./context";
import type { Context } from "./context";

export function registerWebviewTests(ctx: Context): void {
  it("opens the dashboard in a webview panel", async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const before = ctx.api.rpcLog.length;
    await vscode.commands.executeCommand("insightsForGitLab.openDashboard");
    const tab = await waitFor("the dashboard tab", dashboardTab);
    assert.equal(tab.label, "Insights for GitLab");

    // The page only reaches the host when its CSP admits the script and the bundle loads and runs.
    const fetched = await waitFor("the webview's fetchDashboard call", () =>
      ctx.api.rpcLog.slice(before).find((entry) => entry.request.method === "fetchDashboard"),
    );
    assert.equal(fetched.response.ok, true);
    const payload = fetched.response.ok ? (fetched.response.result as { issues: unknown[] }) : null;
    assert.ok((payload?.issues.length ?? 0) > 0, "the dashboard payload has no issues");
    const methods = ctx.api.rpcLog.slice(before).map((entry) => entry.request.method);
    console.log(`      webview RPCs: ${[...new Set(methods)].join(", ")}`);
  });

  it("answers the webview's host calls with the active profile", async () => {
    const listed = ctx.api.rpcLog.find((entry) => entry.request.method === "host.listProfiles");
    assert.equal(listed?.response.ok, true);
    const failed = ctx.api.rpcLog.filter((entry) => !entry.response.ok);
    assert.deepEqual(failed.map((entry) => entry.request.method), []);
  });

  it("reveals the same panel for an issue", async () => {
    await vscode.commands.executeCommand("insightsForGitLab.openIssue", 99003);
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputWebview);
    assert.equal(tabs.length, 1);
  });
}
