import { setTransport } from "./api";
import { setAssetBase } from "./assetUrl";
import { VsCodeBridgeTransport, createBridgeHost } from "./bridge";
import { setHost } from "./host";

interface VsCodeApi {
  postMessage(message: unknown): void;
}

type HostWindow = Window & { acquireVsCodeApi?: () => VsCodeApi };

/** Host to webview request to set URL query parameters (`?issue=42`), keeping the others. */
export interface InsightsNavigateMessage {
  kind: "insights-navigate";
  search: string;
}

/** `current` with every parameter of `patch` set; parameters not in `patch` stay. */
export function mergeSearch(current: string, patch: string): string {
  const merged = new URLSearchParams(current);
  for (const [key, value] of new URLSearchParams(patch)) merged.set(key, value);
  const text = merged.toString();
  return text === "" ? "" : `?${text}`;
}

function isLight(body: HTMLElement): boolean {
  return body.classList.contains("vscode-light") || body.classList.contains("vscode-high-contrast-light");
}

/**
 * Inside a VS Code webview, route data through the extension host and enable
 * the host features (profiles, branch creation). Returns false in a browser,
 * where the hosted web build keeps its HTTP transport.
 */
export function bootHost(target: HostWindow = window): boolean {
  if (typeof target.acquireVsCodeApi !== "function") return false;
  const vscode = target.acquireVsCodeApi();
  const transport = new VsCodeBridgeTransport(
    (message) => vscode.postMessage(message),
    (handler) => {
      const listener = (event: MessageEvent) => handler(event.data);
      target.addEventListener("message", listener);
      return () => target.removeEventListener("message", listener);
    },
  );
  setTransport(transport);
  setHost(createBridgeHost(transport.rpc, { kind: "vscode", createBranch: true, saveTextFile: true, openExternal: true }));

  const { document, history, location } = target;
  try {
    target.localStorage.setItem("insights_theme", isLight(document.body) ? "light" : "dark");
  } catch {
    // storage may be restricted; the host sends a theme event after load
  }
  const assetBase = document.body.dataset.insightsAssetBase;
  if (assetBase) setAssetBase(assetBase);
  const initial = document.body.dataset.insightsSearch;
  if (initial) {
    history.replaceState(null, "", `${location.pathname}${mergeSearch(location.search, initial)}${location.hash}`);
  }

  // The webview host opens every clicked <a href> in the browser from a window
  // listener and ignores defaultPrevented, so a link the app handled itself
  // (the issue drawer) would open twice. React handles clicks below document;
  // stopping handled ones here keeps them from reaching that window listener.
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented) event.stopPropagation();
  });

  target.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as Partial<InsightsNavigateMessage> | null;
    if (data?.kind !== "insights-navigate" || typeof data.search !== "string") return;
    history.pushState(
      null,
      "",
      `${location.pathname}${mergeSearch(location.search, data.search)}${location.hash}`,
    );
    target.dispatchEvent(new PopStateEvent("popstate"));
  });
  return true;
}
