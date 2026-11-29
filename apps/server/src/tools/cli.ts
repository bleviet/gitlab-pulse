/** Argument helpers shared by the command line tools. */

import { loadDotenv } from "../dotenv.js";

export class UsageError extends Error {
  override name = "UsageError";
}

export function parseInteger(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!/^[+-]?\d+$/.test(raw.trim())) throw new UsageError(`${name} must be an integer, got '${raw}'.`);
  return Number(raw);
}

export function parseFloatValue(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value)) throw new UsageError(`${name} must be a number, got '${raw}'.`);
  return value;
}

/** Comma-separated project IDs; at least one. */
export function parseProjectIds(raw: string): number[] {
  const ids = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      if (!/^\d+$/.test(part)) throw new UsageError(`Project IDs must be integers, got '${part}'.`);
      return Number(part);
    });
  if (ids.length === 0) throw new UsageError("At least one project ID is required");
  return ids;
}

/** Prints the error and exits 1; for the `main()` of each tool. */
export function exitOnError(error: unknown): never {
  console.error(error instanceof UsageError ? error.message : error);
  process.exit(1);
}

/** Entry point of a tool: loads `.env` like the server (so `DATA_DIR` applies), then runs it with the process arguments. */
export function runTool(run: (argv: string[]) => Promise<void>): void {
  loadDotenv();
  run(process.argv.slice(2)).catch(exitOnError);
}
