import * as vscode from "vscode";

import type { MockGitLab } from "../../../../packages/contract/src/mockGitLab";
import type { InsightsTestApi } from "../../src/extension";

export const EXTENSION_ID = "bahonavi.insights-for-gitlab";

/** What the test groups share: the extension's test API and the editor's isolated directories. */
export interface Context {
  api: InsightsTestApi;
  userDataDir: string;
  remoteUrl: string;
  /** The GitLab stand-in the Local group starts. */
  mock?: MockGitLab;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run the suite through test-integration/run.mjs.`);
  return value;
}

/** Polls `probe` until it returns a truthy value. */
export async function waitFor<T>(
  description: string,
  probe: () => T | Promise<T>,
  timeoutMs = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${description}.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function dashboardTab(): vscode.Tab | undefined {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith("insightsForGitLab.dashboard"));
}
