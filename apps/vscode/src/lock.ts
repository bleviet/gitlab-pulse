/**
 * Single-writer ownership of a profile's auto-sync scheduler across VS Code
 * windows. Every window has its own extension host, so each would otherwise
 * poll GitLab and write the same `insights.db`. The lock file holds the owner id
 * and a heartbeat time; a lock without a heartbeat for `staleMs` is taken over.
 *
 * Takeover is not an atomic compare-and-swap: two windows that find a stale
 * lock in the same instant can both write it and both believe they own it
 * until their next `refresh()`, which re-reads the file and gives it up. Sync
 * is idempotent and SQLite serializes writers, so this window is harmless.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const LOCK_STALE_MS = 2 * 60_000;

interface LockContent {
  owner: string;
  heartbeat: number;
}

function parse(text: string): LockContent | null {
  try {
    const value = JSON.parse(text) as Partial<LockContent> | null;
    if (typeof value?.owner === "string" && typeof value.heartbeat === "number") {
      return { owner: value.owner, heartbeat: value.heartbeat };
    }
  } catch {
    // a damaged lock counts as stale
  }
  return null;
}

export class SchedulerLock {
  private held = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    readonly owner: string = randomUUID(),
    private readonly staleMs: number = LOCK_STALE_MS,
  ) {}

  get isOwner(): boolean {
    return this.held;
  }

  /**
   * Takes the lock when it is free or stale, or refreshes the heartbeat when
   * this window already holds it. Returns whether this window owns it now.
   */
  async refresh(): Promise<boolean> {
    this.held = await this.tryHold();
    return this.held;
  }

  /** Gives the lock up if this window holds it. */
  async release(): Promise<void> {
    if (!this.held) return;
    this.held = false;
    const current = await this.read();
    if (current?.owner === this.owner) await rm(this.file, { force: true });
  }

  private async tryHold(): Promise<boolean> {
    const text = await readFile(this.file, "utf8").catch(() => null);
    if (text === null) return this.create();
    const current = parse(text);
    const ours = current?.owner === this.owner;
    const stale = current === null || this.now() - current.heartbeat > this.staleMs;
    if (!ours && !stale) return false;
    await this.replace();
    return (await this.read())?.owner === this.owner;
  }

  /** Exclusive create: the loser of a race on a free lock gets EEXIST. */
  private async create(): Promise<boolean> {
    await mkdir(dirname(this.file), { recursive: true });
    try {
      await writeFile(this.file, this.content(), { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  private async replace(): Promise<void> {
    const tmp = `${this.file}.${this.owner}.tmp`;
    await writeFile(tmp, this.content(), "utf8");
    await rename(tmp, this.file);
  }

  private async read(): Promise<LockContent | null> {
    const text = await readFile(this.file, "utf8").catch(() => null);
    return text === null ? null : parse(text);
  }

  private content(): string {
    return JSON.stringify({ owner: this.owner, heartbeat: this.now() });
  }
}
