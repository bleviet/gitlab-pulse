import { HostError, TRANSPORT_METHOD_NAMES } from "@insights-for-gitlab/core";
import type { DashboardPayload, GitLabUser, TransportHandlers } from "@insights-for-gitlab/core";

import type { Profile } from "./shared";

export interface SyncEvent {
  type: "sync";
  state: "started" | "progress" | "completed" | "failed";
  message?: string;
  /** Projects finished and total, while a Local sync runs. */
  done?: number;
  total?: number;
}

/** The runtime of the active profile: its bridge handlers plus what the shell needs. */
export interface Session {
  readonly profile: Profile;
  readonly kind: "local" | "remote" | "unavailable";
  readonly handlers: TransportHandlers;
  getDashboard(): Promise<DashboardPayload>;
  /** The GitLab user behind the profile's token, or null when unknown. */
  currentUser(): Promise<GitLabUser | null>;
  /** Runs a sync now and returns a one-line result; rejects when the profile cannot sync. */
  sync(options?: { reconcile?: boolean }): Promise<string>;
  /** The window gained focus or became visible. */
  onWindowFocus(): void;
  onEvent(listener: (event: SyncEvent) => void): () => void;
  dispose(): Promise<void>;
}

/** Handlers that answer every data call with the same error. */
export function failingHandlers(message: string, status: number): TransportHandlers {
  const fail = (): Promise<never> => Promise.reject(new HostError(status, message));
  return Object.fromEntries(TRANSPORT_METHOD_NAMES.map((method) => [method, fail])) as unknown as TransportHandlers;
}

/** A profile that cannot run, for example a Local profile whose database cannot be opened. */
export class UnavailableSession implements Session {
  readonly kind = "unavailable";
  readonly handlers: TransportHandlers;

  constructor(
    readonly profile: Profile,
    readonly reason: string,
  ) {
    this.handlers = failingHandlers(reason, 503);
  }

  getDashboard(): Promise<DashboardPayload> {
    return Promise.reject(new HostError(503, this.reason));
  }

  async currentUser(): Promise<GitLabUser | null> {
    return null;
  }

  sync(): Promise<string> {
    return Promise.reject(new HostError(503, this.reason));
  }

  onWindowFocus(): void {}

  onEvent(): () => void {
    return () => undefined;
  }

  async dispose(): Promise<void> {}
}
