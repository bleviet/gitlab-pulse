import * as assert from "node:assert/strict";

import * as vscode from "vscode";

import { dashboardTab, waitFor } from "./context";
import type { Context } from "./context";

const PROFILE_ID = "it-remote";

interface DashboardBody {
  issues: unknown[];
}

export function registerRemoteTests(ctx: Context): void {
  let serverIssues = 0;

  before(async () => {
    const response = await fetch(`${ctx.remoteUrl}/api/dashboard`);
    assert.equal(response.status, 200);
    serverIssues = ((await response.json()) as DashboardBody).issues.length;
    assert.ok(serverIssues > 0, "the seeded server has no issues");
    await ctx.api.host.saveProfile({ id: PROFILE_ID, name: "Integration Remote", kind: "remote", serverUrl: ctx.remoteUrl });
    await ctx.api.host.switchProfile(PROFILE_ID);
  });

  it("switches to a Remote session", () => {
    assert.equal(ctx.api.sessions.current?.kind, "remote");
    assert.equal(ctx.api.store.activeId(), PROFILE_ID);
  });

  it("loads the dashboard through the remote handlers", async () => {
    const payload = await ctx.api.sessions.current?.getDashboard();
    assert.equal(payload?.issues.length, serverIssues);
  });

  it("shows Remote in the status bar and the server's issues in the tree", async () => {
    await waitFor("the remote status", () => ctx.api.statusText().includes("Remote"));
    const roots = ctx.api.tree.getChildren();
    assert.equal(roots.length, 2, "without a token there is no Assigned to Me group");
  });

  it("serves the dashboard webview from the server's data", async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await waitFor("the dashboard tab to close", () => dashboardTab() === undefined);
    const before = ctx.api.rpcLog.length;
    await vscode.commands.executeCommand("insightsForGitLab.openDashboard");
    await waitFor("the dashboard tab", dashboardTab);
    const fetched = await waitFor("the webview's fetchDashboard call", () =>
      ctx.api.rpcLog.slice(before).find((entry) => entry.request.method === "fetchDashboard"),
    );
    assert.equal(fetched.response.ok, true);
    const payload = fetched.response.ok ? (fetched.response.result as DashboardBody) : null;
    assert.equal(payload?.issues.length, serverIssues);
  });

  it("rejects a Sync Now without failing the editor", async () => {
    await vscode.commands.executeCommand("insightsForGitLab.syncNow");
    assert.equal(ctx.api.sessions.current?.kind, "remote");
  });
}
