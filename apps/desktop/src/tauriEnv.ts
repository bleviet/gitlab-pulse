/** The real Tauri bindings for `createDesktop`. Only `main.tsx` imports this file. */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { fetch } from "@tauri-apps/plugin-http";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";

import { createDesktop } from "./boot";
import type { AppInfo, Desktop, DesktopEnv } from "./boot";
import { installExternalLinks } from "./externalLinks";
import { call } from "./invoke";
import { setHost, setTransport } from "./shared";
import { checkForUpdates } from "./updater";

/** Run `callback` for a Tauri event; the listener is removed by the returned function. */
function onEvent(name: string, callback: () => void): () => void {
  const unlisten = listen(name, callback);
  return () => void unlisten.then((stop) => stop());
}

export function tauriEnv(): DesktopEnv {
  return {
    invoke,
    fetch: (url, init) => fetch(url, init),
    openExternal: (url) => openUrl(url),
    onWake: (callback) => {
      const onVisible = (): void => {
        if (document.visibilityState === "visible") callback();
      };
      window.addEventListener("focus", callback);
      document.addEventListener("visibilitychange", onVisible);
      return () => {
        window.removeEventListener("focus", callback);
        document.removeEventListener("visibilitychange", onVisible);
      };
    },
    onUnload: (callback) => {
      window.addEventListener("pagehide", callback);
      return () => window.removeEventListener("pagehide", callback);
    },
    onSyncNow: (callback) => onEvent("insights://sync-now", callback),
    log: (message) => console.warn(`[insights-for-gitlab] ${message}`),
  };
}

/**
 * Installs the in-process engine as the UI's transport and host, then starts
 * the update check, and sends clicks on external links to the system browser.
 * Call before rendering `App`.
 */
export function bootDesktop(): Desktop {
  const env = tauriEnv();
  const desktop = createDesktop(env);
  setTransport(desktop.transport);
  setHost(desktop.host);
  installExternalLinks(document, { open: openUrl, log: env.log });
  void call<AppInfo>(invoke, "app_info").then((info) =>
    checkForUpdates({
      info,
      check,
      ask: (message) => ask(message, { title: "Insights for GitLab", kind: "info" }),
      relaunch,
      log: env.log,
    }),
  );
  return desktop;
}
