import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Invoke } from "../src/invoke";
import { createHostHandlers } from "../src/hostHandlers";
import { ProfileStore, sanitizeProfile } from "../src/profiles";
import { UnavailableSession } from "../src/session";
import type { Session } from "../src/session";
import { SessionManager } from "../src/sessionManager";
import type { Profile } from "../src/shared";
import { TauriSecretStore } from "../src/tauriSecretStore";
import { FakeRust, tempDir } from "./helpers";

const LOCAL: Profile = {
  id: "work-1",
  name: "Work",
  kind: "local",
  gitlabUrl: "https://gitlab.example.com/",
  projectIds: [1, 2],
  syncIntervalMinutes: 10,
};
const REMOTE: Profile = { id: "lab", name: "Lab", kind: "remote", serverUrl: "https://insights.example.com" };

let dir: ReturnType<typeof tempDir>;
let rust: FakeRust;
/** What the stores call; a test can replace it to fail or observe one command. */
let intercept: Invoke;
const invoke: Invoke = (command, args) => intercept(command, args);

beforeEach(() => {
  dir = tempDir("insights-desktop-profiles-");
  rust = new FakeRust(dir.path);
  intercept = rust.invoke;
});

afterEach(() => dir.remove());

function load(): Promise<ProfileStore> {
  return ProfileStore.load(invoke, new TauriSecretStore(invoke));
}

describe("profile storage", () => {
  it("keeps profiles in profiles.json and tokens only in the keychain", async () => {
    const store = await load();
    await store.save(LOCAL, "glpat-secret");

    expect(store.list()).toEqual([{ ...LOCAL, gitlabUrl: "https://gitlab.example.com" }]);
    expect(rust.profilesFile).not.toContain("glpat-secret");
    expect([...rust.secrets]).toEqual([["token.work-1", "glpat-secret"]]);
    expect(await store.token("work-1")).toBe("glpat-secret");
  });

  it("stores the write token under its own key, and keeps, replaces or deletes it", async () => {
    const store = await load();
    await store.save(LOCAL, "read", "write");
    expect([...rust.secrets].sort()).toEqual([
      ["token.work-1", "read"],
      ["writeToken.work-1", "write"],
    ]);
    expect(rust.profilesFile).not.toContain("write");

    await store.save(LOCAL);
    await store.save(LOCAL, undefined, undefined);
    expect(await store.writeToken("work-1")).toBe("write");
    await store.save(LOCAL, undefined, "write-2");
    expect(await store.writeToken("work-1")).toBe("write-2");
    expect(await store.token("work-1")).toBe("read");
    await store.save(LOCAL, undefined, null);
    expect(await store.writeToken("work-1")).toBeNull();
    expect(await store.token("work-1")).toBe("read");
  });

  it("deleting a profile deletes both secrets", async () => {
    const store = await load();
    await store.save(LOCAL, "read", "write");
    await store.delete("work-1");
    expect([...rust.secrets]).toEqual([]);
  });

  it("reads the saved file back on the next start", async () => {
    const first = await load();
    await first.save(LOCAL, "t");
    await first.save(REMOTE);
    await first.setActive("lab");

    const second = await load();
    expect(second.list().map((p) => p.id)).toEqual(["work-1", "lab"]);
    expect(second.activeId()).toBe("lab");
  });

  it("starts empty without a file and refuses a corrupt one", async () => {
    expect((await load()).list()).toEqual([]);
    rust.profilesFile = "{not json";
    await expect(load()).rejects.toThrow(/not valid JSON/);
  });

  it("keeps the saved token when an edit sends none, and replaces it when one is sent", async () => {
    const store = await load();
    await store.save(LOCAL, "first");
    await store.save({ ...LOCAL, name: "Renamed" });
    expect(await store.token("work-1")).toBe("first");
    expect(store.get("work-1")?.name).toBe("Renamed");
    await store.save(LOCAL, "second");
    expect(await store.token("work-1")).toBe("second");
  });

  it("keeps profile order when one is replaced", async () => {
    const store = await load();
    await store.save(LOCAL);
    await store.save(REMOTE);
    await store.save({ ...LOCAL, name: "Edited" });
    expect(store.list().map((p) => p.name)).toEqual(["Edited", "Lab"]);
  });

  it("deletes the profile, its secret, its data, and the active mark", async () => {
    const store = await load();
    await store.save(LOCAL, "t");
    await store.setActive("work-1");
    await store.delete("work-1");
    expect(store.list()).toEqual([]);
    expect(store.activeId()).toBeNull();
    expect(rust.secrets.size).toBe(0);
    expect(rust.removedProfiles).toEqual(["work-1"]);
  });

  it("deletes a Local profile's data when its GitLab instance changes, not when other fields change", async () => {
    const store = await load();
    await store.save(LOCAL, "t");
    await store.save({ ...LOCAL, projectIds: [3] });
    expect(rust.removedProfiles).toEqual([]);
    expect(store.changesInstance({ ...LOCAL, gitlabUrl: "https://other.example.com" })).toBe(true);
    await store.save({ ...LOCAL, gitlabUrl: "https://other.example.com" });
    expect(rust.removedProfiles).toEqual(["work-1"]);
  });

  it("does not move the in-memory state when the write fails", async () => {
    const store = await load();
    intercept = () => Promise.reject("disk full");
    await expect(store.save(LOCAL)).rejects.toThrow("disk full");
    intercept = rust.invoke;
    expect(store.list()).toEqual([]);
  });

  it("writes concurrent changes in call order without losing any", async () => {
    const store = await load();
    await Promise.all([store.save(LOCAL), store.save(REMOTE), store.setActive(null)]);
    expect(JSON.parse(rust.profilesFile ?? "{}").profiles.map((p: Profile) => p.id)).toEqual([
      "work-1",
      "lab",
    ]);
  });

  it("rejects ids that could name a path, and bad fields", () => {
    for (const id of ["../x", "a/b", "", "a".repeat(65), "a b"]) {
      expect(() => sanitizeProfile({ ...LOCAL, id })).toThrow(/profile id is invalid/);
    }
    expect(() => sanitizeProfile({ ...LOCAL, name: " " })).toThrow(/needs a name/);
    expect(() => sanitizeProfile({ ...LOCAL, projectIds: [0] })).toThrow(/positive integers/);
    expect(() => sanitizeProfile({ ...LOCAL, syncIntervalMinutes: -1 })).toThrow(/sync interval/);
    expect(() => sanitizeProfile({ ...LOCAL, gitlabUrl: "ftp://x" })).toThrow(/http/);
  });
});

describe("secret store", () => {
  it("forwards get, set, and delete to the keychain commands", async () => {
    const secrets = new TauriSecretStore(invoke);
    expect(await secrets.get("token.a")).toBeNull();
    await secrets.set("token.a", "v");
    expect(await secrets.get("token.a")).toBe("v");
    await secrets.delete("token.a");
    expect(await secrets.get("token.a")).toBeNull();
    expect(rust.calls.map((c) => c.command)).toEqual([
      "secret_get",
      "secret_set",
      "secret_get",
      "secret_delete",
      "secret_get",
    ]);
  });

  it("turns a keychain failure into an Error", async () => {
    const secrets = new TauriSecretStore(() => Promise.reject("No secret service is running"));
    await expect(secrets.get("token.a")).rejects.toThrow("No secret service is running");
  });
});

describe("host handlers", () => {
  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  async function setup(
    fetch: (url: string, init?: RequestInit) => Promise<Response> = async () => json({}),
    create: (profile: Profile) => Promise<Session> = async (profile) => new UnavailableSession(profile, "stub"),
  ) {
    const store = await load();
    const manager = new SessionManager(store, create);
    const saveTextFile = vi.fn(async () => true);
    const openExternal = vi.fn(async (_url: string) => undefined);
    const host = createHostHandlers({ store, manager, fetch, saveTextFile, openExternal });
    return { store, manager, host, saveTextFile, openExternal };
  }

  it("has no createBranch", async () => {
    const { host } = await setup();
    expect(Object.keys(host).sort()).toEqual(
      [
        "activeProfileId",
        "deleteProfile",
        "discoverProjects",
        "listProfiles",
        "openExternal",
        "saveProfile",
        "saveTextFile",
        "switchProfile",
        "validateGitLab",
      ].sort(),
    );
  });

  it("validates the GitLab URL and token with GET /api/v4/user and the PRIVATE-TOKEN header", async () => {
    const fetch = vi.fn(async () =>
      json({ name: "Ada", username: "ada", avatar_url: "https://a/x.png", web_url: "https://g/ada", id: 1 }),
    );
    const { host } = await setup(fetch);
    expect(await host.validateGitLab("https://gitlab.example.com/", "pat")).toEqual({
      name: "Ada",
      username: "ada",
      avatar_url: "https://a/x.png",
      web_url: "https://g/ada",
      scopes: null,
    });
    expect(fetch).toHaveBeenCalledWith("https://gitlab.example.com/api/v4/user", {
      headers: { "PRIVATE-TOKEN": "pat", Accept: "application/json" },
    });
    expect(fetch).toHaveBeenCalledWith("https://gitlab.example.com/api/v4/personal_access_tokens/self", {
      headers: { "PRIVATE-TOKEN": "pat", Accept: "application/json" },
    });
  });

  it("lists a Local profile with a saved write token, and the host saves, keeps and removes it", async () => {
    const { host, store } = await setup();
    await host.saveProfile(LOCAL, "read", "write");
    expect(await store.writeToken("work-1")).toBe("write");
    expect(await host.listProfiles()).toEqual([expect.objectContaining({ id: "work-1", hasWriteToken: true })]);
    expect(rust.profilesFile).not.toContain("hasWriteToken");

    await host.saveProfile({ ...LOCAL, name: "Renamed" });
    expect(await store.writeToken("work-1")).toBe("write");
    await host.saveProfile(LOCAL, undefined, null);
    expect(await store.writeToken("work-1")).toBeNull();
    expect((await host.listProfiles())[0]).not.toHaveProperty("hasWriteToken");
  });

  it("maps GitLab failures to statuses and messages", async () => {
    const respond = (status: number) => async () => json({}, status);
    await expect((await setup(respond(401))).host.validateGitLab("https://g.example.com", "t")).rejects.toMatchObject({
      status: 401,
      message: "GitLab rejected the access token.",
    });
    await expect((await setup(respond(403))).host.validateGitLab("https://g.example.com", "t")).rejects.toMatchObject({
      status: 403,
    });
    await expect((await setup(respond(500))).host.validateGitLab("https://g.example.com", "t")).rejects.toMatchObject({
      status: 502,
    });
    const unreachable = await setup(async () => {
      throw new TypeError("connection refused");
    });
    await expect(unreachable.host.validateGitLab("https://g.example.com", "t")).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("connection refused"),
    });
  });

  it("discovers member projects with the search text", async () => {
    const fetch = vi.fn(async () =>
      json([{ id: 1, path_with_namespace: "g/a", name: "A", extra: true }]),
    );
    const { host } = await setup(fetch);
    expect(await host.discoverProjects("https://gitlab.example.com", "pat", " api ")).toEqual([
      { id: 1, path_with_namespace: "g/a", name: "A" },
    ]);
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/api/v4/projects");
    expect(url.searchParams.get("membership")).toBe("true");
    expect(url.searchParams.get("search")).toBe("api");
  });

  it("checks arguments before any request", async () => {
    const fetch = vi.fn(async () => json({}));
    const { host } = await setup(fetch);
    await expect(host.validateGitLab("not a url", "t")).rejects.toMatchObject({ status: 422 });
    await expect(host.validateGitLab("https://g.example.com", 5 as unknown as string)).rejects.toMatchObject({
      status: 422,
    });
    await expect(host.saveProfile("x" as unknown as Profile)).rejects.toMatchObject({ status: 422 });
    await expect(host.saveProfile(LOCAL, "t", 5 as unknown as string)).rejects.toMatchObject({ status: 422 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves a file through the host with checked arguments", async () => {
    const { host, saveTextFile } = await setup();
    expect(await host.saveTextFile?.("rules.yaml", "team: x\n")).toBe(true);
    expect(saveTextFile).toHaveBeenCalledWith("rules.yaml", "team: x\n");
    await expect(host.saveTextFile?.(1 as unknown as string, "x")).rejects.toMatchObject({ status: 422 });
  });

  it("opens only http(s) links, through the host", async () => {
    const { host, openExternal } = await setup();
    await host.openExternal?.("https://g.example.com/p/-/issues/5?x=1");
    expect(openExternal).toHaveBeenCalledWith("https://g.example.com/p/-/issues/5?x=1");
    for (const bad of ["file:///etc/passwd", "javascript:1", "https://u:p@h/", 5 as unknown as string]) {
      await expect(host.openExternal?.(bad)).rejects.toMatchObject({ status: 422 });
    }
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("reopens the session when the active profile is saved, and closes it on delete", async () => {
    const created: string[] = [];
    const disposed: string[] = [];
    const { host, manager, store } = await setup(undefined, async (profile) => {
      created.push(profile.name);
      const session = new UnavailableSession(profile, "stub");
      const dispose = session.dispose.bind(session);
      session.dispose = async () => {
        disposed.push(profile.name);
        await dispose();
      };
      return session;
    });
    await host.saveProfile(REMOTE);
    await host.switchProfile("lab");
    await host.saveProfile({ ...REMOTE, name: "Lab 2" });
    expect(created).toEqual(["Lab", "Lab 2"]);
    expect(disposed).toEqual(["Lab"]);

    await host.deleteProfile("lab");
    expect(disposed).toEqual(["Lab", "Lab 2"]);
    expect(manager.current).toBeNull();
    expect(store.list()).toEqual([]);
    expect(await host.activeProfileId()).toBeNull();
  });

  it("closes the session before it deletes a Local profile's data for a changed instance", async () => {
    const order: string[] = [];
    const { host } = await setup(undefined, async (profile) => {
      const session = new UnavailableSession(profile, "stub");
      session.dispose = async () => void order.push("dispose");
      return session;
    });
    await host.saveProfile(LOCAL, "t");
    await host.switchProfile("work-1");
    intercept = (command, args) => {
      if (command === "profile_remove_data") order.push("remove");
      return rust.invoke(command, args);
    };
    await host.saveProfile({ ...LOCAL, gitlabUrl: "https://other.example.com" });
    expect(order).toEqual(["dispose", "remove"]);
  });
});
