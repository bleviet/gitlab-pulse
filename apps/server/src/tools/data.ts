#!/usr/bin/env node
/**
 * Terminal manager for local synthetic project data, operating on
 * `<data dir>/insights.db`.
 */

import "./quietWarnings.js";

import { existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { InsightsEngine, migrate } from "@insights-for-gitlab/core";
import type { SqlDriver } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { UsageError, parseFloatValue, parseInteger, parseProjectIds, runTool } from "./cli.js";
import { DB_FILE_NAME, defaultDataDir, defaultTemplateRulesDir, isMainModule } from "./paths.js";
import { assertNoSyncedProjects, deleteProjectData, discoverLocalProjects, findSyncedProjects } from "./projectData.js";
import type { DeletedProject, LocalProjectSummary } from "./projectData.js";
import {
  DEFAULT_ASSIGNMENT_RATE,
  DEFAULT_DASHBOARD_URL_BASE,
  DEFAULT_MAX_TEAM_MEMBERS,
  SEED_FLAG_OPTIONS,
  seedDatabase,
  seedInputFromFlags,
} from "./seed.js";
import type { SeedInput } from "./seed.js";

export { discoverLocalProjects } from "./projectData.js";
export type { LocalProjectSummary } from "./projectData.js";

export interface DeleteOptions {
  /** `--clear-analytics`: analytics are derived on read, so this only adds a note. */
  clearAnalytics?: boolean;
  /** Reset the sync cursors of every remaining project, so the next sync starts from scratch. */
  clearState?: boolean;
}

export interface ProcessResult {
  valid: number;
  quality: number;
}

const ACTIONS = ["menu", "list", "seed", "delete", "delete-all", "process", "reset"] as const;
type Action = (typeof ACTIONS)[number];

/** Opens `<dataDir>/insights.db`, creating the directory and schema. */
export async function openDatabase(dataDir: string): Promise<NodeSqliteDriver> {
  mkdirSync(dataDir, { recursive: true });
  const driver = new NodeSqliteDriver(join(dataDir, DB_FILE_NAME));
  await migrate(driver);
  return driver;
}

async function resetSyncState(driver: SqlDriver): Promise<number> {
  const result = await driver.run(
    `UPDATE projects SET last_issue_updated_at = NULL, last_sync_at = NULL,
       last_reconciled_at = NULL, labels_etag = NULL, milestones_etag = NULL,
       last_delta_count = 0, last_error = NULL`,
  );
  return result.changes;
}

/**
 * Deletes the stored data of the projects.
 *
 * @returns Human-readable lines describing what was removed.
 */
export async function deleteLocalProjects(
  driver: SqlDriver,
  projectIds: readonly number[],
  options: DeleteOptions = {},
): Promise<string[]> {
  const removed: string[] = (await deleteProjectData(driver, projectIds)).map(describeDeleted);
  if (options.clearAnalytics && removed.length > 0) {
    removed.push("analytics: derived on read, nothing stored to clear");
  }
  if (options.clearState) {
    const reset = await resetSyncState(driver);
    if (reset > 0) removed.push(`sync state of ${reset} remaining project(s) reset`);
  }
  return removed;
}

function describeDeleted(project: DeletedProject): string {
  return `project ${project.projectId}: ${project.issues} issues, ${project.milestones} milestones, ${project.labels} labels`;
}

/** Re-derives the dashboard from the stored issues with the active rules and counts the outcome. */
export async function rebuildAnalytics(
  driver: SqlDriver,
  rulesDir: string,
  templateRulesDir: string = defaultTemplateRulesDir(),
): Promise<ProcessResult> {
  const engine = new InsightsEngine({
    driver,
    ruleFiles: new NodeRuleFileStore(rulesDir),
    templateRules: new NodeRuleFileStore(templateRulesDir),
    fetch: globalThis.fetch,
    gitlab: { baseUrl: "", token: null },
    projectIds: [],
    version: "data-tool",
  });
  const payload = await engine.getDashboard();
  return {
    valid: payload.issues.length,
    quality: payload.issues.filter((issue) => issue.quality_signals.length > 0).length,
  };
}

/** Seeds the projects; refuses to replace synced ones unless `force`. */
export async function runSeedAction(
  driver: SqlDriver,
  projectIds: readonly number[],
  input: SeedInput,
  force = false,
): Promise<void> {
  await assertNoSyncedProjects(driver, projectIds, force);
  await seedDatabase(driver, { ...input, projectIds });
}

/** Deletes the projects (clearing sync state), reseeds them, and rebuilds analytics. */
export async function runResetAction(
  driver: SqlDriver,
  projectIds: readonly number[],
  input: SeedInput,
  rulesDir: string,
  force = false,
): Promise<ProcessResult> {
  await assertNoSyncedProjects(driver, projectIds, force);
  await deleteLocalProjects(driver, projectIds, { clearAnalytics: true, clearState: true });
  await runSeedAction(driver, projectIds, input, true);
  return rebuildAnalytics(driver, rulesDir);
}

export function formatProjectTable(projects: readonly LocalProjectSummary[], dbPath: string): string {
  if (projects.length === 0) return `\nNo projects with issues detected in ${dbPath}.`;
  const lines = [
    "\nDetected projects:",
    "project_id | issues | opened | closed | assigned | unique_assignees | source",
    "-".repeat(78),
    ...projects.map(
      (p) =>
        `${String(p.projectId).padEnd(10)} | ${String(p.issueCount).padEnd(6)} | ${String(p.openCount).padEnd(6)} | ` +
        `${String(p.closedCount).padEnd(6)} | ${String(p.assignedCount).padEnd(8)} | ` +
        `${String(p.uniqueAssignees).padEnd(16)} | ${p.source}`,
    ),
    `\nDatabase: ${dbPath}`,
  ];
  return lines.join("\n");
}

function formatRemoved(removed: readonly string[]): string {
  return removed.length === 0 ? "\nNo matching local data was removed." : `\nRemoved:\n${removed.map((r) => `- ${r}`).join("\n")}`;
}

const formatProcessed = (result: ProcessResult): string =>
  `\nProcessing complete: ${result.valid} valid, ${result.quality} quality issues`;

interface Context {
  driver: SqlDriver;
  dbPath: string;
  rulesDir: string;
}

class EndOfInput extends Error {
  override name = "EndOfInput";
}

/** Interactive prompts; `ask` is injectable so tests can script the answers. */
export type Ask = (question: string) => Promise<string>;

async function promptBool(ask: Ask, prompt: string, fallback: boolean): Promise<boolean> {
  const raw = (await ask(`${prompt} [${fallback ? "Y/n" : "y/N"}]: `)).trim().toLowerCase();
  return raw === "" ? fallback : raw === "y" || raw === "yes";
}

async function promptInt(ask: Ask, prompt: string, fallback: number, minimum: number): Promise<number> {
  const raw = (await ask(`${prompt} [${fallback}]: `)).trim();
  const value = parseInteger(prompt, raw === "" ? undefined : raw, fallback);
  if (value < minimum) throw new UsageError(`${prompt} must be at least ${minimum}`);
  return value;
}

async function promptFloat(ask: Ask, prompt: string, fallback: number, minimum: number, maximum: number): Promise<number> {
  const raw = (await ask(`${prompt} [${fallback}]: `)).trim();
  const value = parseFloatValue(prompt, raw === "" ? undefined : raw, fallback);
  if (value < minimum || value > maximum) throw new UsageError(`${prompt} must be between ${minimum} and ${maximum}`);
  return value;
}

/** Asks before replacing synced projects; returns whether to go ahead. */
async function confirmReplacingSynced(
  ask: Ask,
  driver: SqlDriver,
  projectIds: readonly number[],
  out: (text: string) => void,
): Promise<boolean> {
  const synced = await findSyncedProjects(driver, projectIds);
  if (synced.length === 0) return true;
  if (await promptBool(ask, `Project(s) ${synced.join(", ")} hold data synced from GitLab. Replace it with synthetic data?`, false)) {
    return true;
  }
  out("\nCancelled.");
  return false;
}

async function promptSeedOptions(
  ask: Ask,
  projects: readonly LocalProjectSummary[],
): Promise<{ projectIds: number[]; input: SeedInput }> {
  const defaultIds = projects.map((p) => p.projectId).join(",") || "101,102,103";
  const projectIds = parseProjectIds((await ask(`Project IDs [${defaultIds}]: `)).trim() || defaultIds);
  const count = await promptInt(ask, "Issue count", 1000, 1);
  const injectErrors = await promptBool(ask, "Inject quality errors?", false);
  const seedValue = (await ask("Random seed [blank for random]: ")).trim();
  const assignmentRate = await promptFloat(ask, "Assignment rate (0.0 to 1.0)", DEFAULT_ASSIGNMENT_RATE, 0, 1);
  const maxTeamMembers = await promptInt(ask, "Max team members", DEFAULT_MAX_TEAM_MEMBERS, 1);
  const urlBase =
    (await ask(`Dashboard URL base [${DEFAULT_DASHBOARD_URL_BASE}]: `)).trim() || DEFAULT_DASHBOARD_URL_BASE;
  const input: SeedInput = { count, injectErrors, assignmentRate, maxTeamMembers, dashboardUrlBase: urlBase };
  if (seedValue !== "") input.seed = parseInteger("Random seed", seedValue, 0);
  return { projectIds, input };
}

async function promptProjectIds(ask: Ask, projects: readonly LocalProjectSummary[]): Promise<number[]> {
  const defaultIds = projects.map((p) => p.projectId).join(",");
  if (defaultIds === "") throw new UsageError("No local projects detected.");
  return parseProjectIds((await ask(`Project IDs [${defaultIds}]: `)).trim() || defaultIds);
}

/** The projects `delete-all` removes: the seeded ones, plus the synced ones with `includeSynced`. */
export function deletableProjectIds(projects: readonly LocalProjectSummary[], includeSynced: boolean): number[] {
  return projects.filter((p) => includeSynced || p.source === "local").map((p) => p.projectId);
}

/** The interactive menu, until "Exit" or end of input. */
export async function runInteractiveMenu(ctx: Context, ask: Ask, out: (text: string) => void = console.log): Promise<void> {
  for (;;) {
    const projects = await discoverLocalProjects(ctx.driver);
    out("\nLocal Data Manager");
    out("==================");
    out("1. List detected projects");
    out("2. Create or reseed local projects");
    out("3. Delete selected projects");
    out("4. Delete all detected projects");
    out("5. Rebuild analytics");
    out("6. Reset, reseed, and rebuild analytics");
    out("7. Exit");

    const choice = (await ask("Select an option: ")).trim();
    if (choice === "1") {
      out(formatProjectTable(projects, ctx.dbPath));
    } else if (choice === "2") {
      const { projectIds, input } = await promptSeedOptions(ask, projects);
      if (await confirmReplacingSynced(ask, ctx.driver, projectIds, out)) {
        await runSeedAction(ctx.driver, projectIds, input, true);
        out(formatProjectTable(await discoverLocalProjects(ctx.driver), ctx.dbPath));
      }
    } else if (choice === "3") {
      const projectIds = await promptProjectIds(ask, projects);
      out(formatRemoved(await deleteLocalProjects(ctx.driver, projectIds)));
    } else if (choice === "4") {
      const clearAnalytics = await promptBool(ask, "Also clear analytics output?", true);
      const clearState = await promptBool(ask, "Also clear sync state?", true);
      const synced = projects.filter((p) => p.source === "gitlab");
      const includeSynced =
        synced.length > 0 &&
        (await promptBool(ask, `Also delete synced project(s) ${synced.map((p) => p.projectId).join(", ")}?`, false));
      const ids = deletableProjectIds(projects, includeSynced);
      out(formatRemoved(await deleteLocalProjects(ctx.driver, ids, { clearAnalytics, clearState })));
    } else if (choice === "5") {
      out(formatProcessed(await rebuildAnalytics(ctx.driver, ctx.rulesDir)));
    } else if (choice === "6") {
      const { projectIds, input } = await promptSeedOptions(ask, projects);
      if (await confirmReplacingSynced(ask, ctx.driver, projectIds, out)) {
        const result = await runResetAction(ctx.driver, projectIds, input, ctx.rulesDir, true);
        out(formatProjectTable(await discoverLocalProjects(ctx.driver), ctx.dbPath));
        out(formatProcessed(result));
      }
    } else if (choice === "7") {
      out("Goodbye.");
      return;
    } else {
      out("Invalid option. Please choose 1-7.");
    }
  }
}

const USAGE = `Usage: insights-data [options]

  --action <name>           menu (default), list, seed, delete, delete-all, process, reset
  --project-ids <ids>       Comma-separated project IDs (seed, delete, reset)
  --count <n>               Number of synthetic issues to generate (default 1000)
  --inject-errors           Inject quality errors during seeding
  --stress                  Seed heavy data for performance tests (many labels, long descriptions)
  --seed <n>                Random seed for reproducibility
  --assignment-rate <r>     Ratio of issues assigned to a team member, 0.0 to 1.0 (default ${DEFAULT_ASSIGNMENT_RATE})
  --max-team-members <n>    Maximum number of distinct assignees (default ${DEFAULT_MAX_TEAM_MEMBERS})
  --dashboard-url-base <u>  Base dashboard URL for synthetic issue links (default ${DEFAULT_DASHBOARD_URL_BASE})
  --data-path <dir>         Data directory holding ${DB_FILE_NAME} (default: DATA_DIR or data)
  --rules-path <dir>        Rules directory (default: <data dir>/rules)
  --clear-analytics         Accepted for compatibility; analytics are derived on read
  --clear-state             Also reset the sync cursors of the remaining projects
  --include-synced          delete-all also deletes projects synced from GitLab (default: seeded projects only)
  --force                   Let seed and reset replace projects synced from GitLab
  -h, --help                Show this help
`;

export async function runCli(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...SEED_FLAG_OPTIONS,
      action: { type: "string" },
      "project-ids": { type: "string" },
      "data-path": { type: "string" },
      "rules-path": { type: "string" },
      "clear-analytics": { type: "boolean" },
      "clear-state": { type: "boolean" },
      "include-synced": { type: "boolean" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const action = (values.action ?? "menu") as Action;
  if (!ACTIONS.includes(action)) {
    throw new UsageError(`--action must be one of ${ACTIONS.join(", ")}, got '${values.action}'.`);
  }

  const dataDir = values["data-path"] ? resolve(values["data-path"]) : defaultDataDir();
  const dbPath = join(dataDir, DB_FILE_NAME);
  const rulesDir = values["rules-path"] ? resolve(values["rules-path"]) : join(dataDir, "rules");
  if (!existsSync(dbPath) && (action === "list" || action === "delete" || action === "delete-all" || action === "process")) {
    if (action === "process") console.log(formatProcessed({ valid: 0, quality: 0 }));
    else console.log(action === "list" ? formatProjectTable([], dbPath) : formatRemoved([]));
    return;
  }

  const driver = await openDatabase(dataDir);
  const ctx: Context = { driver, dbPath, rulesDir };
  try {
    const projectIds = values["project-ids"] ? parseProjectIds(values["project-ids"]) : [];
    const deleteOptions: DeleteOptions = {
      clearAnalytics: values["clear-analytics"] ?? false,
      clearState: values["clear-state"] ?? false,
    };

    if (action === "menu") {
      const rl = createInterface({ input: process.stdin });
      const lines = rl[Symbol.asyncIterator]();
      const ask: Ask = async (question) => {
        process.stdout.write(question);
        const line = await lines.next();
        if (line.done) throw new EndOfInput();
        return line.value;
      };
      try {
        await runInteractiveMenu(ctx, ask);
      } catch (error) {
        if (!(error instanceof EndOfInput)) throw error;
        process.stdout.write("\n");
      } finally {
        rl.close();
      }
    } else if (action === "list") {
      console.log(formatProjectTable(await discoverLocalProjects(driver), dbPath));
    } else if (action === "process") {
      console.log(formatProcessed(await rebuildAnalytics(driver, rulesDir)));
    } else if (action === "delete-all") {
      const ids = deletableProjectIds(await discoverLocalProjects(driver), values["include-synced"] ?? false);
      console.log(formatRemoved(await deleteLocalProjects(driver, ids, deleteOptions)));
    } else {
      if (projectIds.length === 0) throw new UsageError("--project-ids is required for this action");
      const input = seedInputFromFlags(values);
      if (action === "seed") {
        await runSeedAction(driver, projectIds, input, values.force ?? false);
        console.log(formatProjectTable(await discoverLocalProjects(driver), dbPath));
      } else if (action === "delete") {
        console.log(formatRemoved(await deleteLocalProjects(driver, projectIds, deleteOptions)));
      } else {
        const result = await runResetAction(driver, projectIds, input, rulesDir, values.force ?? false);
        console.log(formatProjectTable(await discoverLocalProjects(driver), dbPath));
        console.log(formatProcessed(result));
      }
    }
  } finally {
    driver.close();
  }
}

if (isMainModule(import.meta.url)) {
  runTool(runCli);
}
