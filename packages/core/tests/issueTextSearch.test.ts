import { beforeEach, describe, expect, it } from "vitest";

import type { SqlDriver } from "../src/adapters.js";
import { SCHEMA_SQL, migrate } from "../src/db/schema.js";
import { InsightsStore, issueTextMatch } from "../src/db/store.js";
import { NodeSqliteDriver } from "../src/drivers/nodeSqlite.js";
import type { RawIssue } from "../src/types.js";

function makeIssue(id: number, description: string | null, overrides: Partial<RawIssue> = {}): RawIssue {
  return {
    id,
    iid: id + 100,
    project_id: 1,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-02T00:00:00Z",
    closed_at: null,
    labels: [],
    description,
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: null,
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    ...overrides,
  };
}

const ids = (hits: { id: number }[]): number[] => hits.map((h) => h.id).sort((a, b) => a - b);

describe("issueTextMatch", () => {
  it("quotes each term and ANDs them", () => {
    expect(issueTextMatch("timeout  retry")).toBe('"timeout" AND "retry"');
  });

  it("doubles quotes inside a term", () => {
    expect(issueTextMatch('say"hi"there')).toBe('"say""hi""there"');
  });

  it("drops label terms and terms under three characters", () => {
    expect(issueTextMatch("~bug type::bug ab crash")).toBe('"crash"');
    expect(issueTextMatch("ab ~bug type::bug")).toBeNull();
    expect(issueTextMatch("   ")).toBeNull();
  });

  it("keeps FTS operators inside quotes", () => {
    expect(issueTextMatch("NOT OR* col:umn")).toBe('"NOT" AND "OR*" AND "col:umn"');
  });
});

describe("issue text index", () => {
  let driver: NodeSqliteDriver;
  let store: InsightsStore;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(":memory:");
    await migrate(driver);
    store = new InsightsStore(driver);
  });

  it("finds substrings case-insensitively and highlights them with control characters", async () => {
    await store.upsertIssues([makeIssue(1, "The Gateway returns a Timeout on large uploads")]);
    const hits = await store.searchIssueText("timeo");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe(1);
    expect(hits[0]?.snippet).toContain("\u0002Timeo\u0003ut");
  });

  it("ANDs the terms", async () => {
    await store.upsertIssues([
      makeIssue(1, "retry after timeout"),
      makeIssue(2, "timeout only"),
      makeIssue(3, "retry only"),
    ]);
    expect(ids(await store.searchIssueText("timeout retry"))).toEqual([1]);
  });

  it("returns nothing for queries without a searchable term", async () => {
    await store.upsertIssues([makeIssue(1, "timeout")]);
    expect(await store.searchIssueText("ti")).toEqual([]);
    expect(await store.searchIssueText("~timeout")).toEqual([]);
    expect(await store.searchIssueText("")).toEqual([]);
  });

  it("treats quotes and operators in the query as text", async () => {
    await store.upsertIssues([makeIssue(1, 'a "quoted" word and NOT this')]);
    expect(ids(await store.searchIssueText('"quoted"'))).toEqual([1]);
    expect(ids(await store.searchIssueText("NOT this"))).toEqual([1]);
    expect(await store.searchIssueText('x" OR "y')).toEqual([]);
  });

  it("honors the limit", async () => {
    await store.upsertIssues([1, 2, 3].map((id) => makeIssue(id, "common text")));
    expect(await store.searchIssueText("common", 2)).toHaveLength(2);
  });

  it("lists the ranked ids without snippets, uncapped unless a limit is given", async () => {
    await store.upsertIssues([1, 2, 3].map((id) => makeIssue(id, "common text")));
    expect(ids((await store.searchIssueTextIds("common")).map((id) => ({ id })))).toEqual([1, 2, 3]);
    expect(await store.searchIssueTextIds("common", 2)).toHaveLength(2);
    expect(await store.searchIssueTextIds("common", 0)).toEqual([]);
    expect(await store.searchIssueTextIds("ab")).toEqual([]);
  });

  it("ranks the ids like the search with snippets", async () => {
    await store.upsertIssues([
      makeIssue(1, "retry after a long timeout with many other words around the retry"),
      makeIssue(2, "timeout retry"),
    ]);
    const withSnippets = (await store.searchIssueText("timeout retry")).map((hit) => hit.id);
    expect(await store.searchIssueTextIds("timeout retry")).toEqual(withSnippets);
  });

  it("follows inserts, ON CONFLICT(id) updates, replaced rows and deletes", async () => {
    await store.upsertIssues([makeIssue(1, "alpha beta")]);
    expect(ids(await store.searchIssueText("alpha"))).toEqual([1]);

    await store.upsertIssues([makeIssue(1, "gamma delta")]);
    expect(await store.searchIssueText("alpha")).toEqual([]);
    expect(ids(await store.searchIssueText("gamma"))).toEqual([1]);

    await store.upsertIssues([makeIssue(1, null)]);
    expect(await store.searchIssueText("gamma")).toEqual([]);

    await store.upsertIssues([makeIssue(1, "epsilon")]);
    await store.commitIssuePage(1, [makeIssue(9, "zeta", { iid: 101 })], "2025-01-05T00:00:00Z");
    expect(await store.searchIssueText("epsilon")).toEqual([]);
    expect(ids(await store.searchIssueText("zeta"))).toEqual([9]);

    await store.deleteIssues(1, [9]);
    expect(await store.searchIssueText("zeta")).toEqual([]);
  });

  it("keeps the index right when the same description is upserted again", async () => {
    await store.upsertIssues([makeIssue(1, "unchanged text")]);
    await store.upsertIssues([makeIssue(1, "unchanged text", { title: "Renamed" })]);
    expect(await store.searchIssueText("unchanged")).toHaveLength(1);
  });

  it("indexes existing issues once when the table is created on an existing database", async () => {
    const old = new NodeSqliteDriver(":memory:");
    await old.exec(SCHEMA_SQL);
    const oldStore = new InsightsStore(old);
    await oldStore.upsertIssues([makeIssue(1, "legacy description"), makeIssue(2, null)]);
    expect(await oldStore.searchIssueText("legacy")).toEqual([]);

    await migrate(old);
    expect(ids(await oldStore.searchIssueText("legacy"))).toEqual([1]);

    await oldStore.upsertIssues([makeIssue(1, "changed")]);
    await migrate(old);
    expect(await oldStore.searchIssueText("legacy")).toEqual([]);
    expect(ids(await oldStore.searchIssueText("changed"))).toEqual([1]);
  });
});

describe("an interrupted index build", () => {
  it("is redone by the next migrate, so later description updates work", async () => {
    const inner = new NodeSqliteDriver(":memory:");
    await inner.exec(SCHEMA_SQL);
    const seeded = new InsightsStore(inner);
    await seeded.upsertIssues([makeIssue(1, "legacy description")]);

    let failures = 1;
    const flaky = (d: SqlDriver): SqlDriver => ({
      exec: (sql) =>
        failures > 0 && /'rebuild'/.test(sql)
          ? ((failures -= 1), Promise.reject(new Error("interrupted")))
          : d.exec(sql),
      query: (sql, params) => d.query(sql, params),
      run: (sql, params) => d.run(sql, params),
      transaction: (fn) => d.transaction((tx) => fn(flaky(tx))),
    });

    await expect(migrate(flaky(inner))).rejects.toThrow("interrupted");
    await migrate(flaky(inner));

    expect(ids(await seeded.searchIssueText("legacy"))).toEqual([1]);
    await seeded.upsertIssues([makeIssue(1, "changed text")]);
    expect(await seeded.searchIssueText("legacy")).toEqual([]);
    expect(ids(await seeded.searchIssueText("changed"))).toEqual([1]);
  });

  it("rethrows an error that is not a missing FTS5", async () => {
    const inner = new NodeSqliteDriver(":memory:");
    const broken = (d: SqlDriver): SqlDriver => ({
      exec: (sql) => (/VIRTUAL TABLE/i.test(sql) ? Promise.reject(new Error("disk I/O error")) : d.exec(sql)),
      query: (sql, params) => d.query(sql, params),
      run: (sql, params) => d.run(sql, params),
      transaction: (fn) => d.transaction((tx) => fn(broken(tx))),
    });
    await expect(migrate(broken(inner))).rejects.toThrow("disk I/O error");
  });
});

describe("without FTS5", () => {
  function withoutFts(inner: SqlDriver): SqlDriver {
    return {
      exec: (sql) =>
        /VIRTUAL TABLE/i.test(sql) ? Promise.reject(new Error("no such module: fts5")) : inner.exec(sql),
      query: (sql, params) => inner.query(sql, params),
      run: (sql, params) => inner.run(sql, params),
      transaction: (fn) => inner.transaction((tx) => fn(withoutFts(tx))),
    };
  }

  it("migrates, stores issues and finds no text", async () => {
    const stub = withoutFts(new NodeSqliteDriver(":memory:"));
    await migrate(stub);
    const store = new InsightsStore(stub);
    await store.upsertIssues([makeIssue(1, "timeout")]);
    await store.deleteIssues(1, [1]);
    await store.upsertIssues([makeIssue(2, "timeout")]);
    expect(await store.searchIssueText("timeout")).toEqual([]);
    expect((await store.issueTextSnippets("timeout", [1, 2])).size).toBe(0);
  });
});
