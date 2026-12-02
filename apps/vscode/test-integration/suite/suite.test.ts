import * as vscode from "vscode";

import type { InsightsTestApi } from "../../src/extension";
import { EXTENSION_ID, requireEnv } from "./context";
import type { Context } from "./context";
import { registerActivationTests } from "./activation";
import { registerLocalTests } from "./local";
import { registerRemoteTests } from "./remote";
import { registerScreenshotTests } from "./screenshots";
import { registerWebviewTests } from "./webview";

describe("Insights for GitLab in a real VS Code", function () {
  const ctx = {} as Context;

  before(async () => {
    const extension = vscode.extensions.getExtension<InsightsTestApi | undefined>(EXTENSION_ID);
    if (extension === undefined) throw new Error(`${EXTENSION_ID} is not installed in the editor.`);
    const api = await extension.activate();
    if (api === undefined) throw new Error("The extension returned no test API; is it running in Test mode?");
    ctx.api = api;
    ctx.userDataDir = requireEnv("INSIGHTS_IT_USER_DATA_DIR");
    ctx.remoteUrl = requireEnv("INSIGHTS_IT_REMOTE_URL");
  });

  after(async () => {
    await ctx.mock?.stop();
  });

  // The groups run in order and share the editor session: Local, then the dashboard panel on it, then Remote.
  describe("activation", () => registerActivationTests(ctx));
  describe("Local profile", () => registerLocalTests(ctx));
  describe("dashboard webview", () => registerWebviewTests(ctx));
  describe("Remote profile", () => registerRemoteTests(ctx));
  describe("screenshots", () => registerScreenshotTests(ctx));
});
