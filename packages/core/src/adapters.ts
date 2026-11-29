/**
 * Host-agnostic interfaces so the core runs unchanged in Node, the Tauri
 * WebView, and the VS Code extension host. Hosts provide the implementations.
 */

export type HttpFetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Values SQLite can bind as statement parameters. */
export type SqlParam = string | number | bigint | null | Uint8Array;

export interface SqlRunResult {
  changes: number;
}

export interface SqlDriver {
  /** Executes one or more statements without parameters or results. */
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  run(sql: string, params?: SqlParam[]): Promise<SqlRunResult>;
  /**
   * Runs `fn` in a transaction. Every statement issued through the `tx` handle
   * runs on one connection. Commits when `fn` resolves; rolls back and
   * rethrows when it throws.
   */
  transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T>;
}

export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Files of one rules directory. Names are paths relative to that directory
 * using `/`: rule files are top-level (`default.yaml`) and history snapshots
 * live under `.history/` (`.history/default-20260101T000000000000Z.yaml`).
 * `read`, `write`, and `delete` accept both kinds of name.
 */
export interface RuleFileStore {
  /** Returns the file content, or null when the file does not exist. */
  read(name: string): Promise<string | null>;
  /** Writes atomically (temp file + rename), creating parent directories. */
  write(name: string, content: string): Promise<void>;
  /** Lists the top-level `*.yaml` file names, sorted. */
  list(): Promise<string[]>;
  /** Deletes a file; a missing file is not an error. */
  delete(name: string): Promise<void>;
  /**
   * Lists the history snapshots of a rule file (`name` is the rule file name,
   * e.g. `default.yaml`), newest first, as `.history/<stem>-<stamp>.yaml`
   * names. `RuleStore` filters and sorts the result itself.
   */
  history(name: string): Promise<string[]>;
  /** Path shown to users for a file, when the host has a meaningful one. */
  displayPath?(name: string): string;
}
