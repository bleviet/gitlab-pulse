import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LOCK_STALE_MS, SchedulerLock } from "../src/lock";
import { tempDir } from "./helpers";

let dir: ReturnType<typeof tempDir>;
let file: string;
let clock: number;

const lockFor = (owner: string): SchedulerLock =>
  new SchedulerLock(file, () => clock, owner);

beforeEach(() => {
  dir = tempDir("insights-vscode-lock-");
  file = join(dir.path, "profiles", "p", "scheduler.lock");
  clock = 1_000_000;
});

afterEach(() => dir.remove());

describe("scheduler lock", () => {
  it("the first window gets the lock, the second does not", async () => {
    const a = lockFor("a");
    const b = lockFor("b");
    expect(await a.refresh()).toBe(true);
    expect(await b.refresh()).toBe(false);
    expect(a.isOwner).toBe(true);
    expect(b.isOwner).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ owner: "a", heartbeat: clock });
  });

  it("the owner's heartbeat keeps the lock fresh past the stale limit", async () => {
    const a = lockFor("a");
    const b = lockFor("b");
    await a.refresh();

    for (let i = 0; i < 6; i += 1) {
      clock += LOCK_STALE_MS / 2;
      expect(await a.refresh()).toBe(true);
      expect(await b.refresh()).toBe(false);
    }
  });

  it("another window takes over after two minutes without a heartbeat", async () => {
    const a = lockFor("a");
    const b = lockFor("b");
    await a.refresh();

    clock += LOCK_STALE_MS;
    expect(await b.refresh()).toBe(false);
    clock += 1;
    expect(await b.refresh()).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).owner).toBe("b");

    expect(await a.refresh()).toBe(false);
    expect(a.isOwner).toBe(false);
  });

  it("treats a damaged lock file as stale", async () => {
    await lockFor("a").refresh();
    writeFileSync(file, "{ not json");
    expect(await lockFor("b").refresh()).toBe(true);
  });

  it("release frees the lock for the next window, and only for its owner", async () => {
    const a = lockFor("a");
    const b = lockFor("b");
    await a.refresh();

    await b.release();
    expect(JSON.parse(readFileSync(file, "utf8")).owner).toBe("a");

    await a.release();
    expect(a.isOwner).toBe(false);
    expect(await b.refresh()).toBe(true);
  });

  it("gives the lock up when a stale takeover by another window overwrote it", async () => {
    const a = lockFor("a");
    await a.refresh();
    writeFileSync(file, JSON.stringify({ owner: "b", heartbeat: clock }));
    expect(await a.refresh()).toBe(false);
  });
});
