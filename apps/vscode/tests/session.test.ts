import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHostHandlers } from "../src/hostHandlers";
import { RemoteSession, REMOTE_FOCUS_MIN_MS } from "../src/remoteSession";
import { LocalSession, NodeSqliteUnavailableError, openNodeSqlite } from "../src/localSession";
import { SchedulerLock } from "../src/lock";
import { ProfileStore } from "../src/profiles";
import type { SecretVault, StateStore } from "../src/profiles";
import { UnavailableSession } from "../src/session";
import type { Session, SyncEvent } from "../src/session";
import { SessionManager } from "../src/sessionManager";
import type { Profile } from "../src/shared";
import { BASE_URL, MockGitLab, restIssue, tempDir } from "./helpers";

const LOCAL: Profile = {
  id: "work",
  name: "Work",
  kind: "local",
  gitlabUrl: BASE_URL,
  projectIds: [1],
};

let dir: ReturnType<typeof tempDir>;
let gitlab: MockGitLab;
const opened: Session[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  dir = tempDir("insights-vscode-session-");
  gitlab = new MockGitLab();
  gitlab.addProject(1, [1, 2].map((iid) => restIssue(1, iid, `2025-01-01T10:0${iid}:00.000Z`)));
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((s) => s.dispose()));
  vi.restoreAllMocks();
  dir.remove();
});

function memoryState(): StateStore {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string) => values.get(key) as T | undefined,
    update: async (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, structuredClone(value));
    },
  };
}

function memorySecrets(): SecretVault {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key),
    store: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
}

async function openSession(lock: SchedulerLock, token: string | null = "pat"): Promise<LocalSession> {
  const store = new ProfileStore(memoryState(), memorySecrets(), dir.path);
  const session = await LocalSession.create({
    profile: LOCAL,
    token,
    writeToken: null,
    paths: store.paths(LOCAL.id),
    templateDir: join(dir.path, "template"),
    version: "1.2.3",
    fetch: gitlab.fetch,
    log: () => {},
    lock,
  });
  opened.push(session);
  return session;
}

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition not reached");
}

describe("openNodeSqlite", () => {
  it("opens the profile database in WAL mode with a busy timeout", async () => {
    const driver = await openNodeSqlite(join(dir.path, "profiles", "p", "insights.db"));
    try {
      expect(await driver.query("PRAGMA journal_mode")).toEqual([{ journal_mode: "wal" }]);
      expect(await driver.query("PRAGMA busy_timeout")).toEqual([{ timeout: 5000 }]);
    } finally {
      driver.close();
    }
  });
});

describe("local session with several windows", () => {
  it("only the lock owner runs the scheduler; the other window follows its writes", async () => {
    const lockPath = join(dir.path, "profiles", "work", "scheduler.lock");
    const owner = await openSession(new SchedulerLock(lockPath, Date.now, "window-a"));
    const events: SyncEvent[] = [];
    owner.onEvent((event) => events.push(event));

    await until(async () => (await owner.getDashboard()).issues.length === 2);
    expect(events.map((e) => e.state)).toContain("started");
    expect(events.at(-1)).toMatchObject({ state: "completed" });
    expect(JSON.parse(readFileSync(lockPath, "utf8")).owner).toBe("window-a");

    const preflights = gitlab.graphqlRequests("Preflight").length;
    const follower = await openSession(new SchedulerLock(lockPath, Date.now, "window-b"));
    expect((await follower.getDashboard()).issues).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(preflights);

    await owner.dispose();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("without a token it shows stored data and never syncs", async () => {
    const session = await openSession(new SchedulerLock(join(dir.path, "x.lock")), null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(gitlab.requests).toHaveLength(0);
    await expect(session.sync()).rejects.toMatchObject({ status: 401 });
    expect(await session.currentUser()).toBeNull();
  });

  it("a manual sync works in a window that does not own the lock", async () => {
    const lock = new SchedulerLock(join(dir.path, "y.lock"), Date.now, "w");
    await new SchedulerLock(join(dir.path, "y.lock"), Date.now, "other").refresh();
    const session = await openSession(lock);
    expect(await session.sync()).toBe("Updated 2 issues in 1 projects");
    expect((await session.getDashboard()).issues).toHaveLength(2);
  });
});

describe("session manager and host handlers", () => {
  const remote: Profile = { id: "lab", name: "Lab", kind: "remote", serverUrl: "https://p.example.com" };

  function setup(create: (profile: Profile) => Promise<Session>) {
    const store = new ProfileStore(memoryState(), memorySecrets(), dir.path);
    const manager = new SessionManager(store, create);
    const host = createHostHandlers({
      store,
      manager,
      fetch: gitlab.fetch,
      createBranch: async () => {},
      saveTextFile: async () => true,
      openExternal: async () => {},
    });
    return { store, manager, host };
  }

  it("shows a clear error for Local profiles when node:sqlite is missing, and keeps Remote profiles working", async () => {
    const { manager, host } = setup(async (profile) => {
      if (profile.kind === "local") throw new NodeSqliteUnavailableError(new Error("No such built-in module: node:sqlite"));
      return new UnavailableSession(profile, "remote stand-in");
    });
    await host.saveProfile(LOCAL, "pat");
    await host.switchProfile("work");

    const local = manager.current;
    expect(local?.kind).toBe("unavailable");
    await expect(local?.handlers.fetchDashboard()).rejects.toMatchObject({
      status: 503,
      message: expect.stringMatching(/node:sqlite.*Remote profiles still work/),
    });

    await host.saveProfile(remote);
    await host.switchProfile("lab");
    expect(manager.current?.profile.id).toBe("lab");
    expect(await host.activeProfileId()).toBe("lab");
  });

  it("announces a change only once the new session is current, for a switch and for a token edit", async () => {
    const { manager, host } = setup(async (profile) => new UnavailableSession(profile, "stub"));
    const announced: boolean[] = [];
    manager.onDidChange.on((session) => announced.push(session !== null && manager.current === session));
    await host.saveProfile(remote);
    expect(announced).toEqual([]);

    await host.switchProfile("lab");
    expect(announced).toEqual([true]);

    await host.saveProfile(remote, "another-token");
    expect(announced).toEqual([true, true]);
  });

  it("reopens the session when the active profile is saved, and closes it on delete", async () => {
    const created: string[] = [];
    const disposed: string[] = [];
    const { manager, host, store } = setup(async (profile) => {
      created.push(profile.name);
      const session = new UnavailableSession(profile, "stub");
      const dispose = session.dispose.bind(session);
      session.dispose = async () => {
        disposed.push(profile.name);
        await dispose();
      };
      return session;
    });
    await host.saveProfile(remote);
    await host.switchProfile("lab");
    await host.saveProfile({ ...remote, name: "Lab 2" });
    expect(created).toEqual(["Lab", "Lab 2"]);
    expect(disposed).toEqual(["Lab"]);

    await host.deleteProfile("lab");
    expect(disposed).toEqual(["Lab", "Lab 2"]);
    expect(manager.current).toBeNull();
    expect(store.list()).toEqual([]);
    expect(await host.activeProfileId()).toBeNull();
  });

  it("validates GitLab, lists projects, and names branches", async () => {
    const { host } = setup(async (profile) => new UnavailableSession(profile, "stub"));
    gitlab.override = (request) => {
      if (request.path === "/api/v4/user") {
        return new Response(JSON.stringify({ name: "Ada", username: "ada", avatar_url: "a", web_url: "w", extra: 1 }));
      }
      if (request.path === "/api/v4/projects") {
        return new Response(
          JSON.stringify([{ id: 5, path_with_namespace: "g/p", name: "P", archived: false }]),
        );
      }
      return undefined;
    };

    expect(await host.validateGitLab(BASE_URL, "pat")).toEqual({
      name: "Ada",
      username: "ada",
      avatar_url: "a",
      web_url: "w",
      scopes: null,
    });
    expect(await host.discoverProjects(BASE_URL, "pat", "p")).toEqual([
      { id: 5, path_with_namespace: "g/p", name: "P" },
    ]);
    const projectsRequest = gitlab.requestsTo(/\/api\/v4\/projects$/)[0];
    expect(projectsRequest?.params.get("membership")).toBe("true");
    expect(projectsRequest?.params.get("search")).toBe("p");
    expect(projectsRequest?.headers["PRIVATE-TOKEN"]).toBe("pat");

    expect(await host.createBranch?.(1, 126, "Showcase images")).toBe("126-showcase-images");

    gitlab.override = () => new Response("{}", { status: 401 });
    await expect(host.validateGitLab(BASE_URL, "bad")).rejects.toMatchObject({ status: 401 });
  });
});

describe("no-token window", () => {
  afterEach(() => vi.useRealTimers());

  it("still follows another window's writes with the 30 second poll", async () => {
    const lockPath = join(dir.path, "profiles", "work", "scheduler.lock");
    const writer = await openSession(new SchedulerLock(lockPath, Date.now, "writer"));
    await until(async () => (await writer.getDashboard()).issues.length === 2);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const reader = await openSession(new SchedulerLock(lockPath, Date.now, "reader"), null);
    const events: SyncEvent[] = [];
    reader.onEvent((event) => events.push(event));
    await reader.getDashboard();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events).toEqual([]);

    gitlab.projects.get(1)?.issues.push(restIssue(1, 3, "2025-02-01T10:00:00.000Z"));
    await writer.sync();
    await vi.advanceTimersByTimeAsync(30_000);
    // The poll's database read is real I/O, so it can finish after the timers advance.
    await until(() => events.length > 0);

    expect(events).toEqual([{ type: "sync", state: "completed" }]);
    expect((await reader.getDashboard()).issues).toHaveLength(3);
  });
});

describe("remote session", () => {
  afterEach(() => vi.useRealTimers());

  it("refetches on window focus at most once a minute", async () => {
    vi.useFakeTimers();
    const session = new RemoteSession(
      { id: "lab", name: "Lab", kind: "remote", serverUrl: "https://p.example.com" },
      null,
      async () => new Response("{}"),
    );
    const events: SyncEvent[] = [];
    session.onEvent((event) => events.push(event));

    session.onWindowFocus();
    session.onWindowFocus();
    await vi.advanceTimersByTimeAsync(REMOTE_FOCUS_MIN_MS - 1);
    session.onWindowFocus();
    expect(events).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    session.onWindowFocus();
    expect(events).toHaveLength(2);
    await session.dispose();
  });
});

describe("host handlers: validation and instance changes", () => {
  function hostSetup() {
    const store = new ProfileStore(memoryState(), memorySecrets(), dir.path);
    const manager = new SessionManager(store, async (profile) => new UnavailableSession(profile, "stub"));
    const saved: { name: string; text: string }[] = [];
    const branches: string[] = [];
    const opened: string[] = [];
    const host = createHostHandlers({
      store,
      manager,
      fetch: gitlab.fetch,
      createBranch: async (name) => void branches.push(name),
      saveTextFile: async (name, text) => {
        saved.push({ name, text });
        return true;
      },
      openExternal: async (url) => void opened.push(url),
    });
    return { store, manager, host, saved, branches, opened };
  }

  it("rejects bad arguments with 422 before anything runs", async () => {
    const { host, branches, saved } = hostSetup();
    gitlab.requests.length = 0;

    await expect(host.createBranch?.(1, 0, "x")).rejects.toMatchObject({ status: 422 });
    await expect(host.createBranch?.(1, 5, 42 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.createBranch?.("1" as never, 5, "x")).rejects.toMatchObject({ status: 422 });
    await expect(host.saveProfile(null as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.saveProfile(LOCAL, 5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.saveProfile(LOCAL, "pat", 5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.deleteProfile(7 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.deleteProfile("../..")).rejects.toMatchObject({ status: 422 });
    await expect(host.switchProfile({} as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.validateGitLab("file:///etc", "t")).rejects.toMatchObject({ status: 422 });
    await expect(host.validateGitLab(BASE_URL, 5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.discoverProjects("javascript:1", "t", "")).rejects.toMatchObject({ status: 422 });
    await expect(host.discoverProjects(BASE_URL, "t", 5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(host.saveTextFile?.(5 as never, "x")).rejects.toMatchObject({ status: 422 });
    await expect(host.saveTextFile?.("a.yaml", null as never)).rejects.toMatchObject({ status: 422 });

    expect(gitlab.requests).toEqual([]);
    expect(branches).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("opens only checked http(s) links", async () => {
    const { host, opened } = hostSetup();
    await host.openExternal?.("https://g.example.com/p/-/issues/5");
    for (const bad of ["file:///etc/passwd", "vscode://x", "javascript:1", 5 as never]) {
      await expect(host.openExternal?.(bad)).rejects.toMatchObject({ status: 422 });
    }
    expect(opened).toEqual(["https://g.example.com/p/-/issues/5"]);
  });

  it("passes a file to the save dialog", async () => {
    const { host, saved } = hostSetup();
    expect(await host.saveTextFile?.("default.yaml", "team: x\n")).toBe(true);
    expect(saved).toEqual([{ name: "default.yaml", text: "team: x\n" }]);
  });

  it("stores, keeps and removes the write token, and lists a saved one", async () => {
    const { host, store } = hostSetup();
    await host.saveProfile(LOCAL, "pat", "write-pat");
    expect(await store.writeToken("work")).toBe("write-pat");
    expect(await host.listProfiles()).toEqual([expect.objectContaining({ id: "work", hasWriteToken: true })]);
    expect(JSON.stringify(store.list())).not.toContain("write-pat");

    await host.saveProfile({ ...LOCAL, name: "Renamed" });
    expect(await store.writeToken("work")).toBe("write-pat");

    await host.saveProfile(LOCAL, undefined, null);
    expect(await store.writeToken("work")).toBeNull();
    expect(await store.token("work")).toBe("pat");
    expect((await host.listProfiles())[0]).not.toHaveProperty("hasWriteToken");
  });

  it("clears a local profile's data when its GitLab URL changes, and only then", async () => {
    const { host, store } = hostSetup();
    await host.saveProfile(LOCAL, "pat");
    const { dir: profileDir, db } = store.paths("work");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(db, "data");

    await host.saveProfile({ ...LOCAL, name: "Renamed", gitlabUrl: `${BASE_URL}/` });
    expect(existsSync(db)).toBe(true);

    await host.saveProfile({ ...LOCAL, gitlabUrl: "https://other-gitlab.example" });
    expect(existsSync(db)).toBe(false);
    expect(store.get("work")?.gitlabUrl).toBe("https://other-gitlab.example");
    expect(await store.token("work")).toBe("pat");
  });
});
