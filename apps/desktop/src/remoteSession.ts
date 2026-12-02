import { createRemoteHandlers } from "@insights-for-gitlab/core";
import type { DashboardPayload, GitLabUser, HttpFetcher, TransportHandlers } from "@insights-for-gitlab/core";

import { Emitter } from "./emitter";
import type { Session, SyncEvent } from "./session";
import { ApiError } from "./shared";
import type { Profile } from "./shared";

/** How often an open dashboard re-reads a server. */
export const REMOTE_REFRESH_MS = 5 * 60_000;
/** Window focus refetches the server at most this often. */
export const REMOTE_FOCUS_MIN_MS = 60_000;

/**
 * A Remote profile: the handlers forward to the server with the host's `fetch`
 * (plugin-http), which keeps the admin session cookie in the Rust client.
 * `createRemoteHandlers` checks `/api/health` `api_version` before the first call.
 */
export class RemoteSession implements Session {
  readonly kind = "remote";
  readonly handlers: TransportHandlers;
  private lastRefreshAt = Date.now();
  private readonly events = new Emitter<SyncEvent>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    readonly profile: Profile,
    private readonly token: string | null,
    fetcher: HttpFetcher,
  ) {
    if (profile.serverUrl === undefined) throw new ApiError("The profile has no server URL.", 422);
    this.handlers = createRemoteHandlers({ baseUrl: profile.serverUrl, fetch: fetcher, token });
    this.timer = setInterval(() => this.refresh(), REMOTE_REFRESH_MS);
  }

  getDashboard(): Promise<DashboardPayload> {
    return this.handlers.fetchDashboard();
  }

  async currentUser(): Promise<GitLabUser | null> {
    if (this.token === null) return null;
    try {
      return await this.handlers.fetchGitLabUser(this.token);
    } catch {
      return null;
    }
  }

  async sync(): Promise<string> {
    throw new ApiError("A Remote profile is synced by its server; there is nothing to sync here.", 409);
  }

  onWindowFocus(): void {
    if (Date.now() - this.lastRefreshAt >= REMOTE_FOCUS_MIN_MS) this.refresh();
  }

  private refresh(): void {
    this.lastRefreshAt = Date.now();
    this.events.emit({ type: "sync", state: "completed" });
  }

  onEvent(listener: (event: SyncEvent) => void): () => void {
    return this.events.on(listener);
  }

  async dispose(): Promise<void> {
    clearInterval(this.timer);
  }
}
