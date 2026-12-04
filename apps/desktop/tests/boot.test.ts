import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";

import type { Invoke } from "../src/invoke";
import { createDesktop } from "../src/boot";
import type { Desktop, DesktopEnv } from "../src/boot";
import type { InsightsHostEvent, Profile } from "../src/shared";
import { BASE_URL, FakeRust, MockGitLab, restIssue, tempDir } from "./helpers";

const LOCAL: Profile = {
  id: "work",
  name: "Work",
  kind: "local",
  gitlabUrl: BASE_URL,
  projectIds: [1],
};
const SERVER = "https://insights.example.com";

let dir: ReturnType<typeof tempDir>;
let rust: FakeRust;
let gitlab: MockGitLab;
let desktops: Desktop[];
let wake: (() => void)[];
let syncNow: (() => void)[];
let unload: (() => void)[];
let logs: string[];
let opened: string[];
/** Milliseconds each GitLab issue list request takes. */
let issueListDelay = 0;
/** Issue list requests started, whether or not they finished. */
let issueListStarts = 0;
/** Answers requests to the Remote server; GitLab requests go to the mock. */
let server: (url: string, init?: RequestInit) => Promise<Response>;

beforeEach(() => {
  dir = tempDir("insights-desktop-boot-");
  rust = new FakeRust(dir.path);
  gitlab = new MockGitLab();
  gitlab.addProject(1, [1, 2].map((iid) => restIssue(1, iid, `2025-01-01T10:0${iid}:00.000Z`)));
  desktops = [];
  wake = [];
  opened = [];
  syncNow = [];
  unload = [];
  logs = [];
  issueListDelay = 0;
  issueListStarts = 0;
  server = async () => new Response("{}", { status: 404 });
});

afterEach(async () => {
  await Promise.all(desktops.map((d) => d.dispose()));
  rust.closeAll();
  dir.remove();
});

function start(invoke: Invoke = rust.invoke): Desktop {
  const env: DesktopEnv = {
    invoke,
    fetch: async (url, init) => {
      if (!url.startsWith(BASE_URL)) return server(url, init);
      if (/\/issues\?/.test(url)) {
        issueListStarts += 1;
        await new Promise((resolve) => setTimeout(resolve, issueListDelay));
      }
      return gitlab.fetch(url, init);
    },
    openExternal: async (url) => void opened.push(url),
    onWake: (callback) => {
      wake.push(callback);
      return () => undefined;
    },
    onUnload: (callback) => {
      unload.push(callback);
      return () => undefined;
    },
    onSyncNow: (callback) => {
      syncNow.push(callback);
      return () => undefined;
    },
    log: (message) => void logs.push(message),
  };
  const desktop = createDesktop(env);
  desktops.push(desktop);
  return desktop;
}

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition not reached");
}

async function addLocalProfile(desktop: Desktop, profile: Profile = LOCAL, token = "pat"): Promise<void> {
  await desktop.host.saveProfile(profile, token);
  await desktop.host.switchProfile(profile.id);
}

describe("first run", () => {
  it("answers the UI with a clear error until a profile exists, and offers the desktop host features", async () => {
    const desktop = start();
    await desktop.ready;
    expect(await desktop.host.listProfiles()).toEqual([]);
    expect(await desktop.host.activeProfileId()).toBeNull();
    await expect(desktop.transport.fetchDashboard()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("No connection"),
    });
    expect(desktop.host.kind).toBe("desktop");
    expect(desktop.host.capabilities.createBranch).toBeUndefined();
    expect(desktop.host.capabilities.saveTextFile).toBeTypeOf("function");
    await until(() => rust.trayTexts.includes("Insights · Set up"));
  });

  it("waits for the start to finish before it answers a call that arrives first", async () => {
    const desktop = start();
    const early = desktop.host.listProfiles();
    expect(await early).toEqual([]);
    expect(rust.calls[0]?.command).toBe("profiles_read");
  });
});

describe("a Local profile", () => {
  it("opens the profile's own database and rules, syncs with the keychain token, and serves the dashboard", async () => {
    const desktop = start();
    const events: InsightsHostEvent[] = [];
    desktop.transport.subscribeHostEvents?.((event) => events.push(event));
    await addLocalProfile(desktop);

    await until(async () => (await desktop.transport.fetchDashboard()).issues.length === 2);

    expect(rust.calls.find((c) => c.command === "sql_open")?.args).toEqual({ profileId: "work" });
    expect(rust.secrets.get("token.work")).toBe("pat");
    expect(gitlab.requests.every((r) => r.headers.Authorization === "Bearer pat")).toBe(true);
    expect(events.map((e) => (e.type === "sync" ? e.state : e.type))).toContain("started");
    await until(() => events.some((e) => e.type === "sync" && e.state === "completed"));
    await until(() => rust.trayTexts.at(-1) === "Insights · Updated just now");

    const rules = await desktop.transport.fetchRules();
    expect(rules.source).toBe("template");
    expect(rules.rule_sets.map((r) => r.name)).toEqual(["default"]);
  });

  it("renders from the stored database after a restart without calling GitLab", async () => {
    const first = start();
    await addLocalProfile(first);
    await until(async () => (await first.transport.fetchDashboard()).issues.length === 2);
    await first.dispose();
    desktops.length = 0;
    const requests = gitlab.requests.length;

    const second = start();
    await second.ready;
    expect((await second.transport.fetchDashboard()).issues).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gitlab.requests).toHaveLength(requests);
    expect(await second.host.activeProfileId()).toBe("work");
  });

  it("syncs on window focus only when the last sync is older than 10 minutes", async () => {
    const desktop = start();
    await addLocalProfile(desktop, { ...LOCAL, syncIntervalMinutes: 0 });
    await until(async () => (await desktop.transport.fetchDashboard()).issues.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const before = gitlab.requests.length;
    for (const callback of wake) callback();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gitlab.requests).toHaveLength(before);

    const other = new DatabaseSync(rust.dbPath("work"));
    other.exec("UPDATE projects SET last_sync_at = '2020-01-01T00:00:00.000Z'");
    other.close();
    for (const callback of wake) callback();
    await until(() => gitlab.requests.length > before);
  });

  it("syncs when the tray's Sync Now is chosen", async () => {
    const desktop = start();
    await addLocalProfile(desktop, { ...LOCAL, syncIntervalMinutes: 0 });
    await until(async () => (await desktop.transport.fetchDashboard()).issues.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = gitlab.requests.length;

    for (const callback of syncNow) callback();
    await until(() => gitlab.requests.length > before);
  });

  it("shows stored data and never syncs without a token", async () => {
    const desktop = start();
    await desktop.host.saveProfile(LOCAL);
    await desktop.host.switchProfile("work");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gitlab.requests).toHaveLength(0);
    expect((await desktop.transport.fetchDashboard()).issues).toEqual([]);
    expect(desktop.currentSession()?.kind).toBe("local");
  });

  it("keeps two profiles apart: separate databases, rules, and tokens", async () => {
    const desktop = start();
    await addLocalProfile(desktop);
    await addLocalProfile(desktop, { ...LOCAL, id: "home", name: "Home" }, "other-pat");
    await desktop.transport.fetchDashboard();
    const opened = rust.calls.filter((c) => c.command === "sql_open").map((c) => c.args.profileId);
    expect(opened).toEqual(["work", "home"]);
    expect(rust.secrets.get("token.work")).toBe("pat");
    expect(rust.secrets.get("token.home")).toBe("other-pat");
    expect(rust.openDatabases()).toBe(1);
  });

  it("closes the database when the profile is deleted", async () => {
    const desktop = start();
    await addLocalProfile(desktop);
    await desktop.transport.fetchDashboard();
    await desktop.host.deleteProfile("work");
    expect(rust.openDatabases()).toBe(0);
    expect(rust.removedProfiles).toEqual(["work"]);
    expect(rust.secrets.size).toBe(0);
  });

  it("closes the database and stops the session when the page unloads", async () => {
    const desktop = start();
    await addLocalProfile(desktop);
    await desktop.transport.fetchDashboard();
    expect(rust.openDatabases()).toBe(1);
    for (const callback of unload) callback();
    await until(() => rust.openDatabases() === 0);
    expect(desktop.currentSession()).toBeNull();
  });

  it("stops a running sync between pages, without an error, when the session is disposed", async () => {
    gitlab.projects.get(1)!.pageSize = 1;
    issueListDelay = 60;
    const desktop = start();
    await addLocalProfile(desktop, { ...LOCAL, syncIntervalMinutes: 0 });
    await until(() => issueListStarts === 1);
    await desktop.dispose();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(issueListStarts).toBe(1);
    expect(logs).toEqual([]);
  });

  it("falls back to an unavailable session with the reason when the database cannot be opened", async () => {
    const desktop = start((command, args) =>
      command === "sql_open" ? Promise.reject("unable to open database file") : rust.invoke(command, args),
    );
    await addLocalProfile(desktop);
    expect(desktop.currentSession()?.kind).toBe("unavailable");
    await expect(desktop.transport.fetchDashboard()).rejects.toMatchObject({
      status: 503,
      message: "unable to open database file",
    });
  });
});

describe("a Remote profile", () => {
  const REMOTE: Profile = { id: "lab", name: "Lab", kind: "remote", serverUrl: SERVER };

  function health(apiVersion: string): void {
    server = async (url) => {
      if (url === `${SERVER}/api/health`) return Response.json({ status: "ok", api_version: apiVersion });
      if (url === `${SERVER}/api/dashboard`) return Response.json({ issues: [{ id: 1 }], sync_status: {} });
      return new Response("{}", { status: 404 });
    };
  }

  it("forwards through the host fetch after the api_version check, and opens no database", async () => {
    health("1");
    const desktop = start();
    await desktop.host.saveProfile(REMOTE);
    await desktop.host.switchProfile("lab");
    expect(await desktop.transport.fetchDashboard()).toMatchObject({ issues: [{ id: 1 }] });
    expect(rust.openDatabases()).toBe(0);
    await expect(desktop.currentSession()?.sync()).rejects.toMatchObject({ status: 409 });
  });

  it("tells the UI when the profile in use changes, once the new session is in place", async () => {
    health("1");
    const desktop = start();
    await desktop.ready;
    const profileEvents: (string | undefined)[] = [];
    desktop.transport.subscribeHostEvents?.((event) => {
      if (event.type === "profile") profileEvents.push(desktop.currentSession()?.profile.id);
    });
    await desktop.host.saveProfile(REMOTE);
    expect(profileEvents).toEqual([]);

    await desktop.host.switchProfile("lab");
    await until(() => profileEvents.length >= 1);
    expect(profileEvents.at(-1)).toBe("lab");

    const before = profileEvents.length;
    await desktop.host.saveProfile(REMOTE, "another-token");
    await until(() => profileEvents.length > before);
    expect(profileEvents.at(-1)).toBe("lab");
  });

  it("refuses a server whose API version is not supported", async () => {
    health("2");
    const desktop = start();
    await desktop.host.saveProfile(REMOTE);
    await desktop.host.switchProfile("lab");
    await expect(desktop.transport.fetchDashboard()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("API version 2"),
    });
  });
});

describe("the in-process bridge", () => {
  it("hands the UI copies, so it cannot change what the engine caches", async () => {
    const desktop = start();
    await addLocalProfile(desktop);
    await until(async () => (await desktop.transport.fetchDashboard()).issues.length === 2);
    const first = await desktop.transport.fetchDashboard();
    first.issues.length = 0;
    expect((await desktop.transport.fetchDashboard()).issues).toHaveLength(2);
  });

  it("reports an unknown method the way the VS Code bridge does", async () => {
    const desktop = start();
    await expect(desktop.transport.rpc.call("host.createBranch", [1, 2, "t"])).rejects.toMatchObject({
      status: 404,
    });
  });

  it("opens a link through the env after checking it", async () => {
    const desktop = start();
    await desktop.host.capabilities.openExternal?.("https://g.example.com/p/-/issues/5");
    await expect(desktop.host.capabilities.openExternal?.("file:///etc/passwd")).rejects.toMatchObject({
      status: 422,
    });
    expect(opened).toEqual(["https://g.example.com/p/-/issues/5"]);
  });

  it("saves a rule export through the Rust save command", async () => {
    const desktop = start();
    expect(await desktop.host.capabilities.saveTextFile?.("default.yaml", "team: x\n")).toBe(true);
    rust.saveResult = false;
    expect(await desktop.host.capabilities.saveTextFile?.("a.yaml", "x")).toBe(false);
    expect(rust.saved).toEqual([
      { fileName: "default.yaml", text: "team: x\n" },
      { fileName: "a.yaml", text: "x" },
    ]);
  });
});

describe("a start that fails", () => {
  it("answers every call, host methods included, with the reason", async () => {
    rust.profilesFile = "{broken";
    const desktop = start();
    await desktop.ready;
    await expect(desktop.transport.fetchDashboard()).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("not valid JSON"),
    });
    await expect(desktop.host.listProfiles()).rejects.toMatchObject({ status: 503 });
    expect(logs[0]).toContain("Start failed");
  });
});
