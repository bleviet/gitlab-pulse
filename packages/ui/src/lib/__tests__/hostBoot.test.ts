import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpTransport } from "../transport";
import { getTransport, setTransport } from "../api";
import { VsCodeBridgeTransport } from "../bridge";
import { getHost, setHost } from "../host";
import { assetUrl, setAssetBase } from "../assetUrl";
import { bootHost, mergeSearch } from "../hostBoot";

type HostWindow = Window & { acquireVsCodeApi?: () => { postMessage(message: unknown): void } };

const hostWindow = window as HostWindow;

function message(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

describe("bootHost", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.className = "";
    delete document.body.dataset.insightsSearch;
    delete document.body.dataset.insightsAssetBase;
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    delete hostWindow.acquireVsCodeApi;
    setTransport(new HttpTransport());
    setHost(null);
    setAssetBase(import.meta.env.BASE_URL);
  });

  it("does nothing outside a VS Code webview", () => {
    expect(bootHost()).toBe(false);
    expect(getHost()).toBeNull();
    expect(getTransport()).toBeInstanceOf(HttpTransport);
  });

  it("installs the bridge transport and a host with branch creation", async () => {
    const postMessage = vi.fn();
    hostWindow.acquireVsCodeApi = () => ({ postMessage });

    expect(bootHost()).toBe(true);

    expect(getTransport()).toBeInstanceOf(VsCodeBridgeTransport);
    expect(getHost()?.kind).toBe("vscode");
    expect(getHost()?.capabilities.createBranch).toBeTypeOf("function");
    expect(getHost()?.capabilities.saveTextFile).toBeTypeOf("function");

    const pending = getTransport().fetchDashboard();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "insights-rpc", method: "fetchDashboard" }),
    );
    const id = (postMessage.mock.calls[0]?.[0] as { id: number }).id;
    message({ kind: "insights-rpc-result", id, ok: true, result: { issues: [] } });
    await expect(pending).resolves.toEqual({ issues: [] });
  });

  it("follows the VS Code theme kind", () => {
    hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
    document.body.classList.add("vscode-light");
    bootHost();
    expect(localStorage.getItem("insights_theme")).toBe("light");

    document.body.className = "vscode-dark";
    bootHost();
    expect(localStorage.getItem("insights_theme")).toBe("dark");
  });

  it("applies the initial search from the host page", () => {
    hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
    document.body.dataset.insightsSearch = "?issue=42";
    bootHost();
    expect(window.location.search).toBe("?issue=42");
  });

  it("resolves asset URLs against the webview root the extension host provides", () => {
    hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
    document.body.dataset.insightsAssetBase = "https://res.test/ext/webview";
    bootHost();
    expect(assetUrl("static/logo.svg")).toBe("https://res.test/ext/webview/static/logo.svg");
  });

  it("navigates on a insights-navigate message and notifies popstate listeners", () => {
    hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
    bootHost();
    const onPop = vi.fn();
    window.addEventListener("popstate", onPop);

    message({ kind: "insights-navigate", search: "?issue=7" });
    message({ kind: "something-else", search: "?issue=8" });

    window.removeEventListener("popstate", onPop);
    expect(window.location.search).toBe("?issue=7");
    // earlier tests booted the same window, so each of their listeners fires too
    expect(onPop).toHaveBeenCalled();
  });

  it("keeps the other query parameters when it opens an issue", () => {
    hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
    bootHost();
    window.history.replaceState(null, "", "/?view=board&f_team=Core&issue=3");

    message({ kind: "insights-navigate", search: "?issue=7" });

    const params = new URLSearchParams(window.location.search);
    expect(params.get("issue")).toBe("7");
    expect(params.get("view")).toBe("board");
    expect(params.get("f_team")).toBe("Core");
  });

  describe("link clicks", () => {
    function anchor(): HTMLAnchorElement {
      const link = document.createElement("a");
      link.href = "https://gitlab.example/issues/1";
      document.body.append(link);
      return link;
    }

    function clickReachesWindow(link: HTMLElement): boolean {
      const atWindow = vi.fn();
      window.addEventListener("click", atWindow);
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      window.removeEventListener("click", atWindow);
      return atWindow.mock.calls.length > 0;
    }

    afterEach(() => {
      document.body.replaceChildren();
    });

    // VS Code's webview host listens for clicks on the window and opens every
    // <a href> it sees in the browser, even when the app already handled it.
    it("keeps a handled click from reaching the window, where VS Code opens links", () => {
      hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
      bootHost();
      const link = anchor();
      link.addEventListener("click", (event) => event.preventDefault());

      expect(clickReachesWindow(link)).toBe(false);
    });

    it("lets an unhandled click through, so VS Code opens external links", () => {
      hostWindow.acquireVsCodeApi = () => ({ postMessage: vi.fn() });
      bootHost();

      expect(clickReachesWindow(anchor())).toBe(true);
    });
  });
});

describe("mergeSearch", () => {
  it("sets patched keys, keeps the rest, and handles empty queries", () => {
    expect(mergeSearch("?a=1&issue=2", "?issue=9")).toBe("?a=1&issue=9");
    expect(mergeSearch("", "?issue=9")).toBe("?issue=9");
    expect(mergeSearch("?a=1", "")).toBe("?a=1");
    expect(mergeSearch("", "")).toBe("");
  });
});
