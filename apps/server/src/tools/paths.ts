/** Locations shared by the command line tools. */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/** `src/tools` and `dist/tools` are both four levels below the repository root. */
export const repoPath = (relative: string): string =>
  fileURLToPath(new URL(`../../../../${relative}`, import.meta.url));

export const DB_FILE_NAME = "insights.db";

/** `DATA_DIR` or `data`, like the server. */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.DATA_DIR || "data");
}

export function defaultTemplateRulesDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.INSIGHTS_RULES_TEMPLATE || repoPath("packages/core/templates/rules"));
}

/** Whether the module at `metaUrl` is the script node was started with (also through a symlink). */
export function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}
