/**
 * Drives the real Linux build of the desktop app (tauri-driver + WebKitWebDriver)
 * against a mock GitLab and a seeded Insights server, both real HTTP servers. See
 * ../../README.md ("End-to-end test"); run it with `e2e/run-in-docker.sh`.
 */

import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { USER_TOKEN } from "../../../../packages/contract/src/dataset";
import { MockGitLab } from "../../../../packages/contract/src/mockGitLab";
import { startGitLabFront } from "../gitlabFront";
import type { GitLabFront } from "../gitlabFront";
import { WebDriverSession, waitFor } from "../webdriver";

const run = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const APP_BINARY = process.env.INSIGHTS_DESKTOP_BIN ?? "";
const ARTIFACTS = process.env.INSIGHTS_E2E_ARTIFACTS ?? "";
const IDENTIFIER = "io.github.bleviet.insights-for-gitlab";
const DRIVER_PORT = 4444;
const DRIVER_URL = `http://127.0.0.1:${DRIVER_PORT}`;
const KEYCTL_SERVICE = "insights-for-gitlab";

const SERVER_ADMIN_PASSWORD = "e2e-admin-pw";
const WEB_ISSUE = "Redesign checkout";
const NEW_TITLE = "Redesign checkout (renamed during the e2e run)";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

interface Background {
  child: ChildProcess;
  output: () => string;
}

function startProcess(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Background {
  let output = "";
  const child = spawn(command, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  const collect = (chunk: Buffer): void => {
    output = (output + chunk.toString("utf8")).slice(-30_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  child.once("error", (error) => collect(Buffer.from(`spawn failed: ${error.message}\n`)));
  return { child, output: () => output };
}

async function stopProcess(proc: Background | undefined): Promise<void> {
  const child = proc?.child;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}

describe.sequential("desktop app (real Tauri window)", () => {
  let mock: MockGitLab;
  let front: GitLabFront;
  let root: string;
  let appDataDir: string;
  let remoteDataDir: string;
  let driver: Background | undefined;
  let remote: Background | undefined;
  let remoteUrl = "";
  let session: WebDriverSession;
  let profileId = "";
  let driverEnv: NodeJS.ProcessEnv;
  let openedFile = "";

  const bodyText = (): Promise<string> => session.execute<string>("return document.body.innerText");
  const waitForText = (needle: string, description: string, timeoutMs = 60_000): Promise<string> =>
    waitFor(async () => ((await bodyText()).includes(needle) ? needle : null), { description, timeoutMs });
  const waitForElement = (selector: string, timeoutMs = 30_000): Promise<string> =>
    waitFor(() => session.find(selector), { description: `element ${selector}`, timeoutMs });

  const clickElement = async (selector: string): Promise<void> => {
    await session.click(await waitForElement(selector));
  };

  /** Marks the first enabled button whose text or aria-label equals `label` and returns its element. */
  const findButton = async (label: string): Promise<string> => {
    await waitFor(
      () =>
        session.execute<boolean>(
          `const label = arguments[0];
           for (const b of document.querySelectorAll("button")) {
             const text = (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
             if (text === label && !b.disabled) { b.setAttribute("data-e2e-target", "1"); return true; }
           }
           return false;`,
          [label],
        ),
      { description: `enabled button "${label}"` },
    );
    const element = await waitForElement('button[data-e2e-target="1"]');
    await session.execute(`document.querySelector('[data-e2e-target]')?.removeAttribute("data-e2e-target")`);
    return element;
  };

  const clickButton = async (label: string): Promise<void> => {
    await session.click(await findButton(label));
  };

  /** Replaces the value of an input by typing, as a user would. */
  const typeInto = async (selector: string, text: string): Promise<void> => {
    const element = await waitForElement(selector);
    await session.click(element);
    await session.sendKeys(element, "a");
    await session.sendKeys(element, text);
    expect(await session.property(element, "value")).toBe(text);
  };

  /** The URLs the app handed to the system's `xdg-open`, which the test replaces with a recorder. */
  const openedUrls = async (): Promise<string[]> =>
    (await readFile(openedFile, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

  const waitForOpened = (url: string): Promise<string[]> =>
    waitFor(async () => ((await openedUrls()).includes(url) ? openedUrls() : null), {
      description: `${url} to reach xdg-open`,
      timeoutMs: 15_000,
    });

  const issueTitles = (): Promise<string[]> =>
    session.execute<string[]>(
      `return Array.from(document.querySelectorAll(".issue-title-text")).map((e) => e.textContent ?? "")`,
    );

  const pillState = (): Promise<{ label: string; tone: string }> =>
    session.execute(
      `const pill = document.querySelector("button.sync-pill");
       if (!pill) return { label: "", tone: "" };
       const dot = pill.querySelector(".scope-status-dot");
       return {
         label: pill.getAttribute("aria-label") ?? "",
         tone: dot ? (["fresh","aging","stale","syncing","error","unknown"].find((t) => dot.classList.contains(t)) ?? "") : "",
       };`,
    );

  const waitForFreshPill = (): Promise<{ label: string; tone: string }> =>
    waitFor(
      async () => {
        const pill = await pillState();
        return pill.tone === "fresh" ? pill : null;
      },
      { description: "the freshness pill to show a fresh state", timeoutMs: 10_000 },
    );

  /** Opens the sync popover and runs the collector from the Admin operations dialog. */
  const runSyncFromUi = async (): Promise<void> => {
    await clickElement("button.sync-pill");
    await clickButton("Admin operations");
    await clickButton("Run Collector (L1)");
  };

  const closeAdminDialog = async (): Promise<void> => {
    await session.execute(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  };

  /** Page text and a screenshot of the display for a failing step, written to `artifacts/`. */
  const saveScreenshot = async (name: string): Promise<void> => {
    if (ARTIFACTS === "") return;
    await mkdir(ARTIFACTS, { recursive: true });
    await writeFile(join(ARTIFACTS, `${name}.txt`), await bodyText().catch((error: unknown) => String(error)));
    await run("import", ["-window", "root", join(ARTIFACTS, `${name}.png`)]).catch(() => undefined);
  };

  beforeAll(async () => {
    if (!existsSync(APP_BINARY)) {
      throw new Error(`INSIGHTS_DESKTOP_BIN must point at the built app binary (got "${APP_BINARY}"). Use e2e/run-in-docker.sh.`);
    }
    root = await mkdtemp(join(tmpdir(), "insights-desktop-e2e-"));
    const xdgData = join(root, "xdg-data");
    appDataDir = join(xdgData, IDENTIFIER);
    remoteDataDir = join(root, "server-data");
    await Promise.all([
      mkdir(xdgData, { recursive: true }),
      mkdir(join(root, "xdg-config"), { recursive: true }),
      mkdir(join(root, "xdg-cache"), { recursive: true }),
      mkdir(remoteDataDir, { recursive: true }),
    ]);

    mock = await MockGitLab.start();
    front = await startGitLabFront(mock);

    const serverPort = await freePort();
    remoteUrl = `http://127.0.0.1:${serverPort}`;
    remote = startProcess(
      process.execPath,
      [join(REPO_ROOT, "apps/server/dist/index.js")],
      {
        PATH: process.env.PATH,
        HOST: "127.0.0.1",
        PORT: String(serverPort),
        DATA_DIR: remoteDataDir,
        SEED_LOCAL_DATA: "true",
        ADMIN_PASSWORD: SERVER_ADMIN_PASSWORD,
        // Empty values stop the server's dotenv loader from reading a `.env`.
        GITLAB_TOKEN: "",
        PROJECT_IDS: "",
        INSIGHTS_RULES_TEMPLATE: join(REPO_ROOT, "packages/core/templates/rules"),
        NO_PROXY: "127.0.0.1,localhost",
      },
      root,
    );
    await waitFor(
      async () => (await fetch(`${remoteUrl}/api/health`, { signal: AbortSignal.timeout(2_000) })).ok,
      { description: `the Insights server at ${remoteUrl}`, timeoutMs: 60_000 },
    ).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${remote?.output() ?? ""}`);
    });

    // The opener plugin runs `xdg-open`; a recorder first on PATH stands in for the user's browser.
    const stubDir = join(root, "bin");
    openedFile = join(root, "opened-urls.txt");
    await mkdir(stubDir, { recursive: true });
    await writeFile(join(stubDir, "xdg-open"), '#!/bin/sh\nprintf \'%s\\n\' "$1" >> "$INSIGHTS_E2E_OPENED"\n');
    await chmod(join(stubDir, "xdg-open"), 0o755);

    // The app keeps everything under the XDG directories, so a temp dir redirects its data.
    driverEnv = {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH ?? ""}`,
      INSIGHTS_E2E_OPENED: openedFile,
      XDG_DATA_HOME: xdgData,
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      XDG_CACHE_HOME: join(root, "xdg-cache"),
      NO_PROXY: "127.0.0.1,localhost",
      // No user namespaces in a default Docker container, which WebKit's sandbox needs.
      WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: "1",
      WEBKIT_DISABLE_COMPOSITING_MODE: "1",
      LIBGL_ALWAYS_SOFTWARE: "1",
    };
    driver = startProcess("tauri-driver", ["--port", String(DRIVER_PORT), "--native-port", String(DRIVER_PORT + 1)], driverEnv);
    await waitFor(async () => (await fetch(`${DRIVER_URL}/status`)).ok, {
      description: "tauri-driver",
      timeoutMs: 30_000,
    }).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${driver?.output() ?? ""}`);
    });
    session = await WebDriverSession.create(DRIVER_URL, {
      browserName: "wry",
      "tauri:options": { application: APP_BINARY },
    }).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${driver?.output() ?? ""}`);
    });
  });

  afterAll(async () => {
    await session?.quit();
    await stopProcess(driver);
    await stopProcess(remote);
    await front?.stop();
    await mock?.stop();
    if (root) await rm(root, { recursive: true, force: true });
    if (ARTIFACTS !== "" && driver) {
      await mkdir(ARTIFACTS, { recursive: true });
      await writeFile(join(ARTIFACTS, "tauri-driver.log"), driver.output());
      await writeFile(join(ARTIFACTS, "insights-server.log"), remote?.output() ?? "");
    }
  });

  it("loads the UI and asks for a profile because there are none", async () => {
    try {
      await waitForElement(".insights-brand-title");
      expect(await session.text(await waitForElement(".insights-brand-title"))).toBe("Insights for GitLab");
      expect(await session.execute<string>("return document.title")).toContain("Insights for GitLab");
      const title = await session.text(await waitForElement("#onboarding-title"));
      expect(title).toBe("Connect Insights for GitLab");
      expect(await session.execute<string>("return window.location.protocol")).toBe("tauri:");
    } catch (error) {
      await saveScreenshot("01-start").catch(() => undefined);
      throw error;
    }
  });

  it("does not register a service worker", async () => {
    const registrations = await session.executeAsync<number>(
      `const done = arguments[arguments.length - 1];
       if (!navigator.serviceWorker) { done(0); return; }
       navigator.serviceWorker.getRegistrations().then((r) => done(r.length), () => done(-1));`,
    );
    expect(registrations).toBe(0);
  });

  it("onboards a Local profile against the mock GitLab through the UI", async () => {
    try {
      await typeInto("#onboarding-gitlab-url", front.url);
      await typeInto("#onboarding-token", USER_TOKEN);
      await clickButton("Validate");
      await waitForText("Signed in as Alice Example", "the token validation result");

      await typeInto("#onboarding-search", "web");
      await clickButton("Search");
      await waitForElement('ul[aria-label="Matching projects"] input[type="checkbox"]');
      expect(await session.execute<string[]>(
        `return Array.from(document.querySelectorAll('ul[aria-label="Matching projects"] li')).map((e) => e.textContent)`,
      )).toEqual(["acme/web"]);
      await clickElement('ul[aria-label="Matching projects"] input[type="checkbox"]');
      await waitForText("1 project selected", "the project selection");
      await clickButton("Save");
    } catch (error) {
      await saveScreenshot("02-onboarding").catch(() => undefined);
      throw error;
    }
  });

  it("renders the mock's issues after the first sync and shows fresh data", async () => {
    try {
      await waitFor(async () => ((await issueTitles()).some((t) => t.includes(WEB_ISSUE)) ? true : null), {
        description: `issue "${WEB_ISSUE}" in the dashboard`,
        timeoutMs: 60_000,
      });
      const pill = await waitForFreshPill();
      expect(pill.label).toMatch(/^Data freshness: Updated /);
      expect(await session.exists("#onboarding-title")).toBe(false);
      expect(mock.requestsTo(/\/issues$|\/api\/graphql$/).length).toBeGreaterThan(0);
      const asUser = mock.requests.filter((r) => r.path.startsWith("/api/") && r.token !== null);
      expect(asUser.every((r) => r.token === USER_TOKEN)).toBe(true);
    } catch (error) {
      await saveScreenshot("03-dashboard").catch(() => undefined);
      throw error;
    }
  });

  it("opens external links in the system browser and never navigates the window away", async () => {
    try {
      await clickElement(".issue-title-text");
      const link = await waitForElement("a.issue-drawer-link");
      const href = (await session.property(link, "href")) as string;
      expect(href).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/.+\/-\/issues\/\d+$/);
      expect(await session.property(link, "target")).toBe("_blank");

      await session.click(link);
      await waitForOpened(href);
      expect(await session.execute<string>("return window.location.href")).toMatch(/^tauri:\/\/localhost\//);
      expect(await session.exists(".insights-brand-title")).toBe(true);

      // Neither a script navigation nor a new window may leave the app; both go to the browser.
      const away = `${remoteUrl}/navigated-away`;
      await session.execute(`window.location.assign(arguments[0])`, [away]);
      await waitForOpened(away);
      const popup = `${remoteUrl}/new-window`;
      // WebKit allows `window.open` only from a user gesture, so click a button that calls it.
      await session.execute(
        `const button = document.createElement("button");
         button.id = "e2e-popup";
         button.textContent = "popup";
         button.style.cssText = "position:fixed;top:0;left:0;z-index:99999";
         button.addEventListener("click", () => window.open(arguments[0], "_blank"));
         document.body.append(button);`,
        [popup],
      );
      await clickElement("#e2e-popup");
      await session.execute(`document.getElementById("e2e-popup")?.remove()`);
      await waitForOpened(popup);
      expect(await session.execute<string>("return window.location.protocol")).toBe("tauri:");
      expect(await session.exists(".insights-brand-title")).toBe(true);
      expect((await openedUrls()).filter((url) => !url.startsWith("http"))).toEqual([]);

      await clickElement('button[aria-label="Close issue details"]');
    } catch (error) {
      await saveScreenshot("03b-external-links").catch(() => undefined);
      throw error;
    }
  });

  it("stores the database on disk and the token only in the keychain", async () => {
    const profilesText = await readFile(join(appDataDir, "profiles.json"), "utf8");
    expect(profilesText).not.toContain(USER_TOKEN);
    const file = JSON.parse(profilesText) as { profiles: { id: string; kind: string; projectIds: number[] }[]; active: string };
    expect(file.profiles).toHaveLength(1);
    expect(file.profiles[0]).toMatchObject({ kind: "local", projectIds: [99] });
    profileId = file.profiles[0]?.id ?? "";
    expect(file.active).toBe(profileId);
    expect(existsSync(join(appDataDir, "profiles", profileId, "insights.db"))).toBe(true);

    const { stdout } = await run("secret-tool", ["lookup", "service", KEYCTL_SERVICE, "username", `token.${profileId}`]);
    expect(stdout).toBe(USER_TOKEN);
  });

  it("keeps syncing after the WebView is reloaded mid-sync", async () => {
    try {
      // Reload while a collector run is in progress: the old connection must not keep the database locked.
      front.delayMs = 700;
      const before = front.forwarded;
      await runSyncFromUi();
      await waitFor(async () => front.forwarded > before, { description: "the collector to reach GitLab" });
      await session.refresh();
      front.delayMs = 0;

      await waitForElement("button.sync-pill", 60_000);
      await waitFor(async () => ((await issueTitles()).some((t) => t.includes(WEB_ISSUE)) ? true : null), {
        description: "the dashboard after the reload",
        timeoutMs: 60_000,
      });
      expect(await session.exists("#onboarding-title")).toBe(false);

      const issue = mock.dataset.projects.find((p) => p.id === 99)?.issues.find((i) => i.title.includes(WEB_ISSUE));
      expect(issue).toBeDefined();
      mock.updateIssue(99, issue?.iid ?? 0, { title: NEW_TITLE });

      await runSyncFromUi();
      await waitFor(async () => ((await issueTitles()).includes(NEW_TITLE) ? true : null), {
        description: "the renamed issue after a sync following the reload",
        timeoutMs: 90_000,
      });
      await closeAdminDialog();
    } catch (error) {
      await saveScreenshot("05-reload").catch(() => undefined);
      throw error;
    }
  });

  it("recovers when the reload leaves a write transaction open on the database", async () => {
    try {
      // A page that goes away without `pagehide` (a crash, or a reload mid-transaction) leaves its
      // connection and its write lock in Rust. Do that on purpose through the real IPC.
      await session.executeAsync(
        `const done = arguments[arguments.length - 1];
         const invoke = window.__TAURI_INTERNALS__.invoke;
         invoke("sql_open", { profileId: arguments[0] })
           .then((handle) => invoke("sql_exec", { handle, sql: "BEGIN IMMEDIATE" }))
           .then(() => done(true), (error) => done(String(error)));`,
        [profileId],
      );
      await session.refresh();
      await waitForElement("button.sync-pill", 60_000);

      const issue = mock.dataset.projects.find((p) => p.id === 99)?.issues.find((i) => i.title === NEW_TITLE);
      expect(issue).toBeDefined();
      const title = `${NEW_TITLE}, again`;
      mock.updateIssue(99, issue?.iid ?? 0, { title });
      await runSyncFromUi();
      await waitFor(async () => ((await issueTitles()).includes(title) ? true : null), {
        description: "a sync to write to the database after the leaked transaction",
        timeoutMs: 30_000,
      });
      await closeAdminDialog();
    } catch (error) {
      await saveScreenshot("05b-leaked-transaction").catch(() => undefined);
      throw error;
    }
  });

  it("shows the whole Add-profile dialog inside the window", async () => {
    await clickElement("button.profile-badge");
    await clickButton("Add profile");
    const box = await waitFor(
      () =>
        session.execute<{ top: number; bottom: number; height: number } | null>(
          `const r = document.querySelector(".settings-modal")?.getBoundingClientRect();
           return r ? { top: r.top, bottom: r.bottom, height: window.innerHeight } : null;`,
        ),
      { description: "the Add-profile dialog" },
    );
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(box.height);
    expect(await session.execute<boolean>(`return document.querySelector(".settings-modal")?.closest(".insights-topbar") === null`)).toBe(true);
    await session.keys("\uE00C");
    await waitFor(async () => !(await session.exists(".settings-modal")), { description: "the dialog to close" });
  });

  it("switches to a Remote profile and shows the server's dashboard", async () => {
    try {
      await clickElement("button.profile-badge");
      await clickButton("Add profile");
      await waitForText("Add profile", "the add-profile dialog");
      await clickButton("Connect to an Insights server");
      await typeInto("#onboarding-server-url", remoteUrl);
      await typeInto("#onboarding-name", "e2e server");
      await clickButton("Save");

      await waitFor(
        async () => {
          const badge = await session.text(await waitForElement("button.profile-badge"));
          return badge === `Remote · ${new URL(remoteUrl).host}` ? badge : null;
        },
        { description: "the Remote profile to become active", timeoutMs: 30_000 },
      );
      // The seeded server shows its own issues, not the mock's.
      await waitFor(
        async () => {
          const titles = await issueTitles();
          return titles.length > 0 && !titles.some((t) => t.includes(WEB_ISSUE)) ? titles : null;
        },
        { description: "the Remote profile's seeded issues", timeoutMs: 60_000 },
      );
      expect(await session.exists("#onboarding-title")).toBe(false);
      const profiles = JSON.parse(await readFile(join(appDataDir, "profiles.json"), "utf8")) as {
        profiles: { kind: string }[];
      };
      expect(profiles.profiles.map((p) => p.kind).sort()).toEqual(["local", "remote"]);
    } catch (error) {
      await saveScreenshot("06-remote").catch(() => undefined);
      throw error;
    }
  });
});
