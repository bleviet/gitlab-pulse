import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InsightsStore } from "@insights-for-gitlab/core";
import type { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";

import {
  deletableProjectIds,
  deleteLocalProjects,
  discoverLocalProjects,
  openDatabase,
  rebuildAnalytics,
  runCli,
  runInteractiveMenu,
  runResetAction,
  runSeedAction,
} from "../src/tools/data.js";
import { defaultTemplateRulesDir } from "../src/tools/paths.js";

let dir: string;
let driver: NodeSqliteDriver | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "insights-data-"));
  driver = null;
});
afterEach(() => {
  driver?.close();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const open = async (): Promise<NodeSqliteDriver> => {
  driver = await openDatabase(dir);
  return driver;
};

describe("data manager functions", () => {
  it("discovers seeded projects with summaries", async () => {
    const db = await open();
    await runSeedAction(db, [201, 202], { count: 60, seed: 123, assignmentRate: 1, maxTeamMembers: 4 });
    const projects = await discoverLocalProjects(db);
    expect(projects.map((p) => p.projectId)).toEqual([201, 202]);
    expect(projects.every((p) => p.issueCount > 0 && p.uniqueAssignees <= 4)).toBe(true);
    expect(projects.every((p) => p.openCount + p.closedCount === p.issueCount)).toBe(true);
    expect(projects.every((p) => p.assignedCount === p.issueCount && p.source === "local")).toBe(true);
  });

  it("marks projects without a local path as gitlab", async () => {
    const db = await open();
    await new InsightsStore(db).upsertProject(5, { path_with_namespace: "group/app" });
    await db.run(
      `INSERT INTO issues (id, iid, project_id, title, state, created_at, updated_at)
       VALUES (1, 1, 5, 't', 'opened', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    );
    expect((await discoverLocalProjects(db)).map((p) => [p.projectId, p.source])).toEqual([[5, "gitlab"]]);
  });

  it("deletes the selected projects only", async () => {
    const db = await open();
    await runSeedAction(db, [201, 202], { count: 40, seed: 1 });
    const removed = await deleteLocalProjects(db, [201]);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^project 201: \d+ issues/);
    expect((await discoverLocalProjects(db)).map((p) => p.projectId)).toEqual([202]);
    expect((await new InsightsStore(db).listProjects()).map((p) => p.id)).toEqual([202]);
    expect(await deleteLocalProjects(db, [999])).toEqual([]);
  });

  it("deletes the merge requests of the deleted projects with them", async () => {
    const db = await open();
    await runSeedAction(db, [201, 202], { count: 40, seed: 1 });
    const store = new InsightsStore(db);
    const mergeRequest = (id: number, project_id: number) => ({
      id,
      iid: id,
      project_id,
      title: `MR ${id}`,
      draft: false,
      author: null,
      assignees: [],
      reviewers: [],
      reference: `g/p!${id}`,
      web_url: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      issue_ids: [],
      issues_updated_at: null,
    });
    await store.replaceMergeRequests(201, [mergeRequest(1, 201)]);
    await store.replaceMergeRequests(202, [mergeRequest(2, 202)]);

    await deleteLocalProjects(db, [201]);

    expect((await store.listMergeRequests()).map((m) => m.id)).toEqual([2]);
  });

  it("clear-state resets the cursors of the remaining projects", async () => {
    const db = await open();
    await runSeedAction(db, [201, 202], { count: 40, seed: 1 });
    const removed = await deleteLocalProjects(db, [201], { clearState: true, clearAnalytics: true });
    expect(removed.some((line) => line.includes("sync state of 1 remaining"))).toBe(true);
    expect(removed.some((line) => line.startsWith("analytics:"))).toBe(true);
    const [project] = await new InsightsStore(db).listProjects();
    expect(project).toMatchObject({ id: 202, last_sync_at: null, last_issue_updated_at: null, last_reconciled_at: null });
    expect(project?.issue_count).toBeGreaterThan(0);
  });

  it("rebuilds analytics with the template rules", async () => {
    const db = await open();
    await runSeedAction(db, [101], { count: 80, seed: 4, injectErrors: true });
    const result = await rebuildAnalytics(db, join(dir, "rules"), defaultTemplateRulesDir());
    expect(result.valid).toBe(80);
    expect(result.quality).toBeGreaterThan(0);
  });

  it("reset deletes, reseeds, and rebuilds", async () => {
    const db = await open();
    await runSeedAction(db, [101, 102], { count: 50, seed: 1 });
    const result = await runResetAction(db, [101], { count: 20, seed: 2 }, join(dir, "rules"));
    const projects = await discoverLocalProjects(db);
    expect(projects.find((p) => p.projectId === 101)?.issueCount).toBe(20);
    expect(projects.find((p) => p.projectId === 102)).toBeDefined();
    expect(result.valid).toBe(projects.reduce((sum, p) => sum + p.issueCount, 0));
  });
});

/** A project synced from GitLab: a non-local path and one issue with a real-looking id. */
async function addSyncedProject(db: NodeSqliteDriver, projectId: number): Promise<void> {
  await new InsightsStore(db).upsertProject(projectId, { path_with_namespace: "group/app" });
  await db.run(
    `INSERT INTO issues (id, iid, project_id, title, state, created_at, updated_at)
     VALUES (?, 1, ?, 't', 'opened', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    [projectId * 1000, projectId],
  );
}

describe("synced project protection", () => {
  it("deletableProjectIds skips synced projects unless included", async () => {
    const db = await open();
    await runSeedAction(db, [201], { count: 20, seed: 1 });
    await addSyncedProject(db, 5);
    const projects = await discoverLocalProjects(db);
    expect(deletableProjectIds(projects, false)).toEqual([201]);
    expect(deletableProjectIds(projects, true)).toEqual([5, 201]);
  });

  it("seed and reset refuse a synced project without force", async () => {
    const db = await open();
    await addSyncedProject(db, 5);
    await expect(runSeedAction(db, [5], { count: 10, seed: 1 })).rejects.toThrow(/synced from GitLab.*--force/);
    await expect(runResetAction(db, [5], { count: 10, seed: 1 }, join(dir, "rules"))).rejects.toThrow(/--force/);
    expect(await new InsightsStore(db).listIssues(5)).toHaveLength(1);

    await runSeedAction(db, [5], { count: 10, seed: 1 }, true);
    expect(await new InsightsStore(db).listIssues(5)).toHaveLength(10);
  });

  it("treats a synced project without issues as synced", async () => {
    const db = await open();
    await new InsightsStore(db).upsertProject(6, { path_with_namespace: "group/empty" });
    await expect(runSeedAction(db, [6], { count: 5, seed: 1 })).rejects.toThrow(/--force/);
  });

  it("reseeds a seeded project without force", async () => {
    const db = await open();
    await runSeedAction(db, [201], { count: 10, seed: 1 });
    await runSeedAction(db, [201], { count: 12, seed: 2 });
    expect(await new InsightsStore(db).listIssues(201)).toHaveLength(12);
  });

  it("the menu asks before replacing or deleting synced projects", async () => {
    const db = await open();
    await addSyncedProject(db, 5);
    await runSeedAction(db, [201], { count: 10, seed: 1 });
    const answers = [
      "2", "5", "10", "n", "1", "", "", "", "", // seed project 5 ...
      "n", // ... but decline replacing the synced data
      "4", "", "", "n", // delete all, do not include synced
      "7",
    ];
    const out: string[] = [];
    const ctx = { driver: db, dbPath: join(dir, "insights.db"), rulesDir: join(dir, "rules") };
    await runInteractiveMenu(ctx, async () => answers.shift() ?? "7", (text) => out.push(text));
    expect(out.join("\n")).toContain("Cancelled.");
    expect((await discoverLocalProjects(db)).map((p) => [p.projectId, p.issueCount])).toEqual([[5, 1]]);
  });
});

describe("data manager CLI", () => {
  const run = async (...args: string[]): Promise<string> => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => void lines.push(parts.join(" ")));
    await runCli(["--data-path", dir, ...args]);
    return lines.join("\n");
  };

  it("lists nothing without creating a database", async () => {
    expect(await run("--action", "list")).toContain("No projects with issues");
    expect(existsSync(join(dir, "insights.db"))).toBe(false);
  });

  it("seeds, lists, processes, deletes", async () => {
    const seeded = await run("--action", "seed", "--project-ids", "101,102", "--count", "50", "--seed", "3", "--inject-errors");
    expect(seeded).toMatch(/101\s+\|/);
    expect(seeded).toMatch(/102\s+\|/);
    expect(await run("--action", "process")).toMatch(/Processing complete: 50 valid, \d+ quality issues/);
    expect(await run("--action", "delete", "--project-ids", "101")).toMatch(/project 101: \d+ issues/);
    expect(await run("--action", "list")).not.toMatch(/101\s+\|/);
    expect(await run("--action", "delete-all", "--clear-state")).toMatch(/project 102/);
    expect(await run("--action", "list")).toContain("No projects with issues");
  });

  it("reset reseeds the given projects", async () => {
    await run("--action", "seed", "--project-ids", "101", "--count", "30", "--seed", "1");
    const out = await run("--action", "reset", "--project-ids", "101", "--count", "10", "--seed", "2");
    expect(out).toMatch(/101\s+\| 10\s+\|/);
    expect(out).toMatch(/Processing complete: 10 valid/);
  });

  it("delete-all keeps synced projects unless --include-synced", async () => {
    const db = await open();
    await runSeedAction(db, [201], { count: 20, seed: 1 });
    await addSyncedProject(db, 5);
    db.close();
    driver = null;
    expect(await run("--action", "delete-all")).toMatch(/project 201/);
    expect(await run("--action", "list")).toMatch(/5\s+\| 1\s/);
    expect(await run("--action", "delete-all", "--include-synced")).toMatch(/project 5/);
    expect(await run("--action", "list")).toContain("No projects with issues");
  });

  it("seed and reset need --force for a synced project", async () => {
    const db = await open();
    await addSyncedProject(db, 5);
    db.close();
    driver = null;
    await expect(run("--action", "seed", "--project-ids", "5", "--count", "5")).rejects.toThrow(/--force/);
    await expect(run("--action", "reset", "--project-ids", "5", "--count", "5")).rejects.toThrow(/--force/);
    expect(await run("--action", "seed", "--project-ids", "5", "--count", "5", "--force")).toMatch(/5\s+\| 5\s/);
  });

  it("delete does not create a database", async () => {
    expect(await run("--action", "delete", "--project-ids", "101")).toContain("No matching local data");
    expect(existsSync(join(dir, "insights.db"))).toBe(false);
  });

  it("requires --project-ids for seed, delete, and reset", async () => {
    for (const action of ["seed", "delete", "reset"]) {
      await expect(run("--action", action)).rejects.toThrow("--project-ids is required for this action");
    }
  });

  it("rejects an unknown action", async () => {
    await expect(run("--action", "explode")).rejects.toThrow(/--action must be one of/);
  });
});

describe("interactive menu", () => {
  const script = (answers: string[]) => {
    const rest = [...answers];
    return async (): Promise<string> => {
      const next = rest.shift();
      if (next === undefined) throw new Error("script exhausted");
      return next;
    };
  };

  it("seeds, lists, deletes all with the prompted defaults, and exits", async () => {
    const db = await open();
    const out: string[] = [];
    const ctx = { driver: db, dbPath: join(dir, "insights.db"), rulesDir: join(dir, "rules") };
    await runInteractiveMenu(
      ctx,
      script([
        "2", "201,202", "40", "n", "5", "", "", "", // seed: ids, count, errors, seed, rate, team, url
        "1",
        "5",
        "4", "", "", // delete all: clear analytics and state default to yes
        "9",
        "7",
      ]),
      (text) => out.push(text),
    );
    const text = out.join("\n");
    expect(text).toMatch(/201\s+\|/);
    expect(text).toMatch(/Processing complete: 40 valid/);
    expect(text).toContain("Removed:");
    expect(text).toContain("Invalid option. Please choose 1-7.");
    expect(text).toContain("Goodbye.");
    expect(await discoverLocalProjects(db)).toEqual([]);
  });
});
