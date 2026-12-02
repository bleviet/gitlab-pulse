/** `SEED_LOCAL_DATA=true` startup seeding of a fresh evaluation instance. */

import { readdirSync } from "node:fs";
import { join } from "node:path";

import type { SqlDriver } from "@insights-for-gitlab/core";

import { seedDatabase } from "./seed.js";

const STARTUP_ISSUE_COUNT = 1000;
const LEGACY_ISSUES_FILE = /^issues_.+\.parquet$/;

export interface SeedGuard {
  dataDir: string;
  /** `GITLAB_TOKEN` or `PROJECT_IDS` is set, so the instance is meant to hold live data. */
  liveConfigured: boolean;
}

function hasLegacyParquet(dataDir: string): boolean {
  try {
    return readdirSync(join(dataDir, "processed")).some((name) => LEGACY_ISSUES_FILE.test(name));
  } catch {
    return false;
  }
}

/**
 * Seeds `--count 1000 --inject-errors` synthetic issues into a fresh instance.
 * Real data is never mixed with synthetic data, so seeding is skipped when
 * the database has a project or an issue, when `<dataDir>/processed/issues_*.parquet`
 * exists (the Parquet files of a deployment from before the TypeScript server,
 * which has not synced into `insights.db` yet), or when GitLab access is configured.
 * The schema must exist.
 *
 * @returns Whether data was seeded.
 */
export async function seedIfEmpty(
  driver: SqlDriver,
  guard: SeedGuard,
  log: (message: string) => void = console.log,
): Promise<boolean> {
  log("SEED_LOCAL_DATA is enabled. Checking if local data is needed...");
  const skip = async (): Promise<string | null> => {
    if ((await driver.query("SELECT 1 FROM projects LIMIT 1")).length > 0) return "the database already has a project";
    if ((await driver.query("SELECT 1 FROM issues LIMIT 1")).length > 0) return "the database already has issues";
    if (hasLegacyParquet(guard.dataDir)) return `${join(guard.dataDir, "processed")}/issues_*.parquet exists`;
    if (guard.liveConfigured) return "GITLAB_TOKEN or PROJECT_IDS is configured";
    return null;
  };
  const reason = await skip();
  if (reason !== null) {
    log(`Skipping synthetic generation: ${reason}.`);
    return false;
  }
  log("No data found. Seeding synthetic test data...");
  await seedDatabase(driver, { count: STARTUP_ISSUE_COUNT, injectErrors: true });
  return true;
}
