#!/usr/bin/env node
/**
 * Exports the dashboard payload of deterministic synthetic data as static
 * JSON for the demo build. The data
 * is seeded into a temporary database and processed with the template rules,
 * so the output does not depend on any existing `data/` directory.
 */

import "./quietWarnings.js";

import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { InsightsEngine } from "@insights-for-gitlab/core";
import type { DashboardPayload } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { parseInteger, parseProjectIds, runTool } from "./cli.js";
import { DB_FILE_NAME, defaultTemplateRulesDir, isMainModule, repoPath } from "./paths.js";
import { DEFAULT_PROJECT_IDS, seedDatabase } from "./seed.js";

/** Where `@insights-for-gitlab/ui` `npm run build:demo` expects the payload (`BASE_URL + demo-data/dashboard.json`). */
export const DEFAULT_DEMO_OUTPUT = (): string => repoPath("packages/ui/dist-demo/demo-data/dashboard.json");

export const DEMO_DASHBOARD_URL_BASE = "https://bleviet.github.io/insights-for-gitlab/demo/";

export interface ExportDemoOptions {
  output: string;
  count?: number;
  projectIds?: readonly number[];
  seed?: number;
  dashboardUrlBase?: string;
  /** Template rules directory; defaults to `packages/core/templates/rules`. */
  rulesDir?: string;
  /** Reference time for dates and `generated_at`; defaults to the current time. */
  now?: Date;
}

/** Writes `payload` to `output` atomically (temp file + rename), creating parent directories. */
export function writePayload(payload: DashboardPayload, output: string): string {
  mkdirSync(dirname(output), { recursive: true });
  const tmpPath = `${output}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(payload), "utf8");
  renameSync(tmpPath, output);
  return output;
}

function packageVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
}

/**
 * Seeds 1000 issues with injected errors (seed 42 by default, the demo
 * workflow's settings) into a temporary database and writes the payload.
 *
 * @returns The payload that was written.
 */
export async function exportDemoPayload(options: ExportDemoOptions): Promise<DashboardPayload> {
  const workDir = mkdtempSync(join(tmpdir(), "insights-demo-"));
  const driver = new NodeSqliteDriver(join(workDir, DB_FILE_NAME));
  try {
    const seedNow = options.now ?? new Date();
    await seedDatabase(driver, {
      count: options.count ?? 1000,
      projectIds: options.projectIds ?? DEFAULT_PROJECT_IDS,
      injectErrors: true,
      seed: options.seed ?? 42,
      dashboardUrlBase: options.dashboardUrlBase ?? DEMO_DASHBOARD_URL_BASE,
      now: seedNow,
    });
    const engine = new InsightsEngine({
      driver,
      ruleFiles: new NodeRuleFileStore(join(workDir, "rules")),
      templateRules: new NodeRuleFileStore(options.rulesDir ?? defaultTemplateRulesDir()),
      fetch: globalThis.fetch,
      gitlab: { baseUrl: "", token: null },
      projectIds: [],
      version: packageVersion(),
      now: () => seedNow,
    });
    const payload = await engine.getDashboard();
    writePayload(payload, options.output);
    return payload;
  } finally {
    driver.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

const USAGE = `Usage: insights-export-demo [options]

  --output <path>           Output JSON (default: packages/ui/dist-demo/demo-data/dashboard.json)
  --count <n>               Number of issues (default 1000)
  --projects <ids>          Comma-separated project IDs (default 101,102,103)
  --seed <n>                Random seed (default 42)
  --dashboard-url-base <u>  Base URL of the issue links (default ${DEMO_DASHBOARD_URL_BASE})
  -h, --help                Show this help

Run it after \`npm run build:demo\` in packages/ui/, which empties packages/ui/dist-demo/.
`;

export async function runCli(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      output: { type: "string" },
      count: { type: "string" },
      projects: { type: "string" },
      seed: { type: "string" },
      "dashboard-url-base": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const options: ExportDemoOptions = {
    output: values.output ? resolve(values.output) : DEFAULT_DEMO_OUTPUT(),
    count: parseInteger("--count", values.count, 1000),
    seed: parseInteger("--seed", values.seed, 42),
  };
  if (values.projects) options.projectIds = parseProjectIds(values.projects);
  if (values["dashboard-url-base"]) options.dashboardUrlBase = values["dashboard-url-base"];
  await exportDemoPayload(options);
  console.log(`Wrote ${options.output}`);
}

if (isMainModule(import.meta.url)) {
  runTool(runCli);
}
