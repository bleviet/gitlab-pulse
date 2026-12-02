/**
 * Saved connections. The profile list and the active profile id live in
 * `globalState`, PATs in `SecretStorage` (never in `globalState`), and each
 * Local profile's data in its own directory, `profiles/<id>/{insights.db,rules/}`
 * under the extension's global storage (Instance Model).
 */

import { rm } from "node:fs/promises";
import { join } from "node:path";

import { checks } from "@insights-for-gitlab/core";

import { ApiError } from "./shared";
import type { Profile } from "./shared";

const PROFILES_KEY = "insightsForGitLab.profiles";
const ACTIVE_KEY = "insightsForGitLab.activeProfile";
const SECRET_PREFIX = "insightsForGitLab.token.";
const WRITE_SECRET_PREFIX = "insightsForGitLab.writeToken.";
/** Profile ids come from the webview and become directory names. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The part of `vscode.Memento` used here. */
export interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** The part of `vscode.SecretStorage` used here. */
export interface SecretVault {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface ProfilePaths {
  dir: string;
  db: string;
  rules: string;
  lock: string;
}

function invalid(message: string): ApiError {
  return new ApiError(message, 422);
}

/** Checks the fields the webview sent and keeps only the known ones. */
export function sanitizeProfile(input: Profile): Profile {
  if (typeof input.id !== "string" || !ID_PATTERN.test(input.id)) {
    throw invalid("The profile id is invalid.");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name === "") throw invalid("The profile needs a name.");
  if (input.kind === "remote") {
    return { id: input.id, name, kind: "remote", serverUrl: checks.httpUrl(input.serverUrl, "The server URL") };
  }
  if (input.kind !== "local") throw invalid("The profile kind must be local or remote.");
  const projectIds = input.projectIds ?? [];
  if (!projectIds.every((id) => Number.isInteger(id) && id > 0)) {
    throw invalid("Project ids must be positive integers.");
  }
  const interval = input.syncIntervalMinutes;
  if (interval !== undefined && !(Number.isFinite(interval) && interval >= 0)) {
    throw invalid("The sync interval must be a number of minutes, 0 or more.");
  }
  return {
    id: input.id,
    name,
    kind: "local",
    gitlabUrl: checks.httpUrl(input.gitlabUrl, "The GitLab URL"),
    projectIds: [...projectIds],
    ...(interval === undefined ? {} : { syncIntervalMinutes: interval }),
  };
}

export class ProfileStore {
  /**
   * @param storageRoot The extension's global storage directory.
   */
  constructor(
    private readonly state: StateStore,
    private readonly secrets: SecretVault,
    private readonly storageRoot: string,
  ) {}

  list(): Profile[] {
    return this.state.get<Profile[]>(PROFILES_KEY) ?? [];
  }

  get(id: string): Profile | null {
    return this.list().find((p) => p.id === id) ?? null;
  }

  /** Where a profile keeps its data; the id is validated because it names a directory. */
  paths(id: string): ProfilePaths {
    if (!ID_PATTERN.test(id)) throw invalid("The profile id is invalid.");
    const dir = join(this.storageRoot, "profiles", id);
    return {
      dir,
      db: join(dir, "insights.db"),
      rules: join(dir, "rules"),
      lock: join(dir, "scheduler.lock"),
    };
  }

  /**
   * Whether saving `profile` would replace the GitLab instance behind a Local
   * profile (another URL, or a switch to Remote). Its stored issues and rules
   * belong to the old instance, so `save` deletes them.
   */
  changesInstance(profile: Profile): boolean {
    const clean = sanitizeProfile(profile);
    const previous = this.get(clean.id);
    return previous?.kind === "local" && (clean.kind !== "local" || clean.gitlabUrl !== previous.gitlabUrl);
  }

  /**
   * Adds or replaces a profile. A given token is stored; no token keeps the
   * saved one. The write token is stored when a string, deleted when null,
   * and kept when undefined. Close the profile's session first: a changed
   * instance deletes its data directory.
   */
  async save(profile: Profile, token?: string | null, writeToken?: string | null): Promise<Profile> {
    const clean = sanitizeProfile(profile);
    if (this.changesInstance(clean)) await rm(this.paths(clean.id).dir, { recursive: true, force: true });
    const others = this.list().filter((p) => p.id !== clean.id);
    const index = this.list().findIndex((p) => p.id === clean.id);
    const next = [...others];
    next.splice(index === -1 ? next.length : index, 0, clean);
    await this.state.update(PROFILES_KEY, next);
    if (token) await this.secrets.store(`${SECRET_PREFIX}${clean.id}`, token);
    if (writeToken === null) await this.secrets.delete(`${WRITE_SECRET_PREFIX}${clean.id}`);
    else if (writeToken) await this.secrets.store(`${WRITE_SECRET_PREFIX}${clean.id}`, writeToken);
    return clean;
  }

  /** Removes the profile, its secrets, and its data directory. Close the session first. */
  async delete(id: string): Promise<void> {
    const { dir } = this.paths(id);
    await this.state.update(
      PROFILES_KEY,
      this.list().filter((p) => p.id !== id),
    );
    if (this.activeId() === id) await this.setActive(null);
    await this.secrets.delete(`${SECRET_PREFIX}${id}`);
    await this.secrets.delete(`${WRITE_SECRET_PREFIX}${id}`);
    await rm(dir, { recursive: true, force: true });
  }

  async token(id: string): Promise<string | null> {
    return (await this.secrets.get(`${SECRET_PREFIX}${id}`)) ?? null;
  }

  async writeToken(id: string): Promise<string | null> {
    return (await this.secrets.get(`${WRITE_SECRET_PREFIX}${id}`)) ?? null;
  }

  activeId(): string | null {
    const id = this.state.get<string>(ACTIVE_KEY) ?? null;
    return id !== null && this.get(id) !== null ? id : null;
  }

  async setActive(id: string | null): Promise<void> {
    if (id !== null && this.get(id) === null) throw new ApiError("Unknown profile.", 404);
    await this.state.update(ACTIVE_KEY, id ?? undefined);
  }
}
