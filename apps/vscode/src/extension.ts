import * as vscode from "vscode";

import { saveTextFileWithDialog } from "./files";
import { createBranchInFirstRepository } from "./git";
import { createHostHandlers } from "./hostHandlers";
import { IssuesTreeProvider, OPEN_ISSUE_COMMAND } from "./issuesTree";
import { LocalSession } from "./localSession";
import { MCP_PROVIDER_ID, McpProvider } from "./mcp";
import { ProfileStore } from "./profiles";
import { RemoteSession } from "./remoteSession";
import { bridgeHandlers, withApiErrors } from "./rpc";
import type { HandlerMap } from "./rpc";
import { UnavailableSession, failingHandlers } from "./session";
import type { Session, SyncEvent } from "./session";
import { SessionManager } from "./sessionManager";
import { handleRpcRequest } from "./shared";
import type { InsightsHostHandlers, InsightsRpcRequest, InsightsRpcResponse } from "./shared";
import { StatusBarController } from "./statusBar";
import type { StatusState } from "./statusText";
import { DashboardPanel } from "./webview";

const NO_PROFILE_MESSAGE = "No connection is configured yet. Add one from the profile menu.";

let manager: SessionManager | undefined;

/**
 * What the integration suite (`test-integration/`) drives. `activate` returns it
 * only when the editor runs the extension under test (`ExtensionMode.Test`); in
 * normal use the extension exports nothing.
 */
export interface InsightsTestApi {
  host: InsightsHostHandlers;
  sessions: SessionManager;
  store: ProfileStore;
  tree: IssuesTreeProvider;
  /** Every RPC the webview sent and the response the extension host returned. */
  rpcLog: { request: InsightsRpcRequest; response: InsightsRpcResponse }[];
  statusText(): string;
}

export function activate(context: vscode.ExtensionContext): InsightsTestApi | undefined {
  const output = vscode.window.createOutputChannel("Insights for GitLab");
  const log = (message: string): void => output.appendLine(message);
  const fetcher = (url: string, init?: RequestInit): Promise<Response> => fetch(url, init);
  const version = (context.extension.packageJSON as { version: string }).version;
  const templateDir = vscode.Uri.joinPath(context.extensionUri, "template-rules").fsPath;

  const store = new ProfileStore(context.globalState, context.secrets, context.globalStorageUri.fsPath);
  const sessions = new SessionManager(store, async (profile): Promise<Session> => {
    const token = await store.token(profile.id);
    const writeToken = await store.writeToken(profile.id);
    return profile.kind === "remote"
      ? new RemoteSession(profile, token, fetcher)
      : LocalSession.create({
          profile,
          token,
          writeToken,
          paths: store.paths(profile.id),
          templateDir,
          version,
          fetch: fetcher,
          log,
        });
  });
  manager = sessions;

  const hostHandlers = createHostHandlers({
    store,
    manager: sessions,
    fetch: fetcher,
    createBranch: createBranchInFirstRepository,
    saveTextFile: saveTextFileWithDialog,
    openExternal: async (url) => {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    },
  });
  const hostMap = withApiErrors(hostHandlers);

  const rpcLog: InsightsTestApi["rpcLog"] = [];
  const testing = context.extensionMode === vscode.ExtensionMode.Test;
  const dispatch = async (request: InsightsRpcRequest): Promise<InsightsRpcResponse> => {
    const handlers: HandlerMap = {
      ...bridgeHandlers(sessions.current?.handlers ?? failingHandlers(NO_PROFILE_MESSAGE, 409)),
    };
    for (const [name, handler] of Object.entries(hostMap)) handlers[`host.${name}`] = handler;
    const response = await handleRpcRequest(handlers, request);
    if (testing) rpcLog.push({ request, response });
    return response;
  };

  const panel = new DashboardPanel(context.extensionUri, dispatch);
  const status = new StatusBarController("insightsForGitLab.openDashboard");
  const tree = new IssuesTreeProvider();
  let lastSyncAt: string | null = null;

  const refreshViews = async (): Promise<void> => {
    const session = sessions.current;
    if (session === null) {
      tree.update(null, null);
      status.set({ kind: "none" });
      return;
    }
    if (session.kind === "unavailable") {
      tree.update(null, null);
      status.set({
        kind: "unavailable",
        reason: session instanceof UnavailableSession ? session.reason : undefined,
      });
      return;
    }
    try {
      const payload = await session.getDashboard();
      lastSyncAt = payload.sync_status.last_sync_at ?? null;
      tree.update(payload, (await session.currentUser())?.username ?? null);
    } catch (error) {
      log(`Could not read the dashboard: ${error instanceof Error ? error.message : String(error)}`);
      tree.update(null, null);
    }
    status.set(session.kind === "remote" ? { kind: "remote" } : { kind: "idle", lastSyncAt });
  };

  const onSyncEvent = async (event: SyncEvent): Promise<void> => {
    panel.postEvent({ type: "sync", state: event.state, message: event.message });
    if (event.state === "started" || event.state === "progress") {
      const syncing: StatusState = { kind: "syncing", done: event.done, total: event.total };
      status.set(syncing);
      return;
    }
    await refreshViews();
    if (event.state === "failed") status.set({ kind: "error", lastSyncAt });
  };

  const runSync = async (reconcile: boolean): Promise<void> => {
    const session = sessions.current;
    if (session === null) {
      void vscode.window.showWarningMessage(`Insights for GitLab: ${NO_PROFILE_MESSAGE}`);
      return;
    }
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: reconcile ? "Insights for GitLab: full check" : "Insights for GitLab: syncing",
        },
        () => session.sync({ reconcile }),
      );
      void vscode.window.showInformationMessage(`Insights for GitLab: ${result}.`);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Insights for GitLab: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const switchProfile = async (): Promise<void> => {
    const profiles = store.list();
    const active = store.activeId();
    const add = { label: "$(add) Add connection…", id: null };
    const picked = await vscode.window.showQuickPick(
      [
        ...profiles.map((profile) => ({
          label: profile.name,
          description: `${profile.kind === "local" ? "Local" : "Remote"}${profile.id === active ? " · active" : ""}`,
          id: profile.id as string | null,
        })),
        add,
      ],
      { title: "Insights for GitLab: Switch Profile" },
    );
    if (picked === undefined) return;
    if (picked.id === null) await panel.show();
    else await sessions.switchTo(picked.id);
  };

  const mcp = new McpProvider(sessions);

  context.subscriptions.push(
    output,
    status,
    panel,
    mcp,
    vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, mcp),
    vscode.window.createTreeView("insightsForGitLab.issuesView", { treeDataProvider: tree }),
    vscode.commands.registerCommand("insightsForGitLab.openDashboard", () => panel.show()),
    vscode.commands.registerCommand("insightsForGitLab.configureConnection", () => panel.show()),
    vscode.commands.registerCommand(OPEN_ISSUE_COMMAND, (issueId: number) =>
      panel.show(`?issue=${issueId}`),
    ),
    vscode.commands.registerCommand("insightsForGitLab.syncNow", () => runSync(false)),
    vscode.commands.registerCommand("insightsForGitLab.fullReconcile", () => runSync(true)),
    vscode.commands.registerCommand("insightsForGitLab.switchProfile", switchProfile),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) sessions.current?.onWindowFocus();
    }),
  );
  sessions.onDidChange.on(() => {
    panel.postEvent({ type: "profile" });
    void refreshViews();
  });
  sessions.onEvent.on((event) => void onSyncEvent(event));

  void sessions.start();

  return testing ? { host: hostHandlers, sessions, store, tree, rpcLog, statusText: () => status.text } : undefined;
}

export async function deactivate(): Promise<void> {
  await manager?.dispose();
}
