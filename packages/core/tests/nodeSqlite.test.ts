import { describe, expect, it } from "vitest";

import { NodeSqliteDriver } from "../src/drivers/nodeSqlite.js";
import { runSqlDriverConformance } from "./driverConformance.js";

runSqlDriverConformance("NodeSqliteDriver", async () => new NodeSqliteDriver(":memory:"));

describe("NodeSqliteDriver transactions", () => {
  async function makeDriver(): Promise<NodeSqliteDriver> {
    const db = new NodeSqliteDriver(":memory:");
    await db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)");
    return db;
  }

  it("rejects a nested transaction on the tx handle", async () => {
    const db = await makeDriver();
    await expect(
      db.transaction(async (tx) => {
        await tx.transaction(async () => undefined);
      }),
    ).rejects.toThrow(/nested transactions are not supported/);
  });

  it("rejects using the outer driver inside a transaction callback", async () => {
    const db = await makeDriver();
    await expect(
      db.transaction(async () => {
        await db.transaction(async () => undefined);
      }),
    ).rejects.toThrow(/nested transactions are not supported/);
    await expect(
      db.transaction(async () => {
        await db.run("INSERT INTO kv (k, v) VALUES ('a', '1')");
      }),
    ).rejects.toThrow(/used inside its own transaction/);
    expect(await db.query("SELECT k FROM kv")).toEqual([]);
  });

  it("keeps statements from other callers out of an open transaction", async () => {
    const db = await makeDriver();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tx = db.transaction(async (handle) => {
      await handle.run("INSERT INTO kv (k, v) VALUES ('a', '1')");
      await gate;
      throw new Error("rollback");
    });
    const outsideRead = db.query("SELECT k FROM kv");
    release();
    await expect(tx).rejects.toThrow("rollback");
    expect(await outsideRead).toEqual([]);
  });

  it("serializes concurrent transactions", async () => {
    const db = await makeDriver();
    await Promise.all([
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES ('a', '1')");
      }),
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES ('b', '2')");
      }),
    ]);
    expect(await db.query("SELECT k FROM kv ORDER BY k")).toEqual([{ k: "a" }, { k: "b" }]);
  });
});
