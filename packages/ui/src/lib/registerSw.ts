/** Registers the app-shell service worker in the hosted web build only. */

export interface SwEnv {
  /** Vite mode: `production` for the hosted build, `demo`, `vscode`, and `desktop` for the others. */
  mode: string;
  prod: boolean;
  protocol: string;
  hostname: string;
  hasServiceWorker: boolean;
  inVsCodeWebview: boolean;
  /** The Tauri desktop shell, which serves the app from `tauri://localhost` or `http://tauri.localhost`. */
  inTauri: boolean;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The hosted build on https (or plain http on localhost), outside the demo, the
 * VS Code webview, and the desktop shell. `tauri://localhost` has a localhost
 * hostname but is not a web origin to install a worker for.
 */
export function shouldRegisterServiceWorker(env: SwEnv): boolean {
  if (!env.prod || env.mode === "demo" || env.mode === "vscode" || env.mode === "desktop") return false;
  if (env.inVsCodeWebview || env.inTauri || !env.hasServiceWorker) return false;
  return env.protocol === "https:" || (env.protocol === "http:" && LOCAL_HOSTS.has(env.hostname));
}

/** Registers `sw.js` after the page loads, so it never competes with the first render. */
export function registerServiceWorker(target: Window = window): void {
  const env: SwEnv = {
    mode: import.meta.env.MODE,
    prod: import.meta.env.PROD,
    protocol: target.location.protocol,
    hostname: target.location.hostname,
    hasServiceWorker: "serviceWorker" in target.navigator,
    inVsCodeWebview: typeof (target as Window & { acquireVsCodeApi?: unknown }).acquireVsCodeApi === "function",
    inTauri: "__TAURI_INTERNALS__" in target,
  };
  if (!shouldRegisterServiceWorker(env)) return;
  const base = import.meta.env.BASE_URL;
  target.addEventListener("load", () => {
    target.navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((error: unknown) => {
      console.warn("Service worker registration failed", error);
    });
  });
}
