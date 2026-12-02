import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InsightsEngine, InsightsStore, migrate } from "@insights-for-gitlab/core";
import type { RawIssue } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { runCli as runSeedCli } from "../src/tools/seed.js";
import {
  CONTEXT_LABELS,
  SEED_ID_BASE,
  SPIKE_MILESTONE,
  STRESS_LABELS,
  UNDATED_MILESTONES,
  buildLocalIssueUrl,
  generateIssues,
  seedDatabase,
} from "../src/tools/seed.js";
import { seedIfEmpty } from "../src/tools/seedIfEmpty.js";
import { defaultTemplateRulesDir } from "../src/tools/paths.js";

const NOW = new Date("2026-06-01T12:00:00Z");

describe("generateIssues", () => {
  it("is deterministic for the same seed and reference time", () => {
    const a = generateIssues({ count: 150, seed: 42, now: NOW, injectErrors: true });
    const b = generateIssues({ count: 150, seed: 42, now: NOW, injectErrors: true });
    const c = generateIssues({ count: 150, seed: 43, now: NOW, injectErrors: true });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("adds many labels, long descriptions and long titles with stress", () => {
    const plain = generateIssues({ count: 300, seed: 9, now: NOW, injectErrors: true });
    const heavy = generateIssues({ count: 300, seed: 9, now: NOW, injectErrors: true, stress: true });
    expect(STRESS_LABELS.length).toBeGreaterThanOrEqual(100);
    expect(new Set(STRESS_LABELS).size).toBe(STRESS_LABELS.length);
    expect(STRESS_LABELS.some((label) => label.includes(" "))).toBe(true);
    expect(plain.some((issue) => issue.labels.some((label) => STRESS_LABELS.includes(label)))).toBe(false);

    const used = new Set(heavy.flatMap((issue) => issue.labels.filter((label) => STRESS_LABELS.includes(label))));
    expect(used.size).toBe(STRESS_LABELS.length);
    expect(heavy.some((issue) => issue.labels.length > STRESS_LABELS.length)).toBe(true);
    expect(heavy.some((issue) => issue.labels.length === 0)).toBe(true);
    const average = (issues: RawIssue[]): number =>
      issues.reduce((sum, issue) => sum + (issue.description?.length ?? 0), 0) / issues.length;
    expect(average(heavy)).toBeGreaterThan(10 * average(plain));
    expect(heavy.some((issue) => issue.title.length > 200 && issue.title.length <= 255)).toBe(true);
  });

  it("generates the requested number of issues across the projects", () => {
    const issues = generateIssues({ count: 300, projectIds: [101, 102], seed: 1, now: NOW });
    expect(issues).toHaveLength(300);
    expect(new Set(issues.map((i) => i.project_id))).toEqual(new Set([101, 102]));
    expect(issues.every((i) => i.id >= SEED_ID_BASE && Number.isSafeInteger(i.id))).toBe(true);
    expect(new Set(issues.map((i) => i.id)).size).toBe(300);
    for (const projectId of [101, 102]) {
      const iids = issues.filter((i) => i.project_id === projectId).map((i) => i.iid);
      expect(iids.slice().sort((a, b) => a - b)).toEqual(iids.map((_, index) => index + 1));
    }
  });

  it("mixes open and closed issues and keeps dates ordered and within the window", () => {
    const issues = generateIssues({ count: 500, seed: 5, now: NOW });
    const closed = issues.filter((i) => i.state === "closed");
    expect(closed.length / issues.length).toBeGreaterThan(0.5);
    expect(closed.length / issues.length).toBeLessThan(0.7);
    for (const issue of issues) {
      expect(issue.state === "closed").toBe(issue.closed_at !== null);
      expect(Date.parse(issue.created_at)).toBeLessThanOrEqual(NOW.getTime());
      expect(Date.parse(issue.updated_at)).toBeGreaterThanOrEqual(Date.parse(issue.created_at));
      expect(Date.parse(issue.updated_at)).toBeLessThanOrEqual(NOW.getTime());
      if (issue.closed_at) expect(Date.parse(issue.closed_at)).toBeGreaterThanOrEqual(Date.parse(issue.created_at));
    }
  });

  it("bounds the team size and honours the assignment rate", () => {
    const all = generateIssues({ count: 120, projectIds: [101], seed: 42, assignmentRate: 1, maxTeamMembers: 5, now: NOW });
    expect(new Set(all.map((i) => i.assignee))).toHaveProperty("size", 5);
    expect(all.every((i) => i.web_url?.includes("issue_source=local"))).toBe(true);

    const none = generateIssues({ count: 30, seed: 7, assignmentRate: 0, now: NOW });
    expect(none.every((i) => i.assignee === null)).toBe(true);

    const some = generateIssues({ count: 200, seed: 7, assignmentRate: 0.5, now: NOW });
    expect(some.filter((i) => i.assignee !== null)).toHaveLength(100);
  });

  it("rejects invalid options", () => {
    expect(() => generateIssues({ assignmentRate: 1.5 })).toThrow(/assignment_rate/);
    expect(() => generateIssues({ maxTeamMembers: 0 })).toThrow(/max_team_members/);
    expect(() => generateIssues({ projectIds: [] })).toThrow(/project ID/);
  });

  it("uses labels the default rules recognise", () => {
    const issues = generateIssues({ count: 400, seed: 3, now: NOW });
    const labels = new Set(issues.flatMap((i) => i.labels));
    for (const expected of ["type::bug", "type::feature", "type::task", "impact::high", "priority::1", "workflow::done"]) {
      expect(labels.has(expected)).toBe(true);
    }
    expect([...labels].some((l) => CONTEXT_LABELS.includes(l))).toBe(true);
    for (const issue of issues.filter((i) => i.state === "closed")) {
      expect(issue.labels.some((l) => l.startsWith("workflow::"))).toBe(true);
    }
  });

  it("wires child tasks to parent issues of the same project", () => {
    const issues = generateIssues({ count: 300, projectIds: [101, 102], seed: 42, now: NOW });
    const byScope = new Map(issues.map((i) => [`${i.project_id}:${i.iid}`, i]));
    const tasks = issues.filter((i) => i.parent_id !== null);
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) {
      const parent = byScope.get(`${task.project_id}:${task.parent_id}`);
      expect(parent?.project_id).toBe(task.project_id);
      expect(parent?.work_item_type).toBe("ISSUE");
      expect(parent?.child_ids).toContain(task.iid);
      if (parent?.milestone) expect(task.milestone).toBe(parent.milestone);
    }
    expect(issues.some((i) => i.child_ids.length >= 2)).toBe(true);
  });

  it("seeds dated, undated, and spike milestones", () => {
    const issues = generateIssues({ count: 400, seed: 42, now: NOW });
    const withMilestone = issues.filter((i) => i.milestone !== null);
    const undated = withMilestone.filter((i) => UNDATED_MILESTONES.includes(i.milestone as string));
    expect(undated.some((i) => i.state === "opened")).toBe(true);
    expect(undated.every((i) => i.milestone_due_date === null)).toBe(true);
    expect(withMilestone.some((i) => i.milestone_due_date !== null && i.milestone_start_date !== null)).toBe(true);

    const spike = withMilestone.filter((i) => i.milestone === SPIKE_MILESTONE);
    expect(spike.length).toBeGreaterThanOrEqual(1);
    expect(spike.every((i) => i.state === "closed")).toBe(true);

    const dueDates = new Map<string, Set<string | null>>();
    for (const i of withMilestone) {
      const set = dueDates.get(i.milestone as string) ?? new Set();
      set.add(i.milestone_due_date);
      dueDates.set(i.milestone as string, set);
    }
    expect([...dueDates.values()].every((set) => set.size <= 1)).toBe(true);
  });

  it("injects quality problems only when asked", () => {
    const clean = generateIssues({ count: 1500, seed: 11, now: NOW, injectErrors: false });
    const dirty = generateIssues({ count: 1500, seed: 11, now: NOW, injectErrors: true });
    const knownIids = (issues: typeof clean) => new Set(issues.map((i) => `${i.project_id}:${i.iid}`));
    const orphans = (issues: typeof clean) =>
      issues.filter((i) => i.parent_id !== null && !knownIids(issues).has(`${i.project_id}:${i.parent_id}`));
    const unlabelled = (issues: typeof clean) => issues.filter((i) => i.labels.length === 0);
    const conflicting = (issues: typeof clean) =>
      issues.filter((i) => i.labels.includes("type::bug") && i.labels.includes("type::feature"));

    expect(orphans(clean)).toHaveLength(0);
    expect(unlabelled(clean)).toHaveLength(0);
    expect(conflicting(clean)).toHaveLength(0);
    expect(orphans(dirty).length).toBeGreaterThan(0);
    expect(unlabelled(dirty).length).toBeGreaterThan(0);
    expect(conflicting(dirty).length).toBeGreaterThan(0);
  });
});

describe("buildLocalIssueUrl", () => {
  it("builds the dashboard deep link", () => {
    expect(buildLocalIssueUrl(101, 7, "https://x.test/insights/")).toBe(
      "https://x.test/insights/?issue_source=local&issue_project_id=101&issue_iid=7",
    );
  });
});

describe("seedDatabase", () => {
  let driver: NodeSqliteDriver;
  beforeEach(() => {
    driver = new NodeSqliteDriver(":memory:");
  });
  afterEach(() => driver.close());

  it("writes the same rows for the same seed and time", async () => {
    const other = new NodeSqliteDriver(":memory:");
    try {
      await seedDatabase(driver, { count: 120, seed: 9, now: NOW });
      await seedDatabase(other, { count: 120, seed: 9, now: NOW });
      const a = new InsightsStore(driver);
      const b = new InsightsStore(other);
      expect(await a.listIssues()).toEqual(await b.listIssues());
      expect(await a.listProjects()).toEqual(await b.listProjects());
    } finally {
      other.close();
    }
  });

  it("stores issues with project rows that carry sync cursors", async () => {
    const result = await seedDatabase(driver, { count: 90, projectIds: [201, 202], seed: 2, now: NOW });
    expect(result.issues).toBe(90);
    const store = new InsightsStore(driver);
    const projects = await store.listProjects();
    expect(projects.map((p) => p.id)).toEqual([201, 202]);
    expect(projects.reduce((sum, p) => sum + p.issue_count, 0)).toBe(90);
    for (const project of projects) {
      expect(project.path_with_namespace).toBe(`local/project-${project.id}`);
      expect(project.last_sync_at).toBe("2026-06-01T12:00:00.000Z");
      expect(project.last_reconciled_at).toBe("2026-06-01T12:00:00.000Z");
      expect(project.last_error).toBeNull();
      const newest = (await store.listIssues(project.id)).map((i) => i.updated_at).sort().at(-1);
      expect(project.last_issue_updated_at).toBe(newest);
    }
  });

  it("derives child ids in the store from the seeded parents", async () => {
    await seedDatabase(driver, { count: 300, projectIds: [101], seed: 42, now: NOW });
    const issues = await new InsightsStore(driver).listIssues();
    expect(issues.some((i) => i.child_ids.length >= 2)).toBe(true);
  });

  it("replaces a project's data on reseed and leaves other projects alone", async () => {
    await seedDatabase(driver, { count: 60, projectIds: [101, 102], seed: 1, now: NOW });
    const store = new InsightsStore(driver);
    const before102 = await store.listIssues(102);
    await seedDatabase(driver, { count: 40, projectIds: [101], seed: 2, now: NOW });
    expect(await store.listIssues(101)).toHaveLength(40);
    expect(await store.listIssues(102)).toEqual(before102);
  });

  it("does not overwrite issues of other projects with colliding ids", async () => {
    await seedDatabase(driver, { count: 50, projectIds: [101], seed: 1, now: NOW });
    const store = new InsightsStore(driver);
    const before = await store.listIssues(101);
    await seedDatabase(driver, { count: 50, projectIds: [202], seed: 1, now: NOW });
    expect(await store.listIssues(101)).toEqual(before);
    expect(await store.listIssues(202)).toHaveLength(50);
    const ids101 = new Set(before.map((i) => i.id));
    expect((await store.listIssues(202)).some((i) => ids101.has(i.id))).toBe(false);
  });

  it("keeps seeded rows untouched when a real issue with a small id is upserted", async () => {
    await seedDatabase(driver, { count: 40, projectIds: [101], seed: 1, now: NOW });
    const store = new InsightsStore(driver);
    const before = await store.listIssues(101);
    const real: RawIssue = { ...(before[0] as RawIssue), id: 7, iid: 1000, title: "Real", parent_id: null, child_ids: [] };
    await store.upsertIssues([real, { ...real, id: 8, iid: 1, project_id: 555 }]);
    expect((await store.listIssues(101)).filter((i) => i.id !== 7)).toEqual(before);
    expect((await store.listIssues(555)).map((i) => i.id)).toEqual([8]);
  });

  it("seeds next to synced rows without collisions", async () => {
    const store = new InsightsStore(driver);
    await migrate(driver);
    const base: RawIssue = { ...(generateIssues({ count: 1, seed: 1, now: NOW })[0] as RawIssue), parent_id: null, child_ids: [] };
    await store.upsertIssues([
      { ...base, id: 3_100_000, iid: 1, project_id: 202 },
      { ...base, id: 3_100_001, iid: 2, project_id: 202 },
    ]);
    await seedDatabase(driver, { count: 30, projectIds: [101, 203], seed: 3, now: NOW });
    const synced = await store.listIssues(202);
    expect(synced.map((i) => i.id)).toEqual([3_100_000, 3_100_001]);
    expect(await store.listIssues(101).then((l) => l.length) + (await store.listIssues(203)).length).toBe(30);
  });

  it("rejects project ids that would overflow the seeded id range", () => {
    expect(() => generateIssues({ count: 1, projectIds: [2 ** 30] })).toThrow(/Project IDs/);
  });

  it("produces quality hints in the dashboard payload with --inject-errors", async () => {
    const hintsFor = async (injectErrors: boolean): Promise<string[]> => {
      const db = new NodeSqliteDriver(":memory:");
      try {
        await seedDatabase(db, { count: 1000, seed: 42, now: NOW, injectErrors });
        const engine = new InsightsEngine({
          driver: db,
          ruleFiles: new NodeRuleFileStore(join(tmpdir(), "insights-tools-no-rules")),
          templateRules: new NodeRuleFileStore(defaultTemplateRulesDir()),
          fetch: globalThis.fetch,
          gitlab: { baseUrl: "", token: null },
          projectIds: [],
          version: "test",
          now: () => NOW,
        });
        const payload = await engine.getDashboard();
        expect(payload.issues).toHaveLength(1000);
        return payload.issues.flatMap((i) => i.quality_hints);
      } finally {
        db.close();
      }
    };
    const dirty = await hintsFor(true);
    const clean = await hintsFor(false);
    expect(dirty.some((h) => h.startsWith("Mixed type labels"))).toBe(true);
    expect(dirty.length).toBeGreaterThan(0);
    expect(clean.some((h) => h.startsWith("Mixed type labels"))).toBe(false);
  });
});

describe("seedIfEmpty", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "insights-seed-guard-"));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function withDriver(run: (driver: NodeSqliteDriver) => Promise<void>): Promise<void> {
    const driver = new NodeSqliteDriver(":memory:");
    try {
      await migrate(driver);
      await run(driver);
    } finally {
      driver.close();
    }
  }

  it("seeds an empty database once and then leaves it alone", async () => {
    await withDriver(async (driver) => {
      const log = vi.fn();
      expect(await seedIfEmpty(driver, { dataDir, liveConfigured: false }, log)).toBe(true);
      const store = new InsightsStore(driver);
      expect(await store.listIssues()).toHaveLength(1000);
      expect((await store.listProjects()).map((p) => p.id)).toEqual([101, 102, 103]);
      expect(await seedIfEmpty(driver, { dataDir, liveConfigured: false }, log)).toBe(false);
      expect(await store.listIssues()).toHaveLength(1000);
    });
  });

  it("skips when legacy Parquet data is in the data directory", async () => {
    mkdirSync(join(dataDir, "processed"), { recursive: true });
    writeFileSync(join(dataDir, "processed", "issues_42.parquet"), "");
    await withDriver(async (driver) => {
      const log = vi.fn();
      expect(await seedIfEmpty(driver, { dataDir, liveConfigured: false }, log)).toBe(false);
      expect(await new InsightsStore(driver).listIssues()).toHaveLength(0);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("issues_*.parquet"));
    });
  });

  it("skips when GitLab access is configured", async () => {
    await withDriver(async (driver) => {
      const log = vi.fn();
      expect(await seedIfEmpty(driver, { dataDir, liveConfigured: true }, log)).toBe(false);
      expect(await new InsightsStore(driver).listIssues()).toHaveLength(0);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("GITLAB_TOKEN"));
    });
  });

  it("skips when the database already has a project row", async () => {
    await withDriver(async (driver) => {
      await driver.run("INSERT INTO projects (id) VALUES (7)");
      const log = vi.fn();
      expect(await seedIfEmpty(driver, { dataDir, liveConfigured: false }, log)).toBe(false);
      expect(await new InsightsStore(driver).listIssues()).toHaveLength(0);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("project"));
    });
  });
});

describe("seed CLI", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "insights-seed-cli-"));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes <output>/insights.db", async () => {
    await runSeedCli(["--count", "40", "--projects", "301,302", "--seed", "5", "--output", dir, "--inject-errors"]);
    const driver = new NodeSqliteDriver(join(dir, "insights.db"));
    try {
      const issues = await new InsightsStore(driver).listIssues();
      expect(issues).toHaveLength(40);
      expect(new Set(issues.map((i) => i.project_id))).toEqual(new Set([301, 302]));
    } finally {
      driver.close();
    }
  });

  it("rejects a malformed number", async () => {
    await expect(runSeedCli(["--count", "ten", "--output", dir])).rejects.toThrow(/--count/);
  });
});
