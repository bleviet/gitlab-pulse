import { afterEach, describe, expect, it } from "vitest";

import { runSqlDriverConformance } from "../../../packages/core/tests/driverConformance";
import type { Invoke } from "../src/invoke";
import { TauriSqlDriver, decodeValue, encodeParam } from "../src/tauriSqlDriver";
import { FakeRust, tempDir } from "./helpers";

const dirs: ReturnType<typeof tempDir>[] = [];
const backends: FakeRust[] = [];

afterEach(() => {
  for (const backend of backends.splice(0)) backend.closeAll();
  for (const dir of dirs.splice(0)) dir.remove();
});

function backend(): FakeRust {
  const dir = tempDir("insights-desktop-sql-");
  dirs.push(dir);
  const fake = new FakeRust(dir.path);
  backends.push(fake);
  return fake;
}

runSqlDriverConformance("TauriSqlDriver (invoke backed by node:sqlite)", async () =>
  TauriSqlDriver.open(backend().invoke, "p1"),
);

describe("TauriSqlDriver", () => {
  async function open(): Promise<{ db: TauriSqlDriver; rust: FakeRust }> {
    const rust = backend();
    const db = await TauriSqlDriver.open(rust.invoke, "p1");
    await db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v BLOB, n INTEGER)");
    return { db, rust };
  }

  it("opens the profile's database by profile id, never by path", async () => {
    const { rust } = await open();
    expect(rust.calls[0]).toEqual({ command: "sql_open", args: { profileId: "p1" } });
  });

  it("runs a transaction as BEGIN IMMEDIATE, statements, COMMIT on one handle", async () => {
    const { db, rust } = await open();
    rust.calls.length = 0;
    await db.transaction(async (tx) => {
      await tx.run("INSERT INTO kv (k, n) VALUES ('a', 1)");
    });
    expect(rust.calls.map((c) => [c.command, c.args.sql])).toEqual([
      ["sql_exec", "BEGIN IMMEDIATE"],
      ["sql_run", "INSERT INTO kv (k, n) VALUES ('a', 1)"],
      ["sql_exec", "COMMIT"],
    ]);
    expect(new Set(rust.calls.map((c) => c.args.handle)).size).toBe(1);
  });

  it("rethrows the callback's error even when the rollback itself fails", async () => {
    const rust = backend();
    const invoke: Invoke = (command, args) =>
      command === "sql_exec" && args?.sql === "ROLLBACK"
        ? Promise.reject("rollback failed")
        : rust.invoke(command, args);
    const db = await TauriSqlDriver.open(invoke, "p1");
    await expect(
      db.transaction(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });

  it("serializes concurrent transactions and plain statements in call order", async () => {
    const { db, rust } = await open();
    rust.calls.length = 0;
    await Promise.all([
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, n) VALUES ('a', 1)");
        await tx.run("INSERT INTO kv (k, n) VALUES ('b', 2)");
      }),
      db.run("INSERT INTO kv (k, n) VALUES ('c', 3)"),
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, n) VALUES ('d', 4)");
      }),
    ]);
    expect(rust.calls.map((c) => String(c.args.sql ?? c.command))).toEqual([
      "BEGIN IMMEDIATE",
      "INSERT INTO kv (k, n) VALUES ('a', 1)",
      "INSERT INTO kv (k, n) VALUES ('b', 2)",
      "COMMIT",
      "INSERT INTO kv (k, n) VALUES ('c', 3)",
      "BEGIN IMMEDIATE",
      "INSERT INTO kv (k, n) VALUES ('d', 4)",
      "COMMIT",
    ]);
  });

  it("rejects a nested transaction and a tx handle used after the transaction", async () => {
    const { db } = await open();
    await expect(
      db.transaction(async (tx) => {
        await tx.transaction(async () => undefined);
      }),
    ).rejects.toThrow(/nested transactions are not supported/);
    let leaked: Parameters<Parameters<typeof db.transaction>[0]>[0] | undefined;
    await db.transaction(async (tx) => {
      leaked = tx;
    });
    await expect(leaked?.run("INSERT INTO kv (k) VALUES ('late')")).rejects.toThrow(/has finished/);
    expect(await db.query("SELECT k FROM kv")).toEqual([]);
  });

  it("round-trips blobs, bigint, and integers beyond 2^53 without rounding", async () => {
    const { db } = await open();
    const bytes = new Uint8Array([0, 1, 2, 254, 255]);
    const big = 9_007_199_254_740_993n;
    await db.run("INSERT INTO kv (k, v, n) VALUES (?, ?, ?)", ["a", bytes, big]);
    await db.run("INSERT INTO kv (k, n) VALUES (?, ?)", ["b", 5n]);
    const rows = await db.query<{ k: string; v: Uint8Array | null; n: number | bigint }>(
      "SELECT k, v, n FROM kv ORDER BY k",
    );
    expect(rows[0]?.v).toEqual(bytes);
    expect(rows[0]?.n).toBe(big);
    expect(rows[1]?.n).toBe(5);
  });

  it("refuses a non-finite number instead of sending null", async () => {
    const { db } = await open();
    await expect(db.run("INSERT INTO kv (k, n) VALUES (?, ?)", ["a", Number.NaN])).rejects.toThrow(
      /non-finite/,
    );
  });

  it("turns a Rust error string into an Error with its message", async () => {
    const { db } = await open();
    const error = await db.run("INSERT INTO missing (k) VALUES (1)").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/no such table/);
  });

  it("closes the database after queued statements finish", async () => {
    const { db, rust } = await open();
    const pending = db.run("INSERT INTO kv (k, n) VALUES ('a', 1)");
    await db.close();
    await pending;
    expect(rust.openDatabases()).toBe(0);
    await db.close();
  });
});

describe("wire encoding", () => {
  it("tags blobs and bigints and leaves plain values alone", () => {
    expect(encodeParam(null)).toBeNull();
    expect(encodeParam("x")).toBe("x");
    expect(encodeParam(1.5)).toBe(1.5);
    expect(encodeParam(10n)).toEqual({ $int: "10" });
    expect(encodeParam(new Uint8Array([1, 2]))).toEqual({ $blob: "AQI=" });
    expect(decodeValue({ $blob: "AQI=" })).toEqual(new Uint8Array([1, 2]));
    expect(decodeValue({ $int: "10" })).toBe(10n);
    expect(decodeValue("x")).toBe("x");
  });
});
