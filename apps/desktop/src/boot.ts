/**
 * Desktop wiring. `createDesktop` builds everything from an `env` (Tauri
 * `invoke`, plugin-http `fetch`, window hooks), so tests run it against
 * stand-ins; `tauriEnv.ts` supplies the real ones.
 *
 * The shape mirrors the VS Code host: a `ProfileStore`, a `SessionManager`
 * that opens the active profile's session (a `InsightsEngine` for a Local profile,
 * `createRemoteHandlers` for a Remote one), and an RPC dispatcher that answers
 * the UI's `VsCodeBridgeTransport` over an in-memory `Loopback`.
 */

import type { HttpFetcher } from "@insights-for-gitlab/core";

import { createHostHandlers } from "./hostHandlers";
import { call } from "./invoke";
import type { Invoke } from "./invoke";
import { LocalSession } from "./localSession";
import { Loopback } from "./loopback";
import { ProfileStore } from "./profiles";
import { RemoteSession } from "./remoteSession";
import { bridgeHandlers, withApiErrors } from "./rpc";
import type { HandlerMap } from "./rpc";
import { failingHandlers } from "./session";
import type { Session, SyncEvent } from "./session";
import { SessionManager } from "./sessionManager";
import { ApiError, createBridgeHost, handleRpcRequest } from "./shared";
import type { InsightsHost, InsightsRpcRequest, InsightsRpcResponse, VsCodeBridgeTransport } from "./shared";
import { TauriRuleFileStore, TauriTemplateRuleFileStore } from "./tauriRuleFileStore";
import { TauriSecretStore } from "./tauriSecretStore";
import { TauriSqlDriver } from "./tauriSqlDriver";
import { formatTrayStatus } from "./trayStatus";
import type { TrayState } from "./trayStatus";

/** The `host.*` methods (`InsightsHostHandlers`), so a failed start answers them with the failure too. */
const HOST_METHOD_NAMES = [
  "listProfiles",
  "saveProfile",
  "deleteProfile",
  "activeProfileId",
  "switchProfile",
  "validateGitLab",
  "discoverProjects",
  "saveTextFile",
  "openExternal",
] as const;
const NO_PROFILE_MESSAGE = "No connection is configured yet. Add one from the profile menu.";
/** The tray text re-renders its relative age this often. */
export const TRAY_REFRESH_MS = 60_000;

/** What the Rust `app_info` command reports. */
export interface AppInfo {
  version: string;
  /** The app data directory, shown in rule file paths. */
  dataDir: string;
  /** Whether this build was compiled with the updater. */
  updater: boolean;
}

export interface DesktopEnv {
  invoke: Invoke;
  /** plugin-http `fetch`: no CORS, and it keeps the Remote admin session cookie. */
  fetch: HttpFetcher;
  /** Opens an http(s) URL in the system browser. */
  openExternal(url: string): Promise<void>;
  /** Calls `callback` when the window gains focus or becomes visible. Returns an unsubscribe. */
  onWake(callback: () => void): () => void;
  /** Calls `callback` when the page is going away (reload or close). Returns an unsubscribe. */
  onUnload(callback: () => void): () => void;
  /** Calls `callback` when the tray's "Sync Now" is chosen. Returns an unsubscribe. */
  onSyncNow(callback: () => void): () => void;
  log(message: string): void;
}

export interface Desktop {
  transport: VsCodeBridgeTransport;
  host: InsightsHost;
  /** The active profile's session, or null when none is open. */
  currentSession(): Session | null;
  /**
   * Resolves when the saved profiles are read and the active one is opened. It
   * also resolves when that failed: the failure is logged and every UI call then
   * rejects with its message.
   */
  ready: Promise<void>;
  dispose(): Promise<void>;
}

interface Runtime {
  store: ProfileStore;
  manager: SessionManager;
  hostMap: HandlerMap;
}

export function createDesktop(env: DesktopEnv): Desktop {
  const { invoke } = env;
  let runtime: Runtime | null = null;
  let startFailure: unknown = null;

  const loopback = new Loopback((request) => dispatch(request));
  const sessionManager = (): SessionManager | null => runtime?.manager ?? null;

  let trayState: TrayState = { kind: "none" };
  const pushTray = (): void => {
    const text = formatTrayStatus(trayState, Date.now());
    void invoke("tray_set_status", { text }).catch(() => undefined);
  };

  const refreshTray = async (): Promise<void> => {
    const session = sessionManager()?.current ?? null;
    if (session === null) {
      trayState = { kind: "none" };
    } else {
      try {
        const payload = await session.getDashboard();
        trayState = { kind: "idle", lastSyncAt: payload.sync_status.last_sync_at ?? null };
      } catch {
        trayState = { kind: "idle", lastSyncAt: null };
      }
    }
    pushTray();
  };

  const onSyncEvent = (event: SyncEvent): void => {
    loopback.postEvent({ type: "sync", state: event.state, message: event.message });
    if (event.state === "started" || event.state === "progress") {
      trayState = { kind: "syncing", done: event.done, total: event.total };
      pushTray();
    } else {
      void refreshTray();
    }
  };

  const cleanups: (() => void)[] = [];

  const ready = (async () => {
    const store = await ProfileStore.load(invoke, new TauriSecretStore(invoke));
    const info = await call<AppInfo>(invoke, "app_info");
    const manager = new SessionManager(store, async (profile): Promise<Session> => {
      const token = await store.token(profile.id);
      const writeToken = await store.writeToken(profile.id);
      if (profile.kind === "remote") return new RemoteSession(profile, token, env.fetch);
      return LocalSession.create({
        profile,
        token,
        writeToken,
        driver: await TauriSqlDriver.open(invoke, profile.id),
        ruleFiles: new TauriRuleFileStore(invoke, profile.id, info.dataDir),
        templateRules: new TauriTemplateRuleFileStore(invoke),
        version: info.version,
        fetch: env.fetch,
        log: env.log,
      });
    });
    const hostMap = withApiErrors(
      createHostHandlers({
        store,
        manager,
        fetch: env.fetch,
        saveTextFile: (fileName, text) => call<boolean>(invoke, "save_text_file", { fileName, text }),
        openExternal: env.openExternal,
      }),
    );
    runtime = { store, manager, hostMap };
    cleanups.push(
      manager.onEvent.on(onSyncEvent),
      manager.onDidChange.on(() => {
        loopback.postEvent({ type: "profile" });
        void refreshTray();
      }),
    );
    await manager.start();
  })().catch((error: unknown) => {
    startFailure = error;
    env.log(`Start failed: ${error instanceof Error ? error.message : String(error)}`);
  });

  async function dispatch(request: InsightsRpcRequest): Promise<InsightsRpcResponse> {
    await ready;
    if (runtime === null) {
      const message = startFailure instanceof Error ? startFailure.message : "The app could not start.";
      const handlers: HandlerMap = { ...bridgeHandlers(failingHandlers(message, 503)) };
      for (const name of HOST_METHOD_NAMES) {
        handlers[`host.${name}`] = () => Promise.reject(new ApiError(message, 503));
      }
      return handleRpcRequest(handlers, request);
    }
    const handlers: HandlerMap = {
      ...bridgeHandlers(runtime.manager.current?.handlers ?? failingHandlers(NO_PROFILE_MESSAGE, 409)),
    };
    for (const [name, handler] of Object.entries(runtime.hostMap)) handlers[`host.${name}`] = handler;
    return handleRpcRequest(handlers, request);
  }

  const host = createBridgeHost(loopback.transport.rpc, { kind: "desktop", saveTextFile: true, openExternal: true });

  const trayTimer = setInterval(() => {
    if (trayState.kind === "idle") pushTray();
  }, TRAY_REFRESH_MS);

  const desktop: Desktop = {
    transport: loopback.transport,
    host,
    currentSession: () => sessionManager()?.current ?? null,
    ready,
    dispose: async () => {
      clearInterval(trayTimer);
      for (const cleanup of cleanups.splice(0)) cleanup();
      loopback.transport.dispose();
      await runtime?.manager.dispose();
    },
  };

  cleanups.push(
    // A reload cannot await this; Rust also closes a database that is opened again.
    env.onUnload(() => void desktop.dispose()),
    env.onWake(() => sessionManager()?.current?.onWindowFocus()),
    env.onSyncNow(() => {
      const session = sessionManager()?.current;
      void session?.sync().catch((error: unknown) => {
        env.log(`Sync failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }),
  );

  return desktop;
}
