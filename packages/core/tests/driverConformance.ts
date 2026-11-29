import { beforeEach, describe, expect, it } from "vitest";

import type { SqlDriver } from "../src/adapters.js";

/**
 * Behavior every `SqlDriver` must provide. Hosts call this with a factory
 * returning a fresh, empty database.
 */
export function runSqlDriverConformance(
  name: string,
  makeDriver: () => Promise<SqlDriver>,
): void {
  describe(`SqlDriver conformance: ${name}`, () => {
    let db: SqlDriver;

    beforeEach(async () => {
      db = await makeDriver();
      await db.exec(
        "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT, n INTEGER, r REAL)",
      );
    });

    async function count(driver: SqlDriver = db): Promise<number> {
      const rows = await driver.query<{ c: number }>("SELECT COUNT(*) AS c FROM kv");
      return rows[0]?.c ?? -1;
    }

    it("commits a transaction and returns the callback result", async () => {
      const result = await db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["b", "2"]);
        return "done";
      });
      expect(result).toBe("done");
      expect(await count()).toBe(2);
    });

    it("sees its own writes inside the transaction", async () => {
      await db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
        expect(await count(tx)).toBe(1);
      });
    });

    it("rolls back and rethrows when the callback throws", async () => {
      await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["keep", "0"]);
      await expect(
        db.transaction(async (tx) => {
          await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      const rows = await db.query<{ k: string }>("SELECT k FROM kv");
      expect(rows.map((r) => r.k)).toEqual(["keep"]);
    });

    it("rolls back when a statement fails mid-transaction", async () => {
      await expect(
        db.transaction(async (tx) => {
          await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
          await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "dup"]);
        }),
      ).rejects.toThrow();
      expect(await count()).toBe(0);
    });

    it("works again after a rolled-back transaction", async () => {
      await expect(
        db.transaction(async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      await db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
      });
      expect(await count()).toBe(1);
    });

    it("keeps a statement issued before a transaction out of that transaction", async () => {
      const outside = db.run("INSERT INTO kv (k, v) VALUES ('outside', '1')");
      const tx = db.transaction(async (handle) => {
        await handle.run("INSERT INTO kv (k, v) VALUES ('in', '1')");
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error("rollback");
      });
      await outside;
      await expect(tx).rejects.toThrow("rollback");
      expect(await db.query("SELECT k FROM kv")).toEqual([{ k: "outside" }]);
    });

    it("reports changes from run", async () => {
      const inserted = await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", "1"]);
      expect(inserted.changes).toBe(1);
      await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["b", "1"]);
      const updated = await db.run("UPDATE kv SET v = ? WHERE v = ?", ["2", "1"]);
      expect(updated.changes).toBe(2);
      const none = await db.run("DELETE FROM kv WHERE k = ?", ["missing"]);
      expect(none.changes).toBe(0);
    });

    it("applies upsert semantics", async () => {
      const sql =
        "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v";
      await db.run(sql, ["a", "1"]);
      await db.run(sql, ["a", "2"]);
      const rows = await db.query<{ k: string; v: string }>("SELECT k, v FROM kv");
      expect(rows).toEqual([{ k: "a", v: "2" }]);
    });

    it("binds null, numbers, strings, and reals as parameters", async () => {
      await db.run("INSERT INTO kv (k, v, n, r) VALUES (?, ?, ?, ?)", ["a", null, 42, 1.5]);
      const rows = await db.query<{ v: string | null; n: number; r: number }>(
        "SELECT v, n, r FROM kv WHERE k = ?",
        ["a"],
      );
      expect(rows).toEqual([{ v: null, n: 42, r: 1.5 }]);
    });

    it("matches NULL columns through IS and not through bound equality", async () => {
      await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", null]);
      expect(await db.query("SELECT k FROM kv WHERE v = ?", [null])).toEqual([]);
      expect(await db.query("SELECT k FROM kv WHERE v IS ?", [null])).toHaveLength(1);
    });

    it("returns plain row objects with typed values and handles empty results", async () => {
      await db.run("INSERT INTO kv (k, v, n) VALUES (?, ?, ?)", ["a", "x", 7]);
      const rows = await db.query<{ k: string; n: number }>("SELECT k, n FROM kv");
      const row = rows[0];
      expect(typeof row?.k).toBe("string");
      expect(typeof row?.n).toBe("number");
      expect(await db.query("SELECT k FROM kv WHERE k = ?", ["none"])).toEqual([]);
    });

    it("executes multiple statements through exec", async () => {
      await db.exec(
        "INSERT INTO kv (k, v) VALUES ('a', '1'); INSERT INTO kv (k, v) VALUES ('b', '2');",
      );
      expect(await count()).toBe(2);
    });
  });
}
