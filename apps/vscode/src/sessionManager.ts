import { Emitter } from "./emitter";
import type { ProfileStore } from "./profiles";
import { UnavailableSession } from "./session";
import type { Session, SyncEvent } from "./session";
import type { Profile } from "./shared";

export type SessionFactory = (profile: Profile) => Promise<Session>;

/** Owns the active profile's session: opens, replaces, and closes it, one change at a time. */
export class SessionManager {
  /** Fires with the new session (or null) after the active session changed. */
  readonly onDidChange = new Emitter<Session | null>();
  /** Sync events of the active session. */
  readonly onEvent = new Emitter<SyncEvent>();

  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: ProfileStore,
    private readonly create: SessionFactory,
  ) {}

  get current(): Session | null {
    return this.session;
  }

  /** Opens the profile that was active when the editor last ran. */
  start(): Promise<void> {
    return this.run(() => this.open(this.store.activeId()));
  }

  /** Makes `id` the active profile (null: none). */
  switchTo(id: string | null): Promise<void> {
    return this.run(async () => {
      await this.store.setActive(id);
      await this.open(id);
    });
  }

  /** Reopens the active profile after its settings or token changed. */
  reload(): Promise<void> {
    return this.run(() => this.open(this.store.activeId()));
  }

  /** Closes the session of `id` (before its data is deleted); no-op when another profile is active. */
  release(id: string): Promise<void> {
    return this.run(async () => {
      if (this.session?.profile.id === id) await this.open(null);
    });
  }

  dispose(): Promise<void> {
    return this.run(() => this.open(null));
  }

  private run(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async open(id: string | null): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    const previous = this.session;
    this.session = null;
    await previous?.dispose();

    const profile = id === null ? null : this.store.get(id);
    if (profile !== null) {
      try {
        this.session = await this.create(profile);
      } catch (error) {
        this.session = new UnavailableSession(
          profile,
          error instanceof Error ? error.message : String(error),
        );
      }
      this.unsubscribe = this.session.onEvent((event) => this.onEvent.emit(event));
    }
    this.onDidChange.emit(this.session);
  }
}
