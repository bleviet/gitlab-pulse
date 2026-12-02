import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProfileStore, sanitizeProfile } from "../src/profiles";
import type { SecretVault, StateStore } from "../src/profiles";
import type { Profile } from "../src/shared";
import { tempDir } from "./helpers";

class MemoryState implements StateStore {
  readonly values = new Map<string, unknown>();

  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, structuredClone(value));
  }
}

class MemorySecrets implements SecretVault {
  readonly values = new Map<string, string>();

  async get(key: string): Promise<string | undefined> {
    return this.values.get(key);
  }

  async store(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

const LOCAL: Profile = {
  id: "work-1",
  name: "Work",
  kind: "local",
  gitlabUrl: "https://gitlab.example.com/",
  projectIds: [1, 2],
  syncIntervalMinutes: 10,
};

let dir: ReturnType<typeof tempDir>;
let state: MemoryState;
let secrets: MemorySecrets;
let store: ProfileStore;

beforeEach(() => {
  dir = tempDir("insights-vscode-profiles-");
  state = new MemoryState();
  secrets = new MemorySecrets();
  store = new ProfileStore(state, secrets, dir.path);
});

afterEach(() => dir.remove());

describe("profile storage", () => {
  it("keeps profiles in global state and tokens only in the secret store", async () => {
    await store.save(LOCAL, "glpat-secret");

    expect(store.list()).toEqual([{ ...LOCAL, gitlabUrl: "https://gitlab.example.com" }]);
    expect(JSON.stringify([...state.values])).not.toContain("glpat-secret");
    expect([...secrets.values]).toEqual([["insightsForGitLab.token.work-1", "glpat-secret"]]);
    expect(await store.token("work-1")).toBe("glpat-secret");
  });

  it("keeps the saved token when an edit sends none, and replaces it when one is sent", async () => {
    await store.save(LOCAL, "first");
    await store.save({ ...LOCAL, name: "Renamed" });
    expect(await store.token("work-1")).toBe("first");
    expect(store.get("work-1")?.name).toBe("Renamed");

    await store.save(LOCAL, "second");
    expect(await store.token("work-1")).toBe("second");
    expect(store.list()).toHaveLength(1);
  });

  it("stores the write token under its own key, and keeps, replaces or deletes it", async () => {
    await store.save(LOCAL, "read", "write");
    expect([...secrets.values].sort()).toEqual([
      ["insightsForGitLab.token.work-1", "read"],
      ["insightsForGitLab.writeToken.work-1", "write"],
    ]);
    expect(JSON.stringify([...state.values])).not.toContain("write");
    expect(await store.writeToken("work-1")).toBe("write");

    await store.save(LOCAL);
    expect(await store.writeToken("work-1")).toBe("write");
    await store.save(LOCAL, undefined, undefined);
    expect(await store.writeToken("work-1")).toBe("write");

    await store.save(LOCAL, undefined, "write-2");
    expect(await store.writeToken("work-1")).toBe("write-2");
    expect(await store.token("work-1")).toBe("read");

    await store.save(LOCAL, undefined, null);
    expect(await store.writeToken("work-1")).toBeNull();
    expect(await store.token("work-1")).toBe("read");
  });

  it("puts each local profile's data under profiles/<id>/", () => {
    const paths = store.paths("work-1");
    expect(paths.db).toBe(join(dir.path, "profiles", "work-1", "insights.db"));
    expect(paths.rules).toBe(join(dir.path, "profiles", "work-1", "rules"));
    expect(paths.lock).toBe(join(dir.path, "profiles", "work-1", "scheduler.lock"));
  });

  it("refuses ids that could leave the profiles directory", async () => {
    for (const id of ["../evil", "a/b", "", "..", "x".repeat(65)]) {
      expect(() => store.paths(id), id).toThrow(/invalid/);
      await expect(store.save({ ...LOCAL, id })).rejects.toMatchObject({ status: 422 });
    }
  });

  it("tracks the active profile and forgets it when the profile is deleted", async () => {
    await store.save(LOCAL);
    expect(store.activeId()).toBeNull();
    await store.setActive("work-1");
    expect(store.activeId()).toBe("work-1");
    await expect(store.setActive("nope")).rejects.toMatchObject({ status: 404 });
  });

  it("delete removes the profile, its secret, and its directory", async () => {
    await store.save(LOCAL, "glpat-secret", "write-secret");
    await store.save({ id: "other", name: "Other", kind: "remote", serverUrl: "https://p.example.com" }, "keep");
    await store.setActive("work-1");
    const { dir: profileDir, rules } = store.paths("work-1");
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(profileDir, "insights.db"), "db");
    writeFileSync(join(rules, "default.yaml"), "team: x");

    await store.delete("work-1");

    expect(existsSync(profileDir)).toBe(false);
    expect(store.list().map((p) => p.id)).toEqual(["other"]);
    expect(store.activeId()).toBeNull();
    expect(await store.token("work-1")).toBeNull();
    expect(await store.writeToken("work-1")).toBeNull();
    expect(await store.token("other")).toBe("keep");
  });

  it("deleting an unknown profile is not an error", async () => {
    await expect(store.delete("ghost")).resolves.toBeUndefined();
  });
});

describe("profile validation", () => {
  it("accepts remote profiles and normalizes the URL", () => {
    expect(
      sanitizeProfile({ id: "r", name: " Lab ", kind: "remote", serverUrl: "https://p.example.com//" }),
    ).toEqual({ id: "r", name: "Lab", kind: "remote", serverUrl: "https://p.example.com" });
  });

  it("drops unknown fields and rejects bad values", () => {
    const withExtra = { ...LOCAL, token: "leak" } as Profile;
    expect(sanitizeProfile(withExtra)).not.toHaveProperty("token");

    expect(() => sanitizeProfile({ ...LOCAL, name: " " })).toThrow(/name/);
    expect(() => sanitizeProfile({ ...LOCAL, gitlabUrl: "ftp://x" })).toThrow(/http/);
    expect(() => sanitizeProfile({ ...LOCAL, gitlabUrl: "nope" })).toThrow(/valid URL/);
    expect(() => sanitizeProfile({ ...LOCAL, gitlabUrl: "https://u:p@gitlab.example.com" })).toThrow(/credentials/);
    expect(() => sanitizeProfile({ id: "r", name: "R", kind: "remote", serverUrl: "https://p.example.com/?x=1" })).toThrow(
      /query/,
    );
    expect(() => sanitizeProfile({ ...LOCAL, projectIds: [0] })).toThrow(/positive/);
    expect(() => sanitizeProfile({ ...LOCAL, syncIntervalMinutes: -1 })).toThrow(/interval/);
    expect(() => sanitizeProfile({ id: "r", name: "R", kind: "remote" })).toThrow(/server URL/);
    expect(() => sanitizeProfile({ ...LOCAL, kind: "other" as never })).toThrow(/kind/);
  });
});
