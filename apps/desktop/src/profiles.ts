/**
 * Saved connections. The profile list and the active profile id live in
 * `<app data>/profiles.json` (Rust `profiles_read`/`profiles_write`), PATs in
 * the OS keychain (never in that file), and each Local profile's data in its
 * own directory, `profiles/<id>/{insights.db,rules/}` (Instance Model).
 */

import { checks } from "@insights-for-gitlab/core";
import type { SecretStore } from "@insights-for-gitlab/core";

import { call } from "./invoke";
import type { Invoke } from "./invoke";
import { ApiError } from "./shared";
import type { Profile } from "./shared";

const SECRET_PREFIX = "token.";
const WRITE_SECRET_PREFIX = "writeToken.";
/** Profile ids come from the webview and become directory names. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FILE_VERSION = 1;

interface ProfilesFile {
  version: number;
  profiles: Profile[];
  active: string | null;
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

function parseFile(text: string | null): ProfilesFile {
  if (text === null) return { version: FILE_VERSION, profiles: [], active: null };
  let parsed: Partial<ProfilesFile>;
  try {
    parsed = JSON.parse(text) as Partial<ProfilesFile>;
  } catch {
    throw new Error("profiles.json is not valid JSON. Fix or delete it in the app data directory.");
  }
  const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
  return {
    version: FILE_VERSION,
    profiles: profiles.map((profile) => sanitizeProfile(profile)),
    active: typeof parsed.active === "string" ? parsed.active : null,
  };
}

export class ProfileStore {
  private state: ProfilesFile;
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly invoke: Invoke,
    private readonly secrets: SecretStore,
    state: ProfilesFile,
  ) {
    this.state = state;
  }

  static async load(invoke: Invoke, secrets: SecretStore): Promise<ProfileStore> {
    const text = await call<string | null>(invoke, "profiles_read");
    return new ProfileStore(invoke, secrets, parseFile(text));
  }

  list(): Profile[] {
    return this.state.profiles;
  }

  get(id: string): Profile | null {
    return this.state.profiles.find((p) => p.id === id) ?? null;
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
    if (this.changesInstance(clean)) await this.removeData(clean.id);
    await this.persist((state) => {
      const index = state.profiles.findIndex((p) => p.id === clean.id);
      const profiles = state.profiles.filter((p) => p.id !== clean.id);
      profiles.splice(index === -1 ? profiles.length : index, 0, clean);
      return { ...state, profiles };
    });
    if (token) await this.secrets.set(`${SECRET_PREFIX}${clean.id}`, token);
    if (writeToken === null) await this.secrets.delete(`${WRITE_SECRET_PREFIX}${clean.id}`);
    else if (writeToken) await this.secrets.set(`${WRITE_SECRET_PREFIX}${clean.id}`, writeToken);
    return clean;
  }

  /** Removes the profile, its secrets, and its data directory. Close the session first. */
  async delete(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) throw invalid("The profile id is invalid.");
    await this.persist((state) => ({
      ...state,
      profiles: state.profiles.filter((p) => p.id !== id),
      active: state.active === id ? null : state.active,
    }));
    await this.secrets.delete(`${SECRET_PREFIX}${id}`);
    await this.secrets.delete(`${WRITE_SECRET_PREFIX}${id}`);
    await this.removeData(id);
  }

  token(id: string): Promise<string | null> {
    return this.secrets.get(`${SECRET_PREFIX}${id}`);
  }

  writeToken(id: string): Promise<string | null> {
    return this.secrets.get(`${WRITE_SECRET_PREFIX}${id}`);
  }

  activeId(): string | null {
    const id = this.state.active;
    return id !== null && this.get(id) !== null ? id : null;
  }

  async setActive(id: string | null): Promise<void> {
    if (id !== null && this.get(id) === null) throw new ApiError("Unknown profile.", 404);
    await this.persist((state) => ({ ...state, active: id }));
  }

  private async removeData(id: string): Promise<void> {
    await call(this.invoke, "profile_remove_data", { profileId: id });
  }

  /**
   * Applies `update` to the current state and writes the whole file. Updates run
   * one at a time in call order, and the in-memory state only changes once the
   * write succeeded.
   */
  private persist(update: (state: ProfilesFile) => ProfilesFile): Promise<void> {
    const write = this.writes.then(async () => {
      const next = update(this.state);
      await call(this.invoke, "profiles_write", { content: JSON.stringify(next, null, 2) });
      this.state = next;
    });
    this.writes = write.catch(() => undefined);
    return write;
  }
}
