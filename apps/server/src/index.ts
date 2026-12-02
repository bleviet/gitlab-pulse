/** Process entry point: builds the engine from the environment and serves the app. */

import { mkdirSync, readFileSync } from "node:fs";

import { serve } from "@hono/node-server";

import { InsightsEngine } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { loadDotenv } from "./dotenv.js";
import { closeServer, trackSyncRuns } from "./shutdown.js";
import { seedIfEmpty } from "./tools/seedIfEmpty.js";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const REQUEST_GRACE_MS = 10_000;
const SYNC_GRACE_MS = 30_000;

function packageVersion(): string {
  const url = new URL("../package.json", import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig(process.env);
  const version = packageVersion();

  mkdirSync(config.dataDir, { recursive: true });
  const driver = new NodeSqliteDriver(config.dbPath);
  const reconcileIntervalMs =
    config.fullSyncIntervalHours === null ? null : config.fullSyncIntervalHours * MS_PER_HOUR;
  const engine = new InsightsEngine({
    driver,
    ruleFiles: new NodeRuleFileStore(config.rulesDir),
    templateRules: new NodeRuleFileStore(config.rulesTemplateDir),
    fetch: globalThis.fetch,
    gitlab: { baseUrl: config.gitlabUrl, token: config.gitlabToken },
    projectIds: config.projectIds,
    version,
    reconcileIntervalMs,
  });
  await engine.init();
  if (config.seedLocalData) {
    const liveConfigured = config.gitlabToken !== null || config.projectIds.length > 0;
    await seedIfEmpty(driver, { dataDir: config.dataDir, liveConfigured });
  }
  const syncs = trackSyncRuns(engine);
  const shutdownController = new AbortController();

  const app = createApp(engine, {
    gitlabToken: config.gitlabToken,
    defaultUserToken: config.defaultUserToken,
    adminPassword: config.adminPassword,
    uiDist: config.uiDist,
    version,
    mcpAllowedOrigins: config.mcpAllowedOrigins,
    shutdownSignal: shutdownController.signal,
  });

  if (config.syncIntervalMinutes !== null) {
    engine.startScheduler({
      intervalMs: config.syncIntervalMinutes * MS_PER_MINUTE,
      reconcileIntervalMs,
    });
  }

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    const host = info.family === "IPv6" ? `[${info.address}]` : info.address;
    console.log(`Insights for GitLab ${version} listening on http://${host}:${info.port}`);
  });

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log("Shutting down: finishing requests and the running sync (signal again to force).");
    engine.stopScheduler();
    shutdownController.abort();
    if (!(await closeServer(server, REQUEST_GRACE_MS))) console.warn("Cut connections that did not finish in time.");
    if (!(await syncs.idle(SYNC_GRACE_MS))) console.warn("A sync was still running at shutdown.");
    driver.close();
    process.exit(0);
  };
  const onSignal = (): void => {
    void shutdown();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
});
