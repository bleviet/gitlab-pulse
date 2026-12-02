// Runs the packaged extension in a real VS Code (an Extension Development Host).
//
//   node test-integration/run.mjs                  prepare, then run
//   node test-integration/run.mjs --prepare-only   build, package, bundle the tests, download VS Code
//   node test-integration/run.mjs --no-prepare     run what a previous prepare produced (needs no write access to the repo)
//
// The run installs the .vsix into a throwaway extensions directory, so what the editor loads
// is the packaged file set, and uses a throwaway user-data directory, so nothing of an installed
// VS Code is read or changed. It needs a display; on a headless machine run it under `xvfb-run`
// or use run-in-docker.sh.
//
// Environment:
//   VSCODE_TEST_VERSION   VS Code to download (default: the pinned minimum, see below)
//   VSCODE_TEST_CACHE     where VS Code is cached (default: apps/vscode/.vscode-test)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  downloadAndUnzipVSCode,
  resolveCliArgsFromVSCodeExecutablePath,
  runTests,
} from "@vscode/test-electron";
import { build } from "esbuild";

/** The oldest VS Code the extension supports (`engines.vscode` in package.json). */
const PINNED_VSCODE_VERSION = "1.101.2";
const EXTENSION_ID = "bahonavi.insights-for-gitlab";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const repo = join(root, "..", "..");
const compiled = join(here, "dist");
const cachePath = process.env.VSCODE_TEST_CACHE ?? join(root, ".vscode-test");
const version = process.env.VSCODE_TEST_VERSION ?? PINNED_VSCODE_VERSION;
const args = new Set(process.argv.slice(2));

function npm(...params) {
  execFileSync("npm", params, { cwd: repo, stdio: "inherit" });
}

async function prepare() {
  npm("run", "build", "-w", "@insights-for-gitlab/vscode");
  npm("run", "build", "-w", "@insights-for-gitlab/server");
  npm("run", "package", "-w", "@insights-for-gitlab/vscode");
  await rm(compiled, { recursive: true, force: true });
  await build({
    entryPoints: [join(here, "suite/index.ts"), join(here, "suite/suite.test.ts")],
    outdir: compiled,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: "inline",
    // `vscode` is the editor's, mocha is loaded from node_modules, node:sqlite is probed at run time.
    external: ["vscode", "mocha", "node:sqlite"],
    tsconfig: join(root, "tsconfig.json"),
    logLevel: "info",
  });
  await mkdir(cachePath, { recursive: true });
  const executable = await downloadAndUnzipVSCode({ version, cachePath });
  console.log(`VS Code ${version}: ${executable}`);
  return executable;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Starts apps/server on a temp DATA_DIR with seeded data and no GitLab configuration. */
async function startServer(dataDir) {
  const entry = join(repo, "apps/server/dist/index.js");
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run without --no-prepare first.`);
  const port = await freePort();
  const env = { ...process.env };
  for (const key of ["GITLAB_URL", "GITLAB_TOKEN", "GITLAB_DEFAULT_USER_TOKEN", "PROJECT_IDS"]) delete env[key];
  Object.assign(env, {
    DATA_DIR: dataDir,
    HOST: "127.0.0.1",
    PORT: String(port),
    SEED_LOCAL_DATA: "true",
    SYNC_INTERVAL_MINUTES: "",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  });
  const child = spawn(process.execPath, [entry], { cwd: dataDir, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk.toString("utf8")).slice(-10_000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (exited) throw new Error(`apps/server exited before it became healthy:\n${output}`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return { url, stop: () => stop(child) };
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  child.kill("SIGKILL");
  throw new Error(`apps/server did not become healthy:\n${output}`);
}

function stop(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
  });
}

// No GPU or large /dev/shm in a container; no keyring, so SecretStorage uses its plain-text store.
const EDITOR_FLAGS = ["--disable-gpu", "--disable-dev-shm-usage", "--password-store=basic"];

/**
 * The editor's CLI, started as `bin/code` does but without that wrapper, which
 * stops to ask for confirmation under WSL.
 */
function cliCommand(executable) {
  return process.platform === "linux" ? executable : resolveCliArgsFromVSCodeExecutablePath(executable)[0];
}

function cliArguments(executable) {
  return process.platform === "linux"
    ? [join(dirname(executable), "resources/app/out/cli.js")]
    : resolveCliArgsFromVSCodeExecutablePath(executable).slice(1);
}

async function run(executable) {
  const work = await mkdtemp(join(tmpdir(), "insights-vscode-it-"));
  const userDataDir = join(work, "user-data");
  const extensionsDir = join(work, "extensions");
  const workspace = join(work, "workspace");
  const serverData = join(work, "server-data");
  await Promise.all([workspace, serverData].map((dir) => mkdir(dir, { recursive: true })));
  const isolation = [`--user-data-dir=${userDataDir}`, `--extensions-dir=${extensionsDir}`];

  const { version: extensionVersion } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const vsix = join(root, `insights-for-gitlab-${extensionVersion}.vsix`);
  const install = spawnSync(cliCommand(executable), [...cliArguments(executable), ...isolation, "--install-extension", vsix, "--force"], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  process.stdout.write(install.stdout ?? "");
  process.stderr.write(install.stderr ?? "");
  if (install.status !== 0) throw new Error(`Installing ${vsix} failed (exit ${String(install.status)}).`);
  const installed = readdirSync(extensionsDir).find((name) => name.startsWith(`${EXTENSION_ID}-`));
  if (installed === undefined) throw new Error(`${EXTENSION_ID} is not in ${extensionsDir} after the install.`);

  const server = await startServer(serverData);
  try {
    await runTests({
      vscodeExecutablePath: executable,
      extensionDevelopmentPath: join(extensionsDir, installed),
      extensionTestsPath: join(compiled, "index.cjs"),
      extensionTestsEnv: {
        INSIGHTS_IT_USER_DATA_DIR: userDataDir,
        INSIGHTS_IT_REMOTE_URL: server.url,
        ...(process.env.INSIGHTS_IT_SCREENSHOT_DIR ? { INSIGHTS_IT_SCREENSHOT_DIR: process.env.INSIGHTS_IT_SCREENSHOT_DIR } : {}),
      },
      launchArgs: [workspace, ...isolation, ...EDITOR_FLAGS],
    });
  } finally {
    await server.stop();
    await rm(work, { recursive: true, force: true });
  }
}

const executable = args.has("--no-prepare")
  ? await downloadAndUnzipVSCode({ version, cachePath })
  : await prepare();
if (!args.has("--prepare-only")) await run(executable);
