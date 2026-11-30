import { describe, expect, it, vi } from "vitest";

import { checkForUpdates } from "../src/updater";
import type { UpdaterDeps } from "../src/updater";

function deps(overrides: Partial<UpdaterDeps> = {}): UpdaterDeps {
  return {
    info: { version: "1.0.0", dataDir: "/d", updater: true },
    check: vi.fn(async () => null),
    ask: vi.fn(async () => true),
    relaunch: vi.fn(async () => undefined),
    log: vi.fn(),
    ...overrides,
  };
}

describe("checkForUpdates", () => {
  it("does nothing in a build compiled without the updater", async () => {
    const d = deps({ info: { version: "1.0.0", dataDir: "/d", updater: false } });
    await checkForUpdates(d);
    expect(d.check).not.toHaveBeenCalled();
  });

  it("stays quiet when no update is available", async () => {
    const d = deps();
    await checkForUpdates(d);
    expect(d.ask).not.toHaveBeenCalled();
  });

  it("installs and restarts only after the user agrees", async () => {
    const downloadAndInstall = vi.fn(async () => undefined);
    const d = deps({ check: vi.fn(async () => ({ version: "1.1.0", downloadAndInstall })) });
    await checkForUpdates(d);
    expect(d.ask).toHaveBeenCalledWith(expect.stringContaining("1.1.0"));
    expect(downloadAndInstall).toHaveBeenCalledOnce();
    expect(d.relaunch).toHaveBeenCalledOnce();

    const declined = deps({
      check: vi.fn(async () => ({ version: "1.1.0", downloadAndInstall })),
      ask: vi.fn(async () => false),
    });
    downloadAndInstall.mockClear();
    await checkForUpdates(declined);
    expect(downloadAndInstall).not.toHaveBeenCalled();
    expect(declined.relaunch).not.toHaveBeenCalled();
  });

  it("logs a failed check instead of throwing", async () => {
    const d = deps({ check: vi.fn(async () => Promise.reject(new Error("offline"))) });
    await expect(checkForUpdates(d)).resolves.toBeUndefined();
    expect(d.log).toHaveBeenCalledWith("Update check failed: offline");
  });
});
