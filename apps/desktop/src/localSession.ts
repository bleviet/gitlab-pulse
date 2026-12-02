/**
 * A Local profile at run time: a `InsightsEngine` over the profile's own SQLite
 * database and rules directory, plus background sync. The desktop app has one
 * window, so unlike the VS Code host there is no cross-window lock: this
 * session owns the scheduler.
 */

import { InsightsEngine, createLocalHandlers } from "@insights-for-gitlab/core";
import type {
  DashboardPayload,
  GitLabUser,
  HttpFetcher,
  InsightsEvent,
  RuleFileStore,
  SqlDriver,
  TransportHandlers,
} from "@insights-for-gitlab/core";

import { Emitter } from "./emitter";
import type { Session, SyncEvent } from "./session";
import { ApiError } from "./shared";
import type { Profile } from "./shared";

export const DEFAULT_SYNC_INTERVAL_MINUTES = 5;
/** On start, sync only when the last sync is older than this. */
export const STARTUP_MIN_AGE_MS = 2 * 60_000;
/** On window focus, sync only when the last sync is older than this. */
export const FOCUS_MIN_AGE_MS = 10 * 60_000;
const RECONCILE_INTERVAL_MS = 24 * 3_600_000;
/** `dispose` waits at most this long for a sync that is still writing. */
const DISPOSE_WAIT_MS = 10_000;

export interface ClosableDriver extends SqlDriver {
  close(): Promise<void>;
}

export interface LocalSessionOptions {
  profile: Profile;
  /** The read PAT; without one the profile shows stored data but never syncs. */
  token: string | null;
  /** The write PAT for issue edits; null uses the read token for edits too. The engine never sees it. */
  writeToken: string | null;
  driver: ClosableDriver;
  ruleFiles: RuleFileStore;
  /** The shipped template rules. */
  templateRules: RuleFileStore;
  version: string;
  fetch: HttpFetcher;
  log: (message: string) => void;
}

export class LocalSession implements Session {
  readonly kind = "local";
  readonly handlers: TransportHandlers;

  private readonly events = new Emitter<SyncEvent>();
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private user: Promise<GitLabUser | null> | null = null;
  private disposed = false;
  /** Aborts the syncs this session started when it is disposed. */
  private readonly abort = new AbortController();
  /** Settles when the sync run in progress ends; null between runs. */
  private running: { done: Promise<void>; finish: () => void } | null = null;
  private readonly unsubscribeEngine: () => void;

  private constructor(
    readonly profile: Profile,
    private readonly engine: InsightsEngine,
    private readonly driver: ClosableDriver,
    private readonly token: string | null,
    writeToken: string | null,
    private readonly log: (message: string) => void,
  ) {
    this.handlers = createLocalHandlers(engine, { token, writeToken });
    this.unsubscribeEngine = engine.subscribe((event) => this.forward(event));
  }

  static async create(options: LocalSessionOptions): Promise<LocalSession> {
    const { profile, driver } = options;
    try {
      const engine = new InsightsEngine({
        driver,
        ruleFiles: options.ruleFiles,
        templateRules: options.templateRules,
        fetch: options.fetch,
        gitlab: { baseUrl: profile.gitlabUrl ?? "", token: options.token },
        projectIds: profile.projectIds ?? [],
        version: options.version,
        reconcileIntervalMs: RECONCILE_INTERVAL_MS,
      });
      await engine.init();
      const session = new LocalSession(profile, engine, driver, options.token, options.writeToken, options.log);
      void session.startBackground();
      return session;
    } catch (error) {
      await driver.close().catch(() => undefined);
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
    const summary = await this.engine.sync({
      reconcile: options.reconcile === true,
      signal: this.abort.signal,
    });
    const failed = summary.failed_projects.length;
    return (
      `Updated ${summary.updated_issues} issues in ${summary.synced_projects.length} projects` +
      (failed > 0 ? `; ${failed} failed` : "")
    );
  }

  onWindowFocus(): void {
    void this.maybeSync(FOCUS_MIN_AGE_MS);
  }

  onEvent(listener: (event: SyncEvent) => void): () => void {
    return this.events.on(listener);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.startTimer);
    this.engine.stopScheduler();
    // Syncs stop after the page they are on; closing the database under that page would fail it.
    this.abort.abort();
    const running = this.running;
    if (running !== null) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running.done,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DISPOSE_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    this.unsubscribeEngine();
    await this.driver.close();
  }

  /**
   * Starts the scheduler. The first run happens now when the data is older than
   * the startup threshold, else one interval after the last sync. An interval
   * of 0 turns the scheduler off; the startup sync still runs.
   */
  private async startBackground(): Promise<void> {
    if (this.token === null) return;
    try {
      const intervalMinutes = this.profile.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES;
      if (!(intervalMinutes > 0)) {
        await this.maybeSync(STARTUP_MIN_AGE_MS);
        return;
      }
      const intervalMs = intervalMinutes * 60_000;
      const age = await this.syncAgeMs();
      const fresh = age !== null && age < STARTUP_MIN_AGE_MS;
      this.startTimer = setTimeout(
        () => {
          if (this.disposed) return;
          this.engine.startScheduler({ intervalMs, reconcileIntervalMs: RECONCILE_INTERVAL_MS });
        },
        fresh ? Math.max(0, intervalMs - age) : 0,
      );
    } catch (error) {
      this.log(`Background sync could not start: ${errorText(error)}`);
    }
  }

  private async syncAgeMs(): Promise<number | null> {
    const at = (await this.engine.getDashboard()).sync_status.last_sync_at;
    const parsed = at ? Date.parse(at) : NaN;
    return Number.isNaN(parsed) ? null : Math.max(0, Date.now() - parsed);
  }

  private async maybeSync(minAgeMs: number): Promise<void> {
    if (this.token === null || this.disposed) return;
    try {
      const age = await this.syncAgeMs();
      if (age === null || age >= minAgeMs) await this.engine.sync({ signal: this.abort.signal });
    } catch (error) {
      this.log(`Sync failed: ${errorText(error)}`);
    }
  }

  private forward(event: InsightsEvent): void {
    if (event.type === "started") {
      let finish!: () => void;
      this.running = { done: new Promise<void>((resolve) => (finish = resolve)), finish };
      this.events.emit({ type: "sync", state: "started" });
    } else if (event.type === "progress") {
      this.events.emit({
        type: "sync",
        state: "progress",
        done: event.done_projects,
        total: event.total_projects,
      });
    } else {
      this.running?.finish();
      this.running = null;
      if (event.success) {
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
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
