/** Server configuration from environment variables (`GITLAB_*`, `PROJECT_IDS`, `DATA_DIR`, `INSIGHTS_*`, ...). */

import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

export const DEFAULT_ADMIN_PASSWORD = "admin";
const DEFAULT_FULL_SYNC_HOURS = 24;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export interface ServerConfig {
  gitlabUrl: string;
  gitlabToken: string | null;
  defaultUserToken: string | null;
  projectIds: number[];
  adminPassword: string;
  host: string;
  port: number;
  /** Null disables the scheduler. */
  syncIntervalMinutes: number | null;
  /** Null: reconcile only when never reconciled or forced. */
  fullSyncIntervalHours: number | null;
  dataDir: string;
  rulesDir: string;
  dbPath: string;
  rulesTemplateDir: string;
  uiDist: string;
  /** `SEED_LOCAL_DATA=true`: seed synthetic issues at startup when no real data is present (see `seedIfEmpty`). */
  seedLocalData: boolean;
  /** `INSIGHTS_MCP_ALLOWED_ORIGINS`: exact browser origins allowed to call `/mcp`; empty by default. */
  mcpAllowedOrigins: string[];
}

const repoPath = (relative: string): string =>
  fileURLToPath(new URL(`../../../${relative}`, import.meta.url));

const FLOAT_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** `_read_float_env`: empty or unset gives the default; anything but a number is an error. */
function readFloat(env: NodeJS.ProcessEnv, name: string, fallback: number | null): number | null {
  const raw = (env[name] ?? "").trim();
  if (raw === "") return fallback;
  if (!FLOAT_PATTERN.test(raw)) throw new ConfigError(`${name} must be a number, got '${raw}'.`);
  return Number(raw);
}

function readProjectIds(raw: string): number[] {
  const ids: number[] = [];
  for (const part of raw.split(",")) {
    const item = part.trim();
    if (item === "") continue;
    if (!/^\d+$/.test(item)) {
      throw new ConfigError(`PROJECT_IDS must be a comma-separated list of integers, got '${raw}'.`);
    }
    ids.push(Number(item));
  }
  return ids;
}

function readPort(raw: string | undefined): number {
  const value = (raw ?? "").trim();
  if (value === "") return 8501;
  const port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!(port >= 0 && port <= 65535)) throw new ConfigError(`PORT must be an integer from 0 to 65535, got '${value}'.`);
  return port;
}

export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1") return true;
  return isIP(name) === 4 && name.startsWith("127.");
}

/**
 * Reads the configuration.
 *
 * @throws ConfigError for a non-numeric `SYNC_INTERVAL_MINUTES`,
 *   `FULL_SYNC_INTERVAL_HOURS`, `PORT` or `PROJECT_IDS`, and when the server
 *   would listen beyond loopback with the default admin password.
 */
export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const minutes = readFloat(env, "SYNC_INTERVAL_MINUTES", null);
  const hours = readFloat(env, "FULL_SYNC_INTERVAL_HOURS", DEFAULT_FULL_SYNC_HOURS);
  const host = env.HOST || "127.0.0.1";
  const adminPassword = env.ADMIN_PASSWORD ?? DEFAULT_ADMIN_PASSWORD;

  if (
    !isLoopbackHost(host) &&
    (adminPassword === "" || adminPassword === DEFAULT_ADMIN_PASSWORD) &&
    env.INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD !== "1"
  ) {
    throw new ConfigError(
      `Refusing to listen on ${host} with the default admin password. ` +
        "Set ADMIN_PASSWORD to a secret value, or set INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1 " +
        "for a local evaluation.",
    );
  }

  const dataDir = resolve(env.DATA_DIR || "data");
  return {
    gitlabUrl: env.GITLAB_URL || "https://gitlab.com",
    gitlabToken: env.GITLAB_TOKEN || null,
    defaultUserToken: (env.GITLAB_DEFAULT_USER_TOKEN ?? "").trim() || null,
    projectIds: readProjectIds(env.PROJECT_IDS ?? ""),
    adminPassword,
    host,
    port: readPort(env.PORT),
    syncIntervalMinutes: minutes !== null && minutes > 0 ? minutes : null,
    fullSyncIntervalHours: hours !== null && hours > 0 ? hours : null,
    dataDir,
    dbPath: join(dataDir, "insights.db"),
    rulesDir: join(dataDir, "rules"),
    rulesTemplateDir: resolve(env.INSIGHTS_RULES_TEMPLATE || repoPath("packages/core/templates/rules")),
    uiDist: resolve(env.INSIGHTS_UI_DIST || repoPath("packages/ui/dist")),
    seedLocalData: env.SEED_LOCAL_DATA === "true",
    mcpAllowedOrigins: (env.INSIGHTS_MCP_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter((origin) => origin !== ""),
  };
}
