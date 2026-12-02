import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import * as vscode from "vscode";

import { buildHtml } from "./html";
import { parseRpcRequest } from "./rpc";
import type { InsightsHostEvent, InsightsRpcRequest, InsightsRpcResponse, ThemeMode } from "./shared";

const VIEW_TYPE = "insightsForGitLab.dashboard";

export function themeMode(kind: vscode.ColorThemeKind): ThemeMode {
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight
    ? "light"
    : "dark";
}

/** The single dashboard webview and its bridge to the extension host. */
export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly themeSubscription: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly dispatch: (request: InsightsRpcRequest) => Promise<InsightsRpcResponse>,
  ) {
    this.themeSubscription = vscode.window.onDidChangeActiveColorTheme((theme) =>
      this.postEvent({ type: "theme", mode: themeMode(theme.kind) }),
    );
  }

  /** Opens or reveals the dashboard; `search` (`?issue=42`) moves it to that view. */
  async show(search: string | null = null): Promise<void> {
    if (this.panel) {
      this.panel.reveal();
      if (search !== null) void this.panel.webview.postMessage({ kind: "insights-navigate", search });
      return;
    }
    const root = vscode.Uri.joinPath(this.extensionUri, "webview");
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, "Insights for GitLab", vscode.ViewColumn.Active, {
      enableScripts: true,
      enableFindWidget: true,
      retainContextWhenHidden: true,
      localResourceRoots: [root],
    });
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.png");
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    panel.webview.onDidReceiveMessage(async (message: unknown) => {
      const parsed = parseRpcRequest(message);
      if (parsed === null) return;
      if (parsed.ok) {
        await panel.webview.postMessage(await this.dispatch(parsed.request));
      } else if (parsed.id !== null) {
        const response: InsightsRpcResponse = {
          kind: "insights-rpc-result",
          id: parsed.id,
          ok: false,
          error: { message: parsed.message, status: 422 },
        };
        await panel.webview.postMessage(response);
      }
    });
    const template = await readFile(vscode.Uri.joinPath(root, "index.html").fsPath, "utf8");
    panel.webview.html = buildHtml({
      template,
      nonce: randomBytes(16).toString("base64"),
      cspSource: panel.webview.cspSource,
      toUri: (path) => panel.webview.asWebviewUri(vscode.Uri.joinPath(root, path)).toString(),
      search,
    });
  }

  postEvent(event: InsightsHostEvent): void {
    void this.panel?.webview.postMessage({ kind: "insights-event", event });
  }

  dispose(): void {
    this.themeSubscription.dispose();
    this.panel?.dispose();
  }
}
