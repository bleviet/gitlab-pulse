/**
 * A Local profile at run time: a `InsightsEngine` over the profile's own
 * `insights.db` and rules directory, plus background sync. Several windows may
 * have the same profile open; only the one holding the profile's lock runs the
 * scheduler, the others read the shared database and reload when it changes.
 */

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { InsightsEngine, createLocalHandlers, createMcpHandler } from "@insights-for-gitlab/core";
import type {
  DashboardPayload,
  GitLabUser,
  HttpFetcher,
  McpHandler,
  InsightsEvent,
  SqlDriver,
  TransportHandlers,
} from "@insights-for-gitlab/core";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { Emitter } from "./emitter";
import { SchedulerLock } from "./lock";
import type { ProfilePaths } from "./profiles";
import type { Session, SyncEvent } from "./session";
import { ApiError } from "./shared";
import type { Profile } from "./shared";

export const DEFAULT_SYNC_INTERVAL_MINUTES = 5;
/** On activation, sync only when the last sync is older than this. */
export const ACTIVATION_MIN_AGE_MS = 2 * 60_000;
/** On window focus, sync only when the last sync is older than this. */
export const FOCUS_MIN_AGE_MS = 10 * 60_000;
/** Lock heartbeat, and the poll that notices another window's sync. */
export const MAINTENANCE_MS = 30_000;
const RECONCILE_INTERVAL_MS = 24 * 3_600_000;
const BUSY_TIMEOUT_MS = 5_000;

export interface ClosableDriver extends SqlDriver {
  close(): void;
}

/** `node:sqlite` is missing: the editor's Node is older than 22.13 (or the build lacks SQLite). */
export class NodeSqliteUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      "Local profiles need node:sqlite, which this editor's Node.js does not provide " +
        "(Node 22.13 or later is required; VS Code 1.101 or later has it). " +
        "Remote profiles still work. " +
        `Details: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "NodeSqliteUnavailableError";
  }
}

/**
 * Opens the profile database through core's `NodeSqliteDriver`. The driver is
 * imported on demand so an editor without `node:sqlite` still activates. WAL
 * and a busy timeout let several windows share the file: readers do not block
 * the writer, and a writer waits for another's short transaction.
 */
export async function openNodeSqlite(path: string): Promise<ClosableDriver> {
  let NodeSqliteDriver: typeof import("@insights-for-gitlab/core/drivers/node-sqlite").NodeSqliteDriver;
  try {
    ({ NodeSqliteDriver } = await import("@insights-for-gitlab/core/drivers/node-sqlite"));
  } catch (error) {
    throw new NodeSqliteUnavailableError(error);
  }
  await mkdir(dirname(path), { recursive: true });
  const driver = new NodeSqliteDriver(path);
  try {
    await driver.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL;`);
  } catch (error) {
    driver.close();
    throw error;
  }
  return driver;
}

export interface LocalSessionOptions {
  profile: Profile;
  /** The read PAT; without one the profile shows stored data but never syncs. */
  token: string | null;
  /** The write PAT for issue edits; null uses the read token for edits too. The engine never sees it. */
  writeToken: string | null;
  paths: ProfilePaths;
  /** Directory holding the shipped template rules (`default.yaml`). */
  templateDir: string;
  version: string;
  fetch: HttpFetcher;
  log: (message: string) => void;
  openDriver?: (path: string) => Promise<ClosableDriver>;
  lock?: SchedulerLock;
}

export class LocalSession implements Session {
  readonly kind = "local";
  readonly handlers: TransportHandlers;
  /** The read-only MCP server over this profile's data; `McpProvider` serves it over HTTP. */
  readonly mcp: McpHandler;

  private readonly events = new Emitter<SyncEvent>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private user: Promise<GitLabUser | null> | null = null;
  private seenGeneratedAt: string | null = null;
  private disposed = false;
  private readonly unsubscribeEngine: () => void;

  private constructor(
    readonly profile: Profile,
    private readonly engine: InsightsEngine,
    private readonly driver: ClosableDriver,
    private readonly lock: SchedulerLock,
    private readonly token: string | null,
    writeToken: string | null,
    private readonly log: (message: string) => void,
    version: string,
  ) {
    this.handlers = createLocalHandlers(engine, { token, writeToken });
    this.mcp = createMcpHandler(engine, { version });
    this.unsubscribeEngine = engine.subscribe((event) => this.forward(event));
  }

  static async create(options: LocalSessionOptions): Promise<LocalSession> {
    const { profile, paths } = options;
    const driver = await (options.openDriver ?? openNodeSqlite)(paths.db);
    try {
      const engine = new InsightsEngine({
        driver,
        ruleFiles: new NodeRuleFileStore(paths.rules),
        templateRules: new NodeRuleFileStore(options.templateDir),
        fetch: options.fetch,
        gitlab: { baseUrl: profile.gitlabUrl ?? "", token: options.token },
        projectIds: profile.projectIds ?? [],
        version: options.version,
        reconcileIntervalMs: RECONCILE_INTERVAL_MS,
      });
      await engine.init();
      const session = new LocalSession(
        profile,
        engine,
        driver,
        options.lock ?? new SchedulerLock(paths.lock),
        options.token,
        options.writeToken,
        options.log,
        options.version,
      );
      void session.startBackground();
      return session;
    } catch (error) {
      driver.close();
      throw error;
    }
  }

  getDashboard(): Promise<DashboardPayload> {
    return this.handlers.fetchDashboard();
  }

  currentUser(): Promise<GitLabUser | null> {
    if (this.token === null) return Promise.resolve(null);
    this.user ??= this.engine
      .gitlabClient()
      .getCurrentUser()
      .catch(() => {
        this.user = null;
        return null;
      });
    return this.user;
  }

  async sync(options: { reconcile?: boolean } = {}): Promise<string> {
    if (this.token === null) {
      throw new ApiError("This profile has no GitLab token. Configure the connection first.", 401);
    }
    const summary = await this.engine.sync({ reconcile: options.reconcile === true });
    const failed = summary.failed_projects.length;
    return (
      `Updated ${summary.updated_issues} issues in ${summary.synced_projects.length} projects` +
      (failed > 0 ? `; ${failed} failed` : "")
    );
  }

  onWindowFocus(): void {
    void (this.lock.isOwner ? this.maybeSync(FOCUS_MIN_AGE_MS) : this.checkExternalChange());
  }

  onEvent(listener: (event: SyncEvent) => void): () => void {
    return this.events.on(listener);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.timers.clear();
    this.unsubscribeEngine();
    this.engine.stopScheduler();
    await this.lock.release().catch(() => undefined);
    this.driver.close();
  }

  private async startBackground(): Promise<void> {
    try {
      if (this.token !== null && (await this.lock.refresh())) await this.startOwnership();
      else await this.checkExternalChange();
    } catch (error) {
      this.log(`Background sync could not start: ${errorText(error)}`);
    }
    if (this.disposed) return;
    this.timers.add(setInterval(() => void this.maintain(), MAINTENANCE_MS));
  }

  /** The lock holder beats its heartbeat; the others take over a stale lock or follow the owner's writes. */
  private async maintain(): Promise<void> {
    try {
      if (this.token === null) {
        await this.checkExternalChange();
        return;
      }
      const wasOwner = this.lock.isOwner;
      const owns = await this.lock.refresh();
      if (owns && !wasOwner) await this.startOwnership();
      else if (!owns && wasOwner) this.engine.stopScheduler();
      if (!owns) await this.checkExternalChange();
    } catch (error) {
      this.log(`Sync maintenance failed: ${errorText(error)}`);
    }
  }

  /**
   * Starts the scheduler when this window owns the lock. The first run happens
   * now when the data is older than the activation threshold, else one
   * interval after the last sync.
   */
  private async startOwnership(): Promise<void> {
    const intervalMinutes = this.profile.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES;
    if (!(intervalMinutes > 0)) {
      await this.maybeSync(ACTIVATION_MIN_AGE_MS);
      return;
    }
    const intervalMs = intervalMinutes * 60_000;
    const age = await this.syncAgeMs();
    const fresh = age !== null && age < ACTIVATION_MIN_AGE_MS;
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        if (!this.disposed && this.lock.isOwner) {
          this.engine.startScheduler({ intervalMs, reconcileIntervalMs: RECONCILE_INTERVAL_MS });
        }
      },
      fresh ? Math.max(0, intervalMs - age) : 0,
    );
    this.timers.add(timer);
  }

  private async syncAgeMs(): Promise<number | null> {
    const at = (await this.engine.getDashboard()).sync_status.last_sync_at;
    const parsed = at ? Date.parse(at) : NaN;
    return Number.isNaN(parsed) ? null : Math.max(0, Date.now() - parsed);
  }

  private async maybeSync(minAgeMs: number): Promise<void> {
    if (this.token === null || !this.lock.isOwner) return;
    try {
      const age = await this.syncAgeMs();
      if (age === null || age >= minAgeMs) await this.engine.sync();
    } catch (error) {
      this.log(`Sync failed: ${errorText(error)}`);
    }
  }

  /** Another window wrote to the database: its rebuilt payload has a new `generated_at`. */
  private async checkExternalChange(): Promise<void> {
    const generatedAt = (await this.engine.getDashboard()).generated_at;
    if (this.seenGeneratedAt !== null && generatedAt !== this.seenGeneratedAt) {
      this.events.emit({ type: "sync", state: "completed" });
    }
    this.seenGeneratedAt = generatedAt;
  }

  private forward(event: InsightsEvent): void {
    if (event.type === "started") {
      this.events.emit({ type: "sync", state: "started" });
    } else if (event.type === "progress") {
      this.events.emit({
        type: "sync",
        state: "progress",
        done: event.done_projects,
        total: event.total_projects,
      });
    } else if (event.success) {
      this.events.emit({ type: "sync", state: "completed" });
    } else {
      const first = event.summary.failed_projects[0];
      this.events.emit({
        type: "sync",
        state: "failed",
        message: first ? `Project ${first.project_id}: ${first.error}` : "Sync failed",
      });
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
