/**
 * Start/stop helpers for the server under test (`apps/server`). Each instance
 * gets an isolated temporary data directory; the repository's own `data/` is
 * never used. Processes run in their own process group so a failed run cannot
 * leave stragglers behind.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ApiClient } from "./http.js";
import type { Reply } from "./http.js";
import { SERVER_TOKEN } from "./dataset.js";

export const ADMIN_PASSWORD = "contract-admin-pw";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "..", "..", "..");
const TS_ENTRY = join(REPO_ROOT, "apps", "server", "dist", "index.js");
const RULES_TEMPLATE = join(REPO_ROOT, "packages", "core", "templates", "rules");

const HEALTH_TIMEOUT_MS = 90_000;
const STOP_TIMEOUT_MS = 10_000;

/** Why the server cannot run here, or null when it can. */
export function unavailableReason(): string | null {
  return existsSync(TS_ENTRY)
    ? null
    : `apps/server is not built (${TS_ENTRY} is missing); run \`npm run build -w @insights-for-gitlab/server\``;
}

export interface StartOptions {
  gitlabUrl: string;
  /** Server token for collection and read fallback. Default: the mock's server token. */
  gitlabToken?: string;
  /** `PROJECT_IDS` value; an empty string means unset. Default `99,101`. */
  projectIds?: string;
  adminPassword?: string;
  defaultUserToken?: string;
  syncIntervalMinutes?: string;
  fullSyncIntervalHours?: string;
  /** Reuse an existing server directory (a restart on the same data). */
  rootDir?: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });
}

/** Stub SPA build: enough files to exercise static serving and the fallback. */
async function writeUiDist(dir: string): Promise<void> {
  await mkdir(join(dir, "assets"), { recursive: true });
  await mkdir(join(dir, "static"), { recursive: true });
  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><html><head><title>Insights for GitLab contract UI</title></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>\n',
  );
  await writeFile(join(dir, "assets", "app.js"), `${"console.log('contract ui bundle');\n".repeat(200)}`);
  await writeFile(join(dir, "assets", "app.css"), "body { margin: 0; }\n");
  await writeFile(join(dir, "static", "font.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 2, 3]));
  await writeFile(join(dir, "favicon.ico"), Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 24, 0]));
}

const CONFIG_KEYS = [
  "GITLAB_URL",
  "GITLAB_TOKEN",
  "GITLAB_DEFAULT_USER_TOKEN",
  "PROJECT_IDS",
  "ADMIN_PASSWORD",
  "HOST",
  "PORT",
  "DATA_DIR",
  "SYNC_INTERVAL_MINUTES",
  "FULL_SYNC_INTERVAL_HOURS",
  "SEED_LOCAL_DATA",
  "INSIGHTS_RULES_TEMPLATE",
  "INSIGHTS_UI_DIST",
  "INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD",
];

const live = new Set<ChildProcess>();

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
}

process.on("exit", () => {
  for (const child of live) killGroup(child, "SIGKILL");
});

/** A running server instance and the directory that holds its data. */
export class ServerHandle {
  readonly client: ApiClient;
  private child: ChildProcess | null = null;
  private output = "";

  private constructor(
    readonly rootDir: string,
    readonly baseUrl: string,
    private readonly port: number,
    private readonly options: StartOptions,
    private readonly ownsRoot: boolean,
  ) {
    this.client = new ApiClient(baseUrl);
  }

  /** Directory the server keeps its data in (`DATA_DIR`). */
  get dataDir(): string {
    return join(this.rootDir, "data");
  }

  get logs(): string {
    return this.output;
  }

  static async start(options: StartOptions): Promise<ServerHandle> {
    const reason = unavailableReason();
    if (reason) throw new Error(`server unavailable: ${reason}`);
    const ownsRoot = options.rootDir === undefined;
    const rootDir = options.rootDir ?? (await mkdtemp(join(tmpdir(), "insights-contract-")));
    const port = await freePort();
    const handle = new ServerHandle(rootDir, `http://127.0.0.1:${port}`, port, options, ownsRoot);
    try {
      await handle.prepare();
      await handle.spawnAndWait();
    } catch (error) {
      await handle.stop();
      throw error;
    }
    return handle;
  }

  private async prepare(): Promise<void> {
    await writeUiDist(join(this.rootDir, "ui"));
    await mkdir(this.dataDir, { recursive: true });
  }

  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of CONFIG_KEYS) delete env[key];
    const { options } = this;
    Object.assign(env, {
      GITLAB_URL: options.gitlabUrl,
      GITLAB_TOKEN: options.gitlabToken ?? SERVER_TOKEN,
      // Empty values (not absent ones) stop the server's `.env` loader from filling them in.
      PROJECT_IDS: options.projectIds ?? "99,101",
      ADMIN_PASSWORD: options.adminPassword ?? ADMIN_PASSWORD,
      GITLAB_DEFAULT_USER_TOKEN: options.defaultUserToken ?? "",
      SYNC_INTERVAL_MINUTES: options.syncIntervalMinutes ?? "",
      FULL_SYNC_INTERVAL_HOURS: options.fullSyncIntervalHours ?? "",
      HOST: "127.0.0.1",
      PORT: String(this.port),
      INSIGHTS_UI_DIST: join(this.rootDir, "ui"),
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      TZ: "UTC",
      DATA_DIR: this.dataDir,
      INSIGHTS_RULES_TEMPLATE: RULES_TEMPLATE,
    });
    return env;
  }

  private async spawnAndWait(): Promise<void> {
    const env = this.env();
    const child = spawn(process.execPath, [TS_ENTRY], {
      cwd: this.rootDir,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    live.add(child);
    const collect = (chunk: Buffer): void => {
      this.output = (this.output + chunk.toString("utf8")).slice(-20_000);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    let exited: number | null | undefined;
    child.once("exit", (code) => {
      exited = code;
      live.delete(child);
    });

    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exited !== undefined) {
        throw new Error(`server exited with code ${String(exited)} before becoming healthy:\n${this.output}`);
      }
      try {
        const response = await fetch(`${this.baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (response.ok) return;
      } catch {
        // Not listening yet.
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not become healthy within ${HEALTH_TIMEOUT_MS} ms:\n${this.output}`);
  }

  /** Stops the process group; removes the data directory unless it was supplied. */
  async stop(options: { keepData?: boolean } = {}): Promise<void> {
    await this.halt();
    if (this.ownsRoot && !options.keepData) await rm(this.rootDir, { recursive: true, force: true });
  }

  private async halt(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child) return;
    const done = new Promise<void>((resolveExit) => {
      if (child.exitCode !== null || child.signalCode !== null) resolveExit();
      else child.once("exit", () => resolveExit());
    });
    killGroup(child, "SIGTERM");
    const timer = setTimeout(() => killGroup(child, "SIGKILL"), STOP_TIMEOUT_MS);
    await done;
    clearTimeout(timer);
    killGroup(child, "SIGKILL");
    live.delete(child);
  }

  /** Restarts the process on the same data directory with other options. */
  async restart(overrides: Partial<StartOptions>): Promise<ServerHandle> {
    await this.halt();
    return ServerHandle.start({ ...this.options, ...overrides, rootDir: this.rootDir });
  }

  /** Logs in as admin on `client` and returns the login reply. */
  async login(client: ApiClient = this.client): Promise<Reply> {
    const reply = await client.login(this.options.adminPassword ?? ADMIN_PASSWORD);
    if (reply.status !== 200) throw new Error(`admin login failed: ${reply.status} ${reply.text}`);
    return reply;
  }

  /** Loads the initial data from the mock GitLab: one pipeline behind `run/collector`. */
  async syncFromGitLab(): Promise<Reply[]> {
    await this.login();
    const collector = await this.client.post("/api/admin/run/collector");
    this.assertJob(collector, "collector");
    return [collector];
  }

  private assertJob(reply: Reply, step: string): void {
    const body = reply.json as { success?: unknown; stderr?: unknown } | null;
    if (reply.status !== 200 || body?.success !== true) {
      throw new Error(
        `${step} failed: ${reply.status} ${reply.text.slice(0, 2000)}\nserver logs:\n${this.output}`,
      );
    }
  }
}

export const startServer = (options: StartOptions): Promise<ServerHandle> => ServerHandle.start(options);
