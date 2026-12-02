import { describe, expect, it } from "vitest";

import { shouldRegisterServiceWorker, type SwEnv } from "../registerSw";

const hosted: SwEnv = {
  mode: "production",
  prod: true,
  protocol: "https:",
  hostname: "insights.example.com",
  hasServiceWorker: true,
  inVsCodeWebview: false,
  inTauri: false,
};

describe("shouldRegisterServiceWorker", () => {
  it("registers in the hosted build over https", () => {
    expect(shouldRegisterServiceWorker(hosted)).toBe(true);
  });

  it("registers on localhost over plain http", () => {
    for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(shouldRegisterServiceWorker({ ...hosted, protocol: "http:", hostname })).toBe(true);
    }
  });

  it("does not register on a localhost host of another scheme such as tauri://localhost", () => {
    for (const protocol of ["tauri:", "http-like:", "file:"]) {
      expect(shouldRegisterServiceWorker({ ...hosted, protocol, hostname: "localhost" })).toBe(false);
    }
  });

  it("does not register over http on other hosts", () => {
    expect(shouldRegisterServiceWorker({ ...hosted, protocol: "http:" })).toBe(false);
  });

  it("does not register in demo mode, the VS Code build, or the desktop build", () => {
    expect(shouldRegisterServiceWorker({ ...hosted, mode: "demo" })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...hosted, mode: "vscode" })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...hosted, mode: "desktop" })).toBe(false);
  });

  it("does not register inside the Tauri shell, even over http://tauri.localhost", () => {
    expect(
      shouldRegisterServiceWorker({ ...hosted, inTauri: true, protocol: "http:", hostname: "tauri.localhost" }),
    ).toBe(false);
    expect(shouldRegisterServiceWorker({ ...hosted, inTauri: true, protocol: "http:", hostname: "localhost" })).toBe(
      false,
    );
  });

  it("does not register inside a VS Code webview", () => {
    expect(shouldRegisterServiceWorker({ ...hosted, inVsCodeWebview: true })).toBe(false);
  });

  it("does not register in development or without browser support", () => {
    expect(shouldRegisterServiceWorker({ ...hosted, prod: false })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...hosted, hasServiceWorker: false })).toBe(false);
  });
});
