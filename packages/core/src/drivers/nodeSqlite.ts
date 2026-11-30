import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { SqlDriver, SqlParam, SqlRunResult } from "../adapters.js";

/** Statement execution on one open connection; shared by the driver and its `tx` handle. */
class Connection {
  constructor(private readonly db: DatabaseSync) {}

  exec(sql: string): void {
    this.db.exec(sql);
  }

  query<T>(sql: string, params: SqlParam[] = []): T[] {
    return this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
  }

  run(sql: string, params: SqlParam[] = []): SqlRunResult {
    const result = this.db.prepare(sql).run(...(params as SQLInputValue[]));
    return { changes: Number(result.changes) };
  }
}

const NESTED_TRANSACTION_ERROR =
  "NodeSqliteDriver: nested transactions are not supported; use the tx handle " +
  "passed to the transaction callback and do not call transaction() on it";
const OUTER_USE_ERROR =
  "NodeSqliteDriver: the driver was used inside its own transaction callback; " +
  "use the tx handle passed to the callback instead";

const noop = (): void => undefined;

/**
 * `SqlDriver` over the built-in `node:sqlite` `DatabaseSync` (Node >= 22.5).
 * One connection serves all calls. Every statement and every transaction goes
 * through one FIFO chain, so a statement issued outside a transaction never
 * runs inside it, whichever was requested first.
 */
export class NodeSqliteDriver implements SqlDriver {
  private readonly db: DatabaseSync;
  private readonly conn: Connection;
  private readonly insideTransaction = new AsyncLocalStorage<true>();
  private idle: Promise<void> = Promise.resolve();

  /** @param path Database file path, or `:memory:`. */
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.conn = new Connection(this.db);
  }

  async exec(sql: string): Promise<void> {
    this.rejectInsideTransaction();
    return this.enqueue(() => this.conn.exec(sql));
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    this.rejectInsideTransaction();
    return this.enqueue(() => this.conn.query<T>(sql, params));
  }

  async run(sql: string, params?: SqlParam[]): Promise<SqlRunResult> {
    this.rejectInsideTransaction();
    return this.enqueue(() => this.conn.run(sql, params));
  }

  async transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T> {
    if (this.insideTransaction.getStore()) throw new Error(NESTED_TRANSACTION_ERROR);
    return this.enqueue(() =>
      this.insideTransaction.run(true, async () => {
        this.conn.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(new TransactionHandle(this.conn));
          this.conn.exec("COMMIT");
          return result;
        } catch (error) {
          this.conn.exec("ROLLBACK");
          throw error;
        }
      }),
    );
  }

  close(): void {
    this.db.close();
  }

  private enqueue<T>(op: () => Promise<T> | T): Promise<T> {
    const result = this.idle.then(op);
    this.idle = result.then(noop, noop);
    return result;
  }

  private rejectInsideTransaction(): void {
    if (this.insideTransaction.getStore()) throw new Error(OUTER_USE_ERROR);
  }
}

class TransactionHandle implements SqlDriver {
  constructor(private readonly conn: Connection) {}

  async exec(sql: string): Promise<void> {
    this.conn.exec(sql);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    return this.conn.query<T>(sql, params);
  }

  async run(sql: string, params?: SqlParam[]): Promise<SqlRunResult> {
    return this.conn.run(sql, params);
  }

  async transaction<T>(): Promise<T> {
    throw new Error(NESTED_TRANSACTION_ERROR);
  }
}
