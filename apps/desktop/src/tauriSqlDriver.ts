/**
 * `SqlDriver` over the Rust `sql_*` commands (`src-tauri/src/sql.rs`).
 *
 * Why not `tauri-plugin-sql`: its sqlx pool may serve two JavaScript calls on
 * different connections, so a `BEGIN` ... `COMMIT` sequence from JavaScript is
 * not atomic. Here Rust holds ONE connection per open database, and this class
 * serializes every call (and every transaction) through one FIFO, like
 * `NodeSqliteDriver`. A transaction is `BEGIN IMMEDIATE` / `COMMIT` /
 * `ROLLBACK` sent on that connection while the FIFO holds all other callers
 * back, so it passes the core driver conformance suite.
 *
 * Parameter and value wire format (JSON over Tauri IPC):
 * - `null`, strings, and finite numbers travel as themselves. A number that is
 *   a whole value binds as INTEGER, any other as REAL.
 * - `Uint8Array` travels as `{"$blob": "<base64>"}`.
 * - `bigint` travels as `{"$int": "<decimal>"}`, so a value above 2^53 is not
 *   rounded by JSON.
 * - Query results use the same encodings: BLOB columns become `Uint8Array`, and
 *   an INTEGER outside the safe integer range becomes a `bigint`.
 *
 * Unlike `NodeSqliteDriver` there is no async-context tracking in a WebView,
 * so using the outer driver inside its own transaction callback is not
 * detected: that call waits behind the transaction and never returns. Use the
 * `tx` handle, as core does.
 */

import type { SqlDriver, SqlParam, SqlRunResult } from "@insights-for-gitlab/core";
import { toBase64 } from "@insights-for-gitlab/core";

import { call } from "./invoke";
import type { Invoke } from "./invoke";

type WireValue = string | number | null | { $blob: string } | { $int: string };

const NESTED_TRANSACTION_ERROR =
  "TauriSqlDriver: nested transactions are not supported; use the tx handle " +
  "passed to the transaction callback and do not call transaction() on it";
const FINISHED_TRANSACTION_ERROR =
  "TauriSqlDriver: the transaction has finished; its tx handle can no longer be used";

const noop = (): void => undefined;

export function encodeParam(value: SqlParam): WireValue {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Cannot bind the non-finite number ${value}`);
    return value;
  }
  if (typeof value === "bigint") return { $int: value.toString() };
  return { $blob: toBase64(value) };
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function decodeValue(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const tagged = value as { $blob?: unknown; $int?: unknown };
  if (typeof tagged.$blob === "string") return fromBase64(tagged.$blob);
  if (typeof tagged.$int === "string") return BigInt(tagged.$int);
  return value;
}

/** Statement execution on one open database handle; shared by the driver and its `tx` handle. */
class Connection {
  constructor(
    private readonly invoke: Invoke,
    readonly handle: number,
  ) {}

  async exec(sql: string): Promise<void> {
    await call(this.invoke, "sql_exec", { handle: this.handle, sql });
  }

  async query<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const rows = await call<Record<string, unknown>[]>(this.invoke, "sql_query", {
      handle: this.handle,
      sql,
      params: params.map(encodeParam),
    });
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, decodeValue(value)])),
    ) as T[];
  }

  async run(sql: string, params: SqlParam[] = []): Promise<SqlRunResult> {
    const result = await call<{ changes: number }>(this.invoke, "sql_run", {
      handle: this.handle,
      sql,
      params: params.map(encodeParam),
    });
    return { changes: result.changes };
  }
}

export class TauriSqlDriver implements SqlDriver {
  private idle: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly invoke: Invoke,
    private readonly conn: Connection,
  ) {}

  /**
   * Opens `<app data>/profiles/<profileId>/insights.db` (created with its
   * directory) in WAL mode with a 5 s busy timeout.
   */
  static async open(invoke: Invoke, profileId: string): Promise<TauriSqlDriver> {
    const handle = await call<number>(invoke, "sql_open", { profileId });
    return new TauriSqlDriver(invoke, new Connection(invoke, handle));
  }

  exec(sql: string): Promise<void> {
    return this.enqueue(() => this.conn.exec(sql));
  }

  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    return this.enqueue(() => this.conn.query<T>(sql, params));
  }

  run(sql: string, params?: SqlParam[]): Promise<SqlRunResult> {
    return this.enqueue(() => this.conn.run(sql, params));
  }

  async transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const handle = new TransactionHandle(this.conn);
      try {
        await this.conn.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(handle);
          await this.conn.exec("COMMIT");
          return result;
        } catch (error) {
          await this.conn.exec("ROLLBACK").catch(noop);
          throw error;
        }
      } finally {
        handle.finish();
      }
    });
  }

  /** Closes the database after the calls already queued have finished. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.enqueue(() => call(this.invoke, "sql_close", { handle: this.conn.handle }));
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const result = this.idle.then(op);
    this.idle = result.then(noop, noop);
    return result;
  }
}

class TransactionHandle implements SqlDriver {
  private finished = false;

  constructor(private readonly conn: Connection) {}

  finish(): void {
    this.finished = true;
  }

  async exec(sql: string): Promise<void> {
    this.assertOpen();
    return this.conn.exec(sql);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    this.assertOpen();
    return this.conn.query<T>(sql, params);
  }

  async run(sql: string, params?: SqlParam[]): Promise<SqlRunResult> {
    this.assertOpen();
    return this.conn.run(sql, params);
  }

  async transaction<T>(): Promise<T> {
    throw new Error(NESTED_TRANSACTION_ERROR);
  }

  private assertOpen(): void {
    if (this.finished) throw new Error(FINISHED_TRANSACTION_ERROR);
  }
}
