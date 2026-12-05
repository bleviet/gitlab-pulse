import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HttpFetcher } from "../src/adapters.js";
import { NodeSqliteDriver } from "../src/drivers/nodeSqlite.js";
import { InsightsEngine } from "../src/engine.js";
import { parseRestIssue } from "../src/gitlab/client.js";
import { InsightsStore } from "../src/index.js";
import type { InsightsEvent, SchedulerTimers } from "../src/engine.js";
import { NodeRuleFileStore } from "../src/fs/nodeRuleFileStore.js";
import { InvalidRuleSetNameError, RuleSetNotFoundError } from "../src/rules/store.js";
import { BASE_URL, MockGitLab, restIssue, restMergeRequest } from "./gitlab/mockGitLab.js";

const START = new Date("2025-02-01T12:00:00.000Z");

const TEMPLATE_RULE = `
project_ids: []
team: "default"
classification:
  priority:
    P1:
      labels: ["priority::1"]
    P2:
      labels: ["priority::2"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"
      description: "Peer review"
`;

let tmp: string;
let clock: Date;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "insights-engine-"));
  clock = new Date(START);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

function issuesFor(projectId: number, count: number) {
  return Array.from({ length: count }, (_, i) =>
    restIssue(projectId, i + 1, `2025-01-01T10:${String(i).padStart(2, "0")}:00.000Z`, {
      labels: ["priority::1"],
    }),
  );
}

interface SetupOptions {
  projectIds?: number[];
  driver?: NodeSqliteDriver;
  reconcileIntervalMs?: number | null;
  wrapFetch?: (fetch: HttpFetcher) => HttpFetcher;
  gitlab?: MockGitLab;
  token?: string | null;
}

async function setup(options: SetupOptions = {}) {
  const gitlab = options.gitlab ?? new MockGitLab();
  const driver = options.driver ?? new NodeSqliteDriver(":memory:");
  const templateDir = join(tmp, "template");
  mkdirSync(templateDir, { recursive: true });
  const template = new NodeRuleFileStore(templateDir);
  await template.write("default.yaml", TEMPLATE_RULE);
  const ruleFiles = new NodeRuleFileStore(join(tmp, "rules"));
  const engine = new InsightsEngine({
    driver,
    ruleFiles,
    templateRules: template,
    fetch: options.wrapFetch ? options.wrapFetch(gitlab.fetch) : gitlab.fetch,
    gitlab: { baseUrl: BASE_URL, token: options.token === undefined ? "server-token" : options.token },
    projectIds: options.projectIds ?? [1],
    version: "9.9.9",
    now: () => clock,
    reconcileIntervalMs: options.reconcileIntervalMs ?? null,
  });
  await engine.init();
  return { engine, gitlab, driver, ruleFiles };
}

describe("InsightsEngine sync and dashboard", () => {
  it("populates the dashboard after the first sync", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 3), {
      labels: [{ id: 1, name: "priority::1", color: "#f00", description: null }],
    });

    const empty = await engine.getDashboard();
    expect(empty.issues).toEqual([]);
    expect(empty.sync_status.status).toBe("No sync data");

    const summary = await engine.sync();
    expect(summary).toMatchObject({
      synced_projects: [1],
      failed_projects: [],
      updated_issues: 3,
    });

    const payload = await engine.getDashboard();
    expect(payload.version).toBe("9.9.9");
    expect(payload.issues).toHaveLength(3);
    expect(payload.issues.every((i) => i.priority === "P1")).toBe(true);
    expect(payload.label_styles["priority::1"]).toBeDefined();
    expect(payload.sync_status.projects).toMatchObject([{ project_id: 1, issue_count: 3 }]);
    expect(payload.sync_status.last_sync_at).not.toBeNull();
  });

  it("keeps days_in_stage when a comment moves updated_at after the stage change", async () => {
    const { engine, gitlab } = await setup();
    const project = gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-30T00:00:00.000Z", { labels: ["workflow::review"] }),
    ]);
    project.labelEvents.set(1, [
      { id: 1, action: "add", label: { name: "workflow::review" }, created_at: "2025-01-20T00:00:00.000Z" },
    ]);

    await engine.sync();
    expect((await engine.getDashboard()).issues[0]?.days_in_stage).toBe(12);

    project.issues[0] = restIssue(1, 1, "2025-01-31T00:00:00.000Z", { labels: ["workflow::review"] });
    await engine.sync();
    expect((await engine.getDashboard()).issues[0]?.days_in_stage).toBe(12);
  });

  it("stores no history while a project answers 404, and fetches it once the project recovers", async () => {
    const { engine, gitlab, driver } = await setup();
    const project = gitlab.addProject(
      1,
      [restIssue(1, 1, "2025-01-30T00:00:00.000Z", { labels: ["workflow::review"] })],
      { failStatus: 404 },
    );
    project.labelEvents.set(1, [
      { id: 1, action: "add", label: { name: "workflow::review" }, created_at: "2025-01-20T00:00:00.000Z" },
    ]);
    await new InsightsStore(driver).upsertIssues([parseRestIssue(project.issues[0] as Record<string, unknown>)]);

    await engine.sync();

    expect(gitlab.requestsTo(/resource_/)).toHaveLength(0);
    expect(await driver.query("SELECT issue_id FROM issue_history")).toEqual([]);

    project.failStatus = null;
    await engine.sync();

    expect(gitlab.requestsTo(/resource_label_events$/)).toHaveLength(1);
    expect((await engine.getDashboard()).issues[0]?.days_in_stage).toBe(12);
  });

  it("makes no history request for a seeded local project that GitLab does not know", async () => {
    const { engine, gitlab, driver } = await setup();
    await new InsightsStore(driver).upsertIssues([
      parseRestIssue(restIssue(1, 1, "2025-01-30T00:00:00.000Z")),
    ]);

    await engine.sync();

    expect(gitlab.requestsTo(/resource_/)).toHaveLength(0);
    expect(await driver.query("SELECT issue_id FROM issue_history")).toEqual([]);
  });

  it("makes no issue request when nothing changed", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 3));
    await engine.sync();
    gitlab.requests.length = 0;

    const summary = await engine.sync();

    expect(gitlab.issueListRequests()).toHaveLength(0);
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(1);
    expect(summary).toMatchObject({ synced_projects: [], skipped_projects: [1], updated_issues: 0 });
  });

  it("syncs the merge requests of a project that pre-flight skips, and shows them newest first in the dashboard", async () => {
    const { engine, gitlab } = await setup();
    const project = gitlab.addProject(1, issuesFor(1, 2));
    project.mergeRequests = [
      restMergeRequest(1, 1, "2025-01-05T00:00:00.000Z"),
      restMergeRequest(1, 2, "2025-01-06T00:00:00.000Z", { draft: true, reviewers: [{ username: "cy" }] }),
    ];
    project.mergeRequestIssues.set(2, [{ id: 1001 }]);
    expect((await engine.getDashboard()).merge_requests).toEqual([]);

    await engine.sync();
    const first = (await engine.getDashboard()).merge_requests;
    expect(first.map((m) => [m.iid, m.draft, m.reviewers, m.issue_ids])).toEqual([
      [2, true, ["cy"], [1001]],
      [1, false, [], []],
    ]);
    expect(Object.keys(first[0] ?? {}).sort()).toEqual(
      ["assignees", "author", "created_at", "draft", "id", "iid", "issue_ids", "project_id", "reference", "reviewers", "title", "updated_at", "web_url"],
    );

    project.mergeRequests = project.mergeRequests.filter((m) => m.iid !== 2);
    project.mergeRequests.push(restMergeRequest(1, 3, "2025-01-07T00:00:00.000Z"));
    gitlab.requests.length = 0;
    const summary = await engine.sync();

    expect(summary).toMatchObject({ synced_projects: [], skipped_projects: [1], updated_issues: 0 });
    expect(gitlab.issueListRequests()).toHaveLength(0);
    expect((await engine.getDashboard()).merge_requests.map((m) => m.iid)).toEqual([3, 1]);

    project.mergeRequests = [];
    await engine.sync();
    expect((await engine.getDashboard()).merge_requests).toEqual([]);
  });

  it("makes no merge request request for a project that failed or that GitLab does not know", async () => {
    const { engine, gitlab, driver } = await setup({ projectIds: [1, 2] });
    gitlab.addProject(1, issuesFor(1, 1), { failStatus: 403 });
    await new InsightsStore(driver).upsertIssues([parseRestIssue(restIssue(2, 1, "2025-01-30T00:00:00.000Z"))]);

    await engine.sync();

    expect(gitlab.mergeRequestListRequests()).toHaveLength(0);
  });

  it("reports a failing project without throwing and keeps the others", async () => {
    const { engine, gitlab } = await setup({ projectIds: [1, 2] });
    gitlab.addProject(1, issuesFor(1, 1));
    gitlab.addProject(2, issuesFor(2, 1), { failStatus: 403 });

    const summary = await engine.sync();

    expect(summary.synced_projects).toEqual([1]);
    expect(summary.failed_projects).toHaveLength(1);
    expect(summary.failed_projects[0]).toMatchObject({ project_id: 2 });
    expect((await engine.getDashboard()).issues).toHaveLength(1);
  });

  it("serves the cached payload until data changes", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 1));
    await engine.sync();

    const first = await engine.getDashboard();
    expect(await engine.getDashboard()).toBe(first);

    gitlab.projects.get(1)?.issues.push(restIssue(1, 2, "2025-01-02T00:00:00.000Z"));
    await engine.sync();
    const second = await engine.getDashboard();
    expect(second).not.toBe(first);
    expect(second.issues).toHaveLength(2);

    engine.invalidate();
    expect(await engine.getDashboard()).not.toBe(second);
    const third = await engine.getDashboard();
    engine.reprocess();
    expect(await engine.getDashboard()).not.toBe(third);
  });

  it("picks up hand-edited rule files and falls back to the template when they are deleted", async () => {
    const { engine, gitlab, ruleFiles } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();

    const templated = await engine.getDashboard();
    expect(templated.issues.every((i) => i.priority === "P1")).toBe(true);
    expect(await engine.getDashboard()).toBe(templated);

    await ruleFiles.write("default.yaml", TEMPLATE_RULE.replace("priority::1", "priority::9"));
    const edited = await engine.getDashboard();
    expect(edited).not.toBe(templated);
    expect(edited.issues.every((i) => i.priority === "Unset")).toBe(true);
    expect(await engine.getDashboard()).toBe(edited);

    await ruleFiles.write("default.yaml", TEMPLATE_RULE.replace("priority::1", "priority::8"));
    expect(await engine.getDashboard()).not.toBe(edited);

    await ruleFiles.delete("default.yaml");
    const back = await engine.getDashboard();
    expect(back.issues.every((i) => i.priority === "P1")).toBe(true);
  });

  it("rebuilds after a commit from another connection to the same database", async () => {
    const dbPath = join(tmp, "shared.db");
    const driver = new NodeSqliteDriver(dbPath);
    const { engine, gitlab } = await setup({ driver });
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();
    const first = await engine.getDashboard();
    expect(await engine.getDashboard()).toBe(first);

    const other = new NodeSqliteDriver(dbPath);
    await other.run("UPDATE issues SET title = 'Edited elsewhere' WHERE iid = 1");
    other.close();

    const second = await engine.getDashboard();
    expect(second).not.toBe(first);
    expect(second.issues.find((i) => i.iid === 1)?.title).toBe("Edited elsewhere");
    driver.close();
  });

  it("rebuilds the payload after a rule write and reads the template first", async () => {
    const { engine, gitlab, ruleFiles } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();

    const before = await engine.getDashboard();
    expect(before.issues.every((i) => i.priority === "P1")).toBe(true);
    expect(await ruleFiles.list()).toEqual([]);

    const listing = await engine.rules.listRuleSets();
    const stored = listing.ruleSets[0];
    expect(stored?.name).toBe("default");
    await engine.rules.writeText(
      "default",
      TEMPLATE_RULE.replace("priority::1", "priority::9"),
      stored?.revision ?? "",
    );

    const after = await engine.getDashboard();
    expect(after).not.toBe(before);
    expect(after.issues.every((i) => i.priority === "Unset")).toBe(true);
    expect(await ruleFiles.list()).toEqual(["default.yaml"]);
  });

  it("previews a draft rule over the stored issues", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();

    const impact = await engine.previewRule(
      "default",
      TEMPLATE_RULE.replace("priority::1", "priority::9"),
    );

    expect(impact.total_issues).toBe(2);
    expect(impact.project_ids).toEqual([1]);
    expect(impact.priorities).toContainEqual({ name: "P1", before: 2, after: 0 });
    await expect(engine.previewRule("missing", TEMPLATE_RULE)).rejects.toThrow(/does not exist/);
  });

  it("previews an unknown name as a new rule set only with allowNew", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();
    const draft = TEMPLATE_RULE.replace("project_ids: []", "project_ids: [1]");

    const impact = await engine.previewRule("brand-new", draft, { allowNew: true });
    expect(impact.total_issues).toBe(2);
    expect(impact.project_ids).toEqual([1]);

    await expect(engine.previewRule("brand-new", draft)).rejects.toBeInstanceOf(RuleSetNotFoundError);
    await expect(
      engine.previewRule("brand-new", draft, { allowNew: false }),
    ).rejects.toBeInstanceOf(RuleSetNotFoundError);
    await expect(
      engine.previewRule("Bad Name", draft, { allowNew: true }),
    ).rejects.toBeInstanceOf(InvalidRuleSetNameError);
    expect(await engine.previewRule("default", draft, { allowNew: true })).toMatchObject({
      total_issues: 2,
    });
  });

  it("emits started, progress, finished in order", async () => {
    const { engine, gitlab } = await setup({ projectIds: [1, 2] });
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 2));
    const events: InsightsEvent[] = [];
    const unsubscribe = engine.subscribe((event) => events.push(event));

    const summary = await engine.sync();

    expect(events[0]).toEqual({ type: "started" });
    expect(events.at(-1)).toEqual({ type: "finished", success: true, summary });
    const middle = events.slice(1, -1);
    expect(middle.length).toBeGreaterThan(0);
    expect(middle.every((e) => e.type === "progress")).toBe(true);
    const last = middle.at(-1);
    expect(last).toMatchObject({ done_projects: 2, total_projects: 2, updated_issues: 4 });

    unsubscribe();
    events.length = 0;
    await engine.sync();
    expect(events).toEqual([]);
  });

  it("emits finished with success false and rethrows when sync cannot start", async () => {
    const { engine } = await setup({ projectIds: [] });
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));

    await expect(engine.sync()).rejects.toThrow(/No PROJECT_IDS/);

    expect(events.map((e) => e.type)).toEqual(["started", "finished"]);
    expect(events[1]).toMatchObject({ success: false });
  });

  it("fails clearly without a token", async () => {
    const { engine, gitlab } = await setup({ token: null });
    gitlab.addProject(1, issuesFor(1, 1));

    await expect(engine.sync()).rejects.toThrow(/token/i);
    expect(() => engine.gitlabClient()).toThrow(/token/i);
    expect(() => engine.gitlabClient("user-token")).not.toThrow();
  });
});

describe("InsightsEngine single-flight", () => {
  it("shares one run between concurrent callers", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));

    const [a, b] = await Promise.all([engine.sync(), engine.sync()]);

    expect(a).toBe(b);
    expect(events.filter((e) => e.type === "started")).toHaveLength(1);
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(1);

    await engine.sync();
    expect(events.filter((e) => e.type === "started")).toHaveLength(2);
  });

  it("chains exactly one forced run after a run that did not reconcile", async () => {
    let hold: Promise<void> | null = null;
    const { engine, gitlab } = await setup({
      wrapFetch: (fetch) => async (url, init) => {
        await hold;
        return fetch(url, init);
      },
    });
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();
    gitlab.requests.length = 0;
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));

    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plain = engine.sync();
    const forced = engine.sync({ reconcile: true });
    const forcedAgain = engine.sync({ reconcile: true });
    const joined = engine.sync();
    expect(forcedAgain).toBe(forced);
    expect(joined).toBe(plain);
    expect(forced).not.toBe(plain);
    release();

    expect((await plain).reconciled_projects).toEqual([]);
    expect((await forced).reconciled_projects).toEqual([1]);
    expect(events.filter((e) => e.type === "started")).toHaveLength(2);
    expect(gitlab.graphqlRequests("IssueSweep").length).toBeGreaterThan(0);
    expect(gitlab.graphqlRequests("Preflight")).toHaveLength(2);
  });

  it("does not chain when the run in progress already reconciles", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));

    const [a, b] = await Promise.all([engine.sync({ reconcile: true }), engine.sync({ reconcile: true })]);

    expect(a).toBe(b);
    expect(events.filter((e) => e.type === "started")).toHaveLength(1);
  });
});

describe("InsightsEngine restricted sync", () => {
  it("syncs only the given projects", async () => {
    const { engine, gitlab } = await setup({ projectIds: [1, 2] });
    gitlab.addProject(1, issuesFor(1, 1));
    gitlab.addProject(2, issuesFor(2, 1));
    await engine.sync();
    gitlab.projects.get(1)?.issues.push(restIssue(1, 2, "2025-01-02T00:00:00.000Z"));
    gitlab.projects.get(2)?.issues.push(restIssue(2, 2, "2025-01-02T00:00:00.000Z"));
    gitlab.requests.length = 0;

    const summary = await engine.sync({ projectIds: [2, 2] });

    expect(summary).toMatchObject({ synced_projects: [2], skipped_projects: [], updated_issues: 2 });
    expect(gitlab.issueListRequests(1)).toHaveLength(0);
    expect(gitlab.issueListRequests(2).length).toBeGreaterThan(0);
    const counts = (await engine.getDashboard()).sync_status.projects.map((p) => p.issue_count);
    expect(counts).toEqual([1, 2]);
  });

  it("reconciles a restricted run only when forced", async () => {
    const { engine, gitlab } = await setup({ projectIds: [1, 2], reconcileIntervalMs: 3_600_000 });
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 2));

    const plain = await engine.sync({ projectIds: [1] });
    expect(plain.synced_projects).toEqual([1]);
    expect(plain.reconciled_projects).toEqual([]);
    expect(gitlab.graphqlRequests("IssueSweep")).toHaveLength(0);

    const forced = await engine.sync({ projectIds: [1], reconcile: true });
    expect(forced.reconciled_projects).toEqual([1]);
    expect(gitlab.graphqlRequests("IssueSweep").length).toBeGreaterThan(0);

    // Project 2 was never reconciled; an unrestricted run still does it.
    expect((await engine.sync()).reconciled_projects).toEqual([2]);
  });

  it("rejects an empty project list", async () => {
    const { engine } = await setup();
    await expect(engine.sync({ projectIds: [] })).rejects.toThrow(/No projects to sync/);
  });

  it("joins, waits for, or shares runs depending on what the run in progress covers", async () => {
    let hold: Promise<void> | null = null;
    const { engine, gitlab } = await setup({
      projectIds: [1, 2],
      wrapFetch: (fetch) => async (url, init) => {
        await hold;
        return fetch(url, init);
      },
    });
    gitlab.addProject(1, issuesFor(1, 1));
    gitlab.addProject(2, issuesFor(2, 1));
    await engine.sync();
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));
    let day = 4;
    const addIssue = (projectId: number) => {
      day += 1;
      gitlab.projects
        .get(projectId)
        ?.issues.push(restIssue(projectId, day, `2025-01-0${day}T00:00:00.000Z`));
    };

    // A restricted call during an unrestricted run joins it.
    addIssue(1);
    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const all = engine.sync();
    expect(engine.sync({ projectIds: [1] })).toBe(all);
    release();
    expect((await all).synced_projects).toEqual([1]);
    expect(events.filter((e) => e.type === "started")).toHaveLength(1);

    // A restricted call during a run for other projects runs after it.
    addIssue(1);
    addIssue(2);
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = engine.sync({ projectIds: [1] });
    expect(engine.sync({ projectIds: [1] })).toBe(first);
    const second = engine.sync({ projectIds: [2] });
    expect(second).not.toBe(first);
    expect(engine.sync({ projectIds: [2] })).toBe(second);
    release();
    expect((await first).synced_projects).toEqual([1]);
    expect((await second).synced_projects).toEqual([2]);
    expect(events.filter((e) => e.type === "started")).toHaveLength(3);

    // An unrestricted call waits for a restricted run; later calls it covers share it.
    addIssue(1);
    addIssue(2);
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const restricted = engine.sync({ projectIds: [1] });
    const unrestricted = engine.sync();
    expect(unrestricted).not.toBe(restricted);
    expect(engine.sync({ projectIds: [2] })).toBe(unrestricted);
    release();
    expect((await restricted).synced_projects).toEqual([1]);
    expect((await unrestricted).synced_projects).toEqual([2]);
    expect((await unrestricted).skipped_projects).toEqual([1]);
  });
});

describe("InsightsEngine abort", () => {
  it("does not count a project stopped by an abort as synced", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 3), { pageSize: 1 });
    const controller = new AbortController();

    const summary = await engine.sync({ signal: controller.signal, onProgress: (progress) => {
        if (progress.updated_issues > 0) controller.abort();
      },
    });

    expect(summary.updated_issues).toBe(1);
    expect(summary.synced_projects).toEqual([]);
    expect(summary.failed_projects).toEqual([]);
    expect(summary.reconciled_projects).toEqual([]);
  });
});

describe("InsightsEngine tracked projects", () => {
  it("falls back to previously synced projects when projectIds is empty", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(1, issuesFor(1, 2));
    const driver = new NodeSqliteDriver(":memory:");
    await (await setup({ gitlab, driver, projectIds: [1] })).engine.sync();

    gitlab.projects.get(1)?.issues.push(restIssue(1, 3, "2025-01-03T00:00:00.000Z"));
    const { engine } = await setup({ gitlab, driver, projectIds: [] });
    const summary = await engine.sync();

    expect(summary.synced_projects).toEqual([1]);
    expect(summary.updated_issues).toBeGreaterThan(0);
    expect((await engine.getDashboard()).issues).toHaveLength(3);
  });

  it("fails when nothing is configured and nothing synced before", async () => {
    const { engine } = await setup({ projectIds: [] });
    await expect(engine.sync()).rejects.toThrow(
      "No PROJECT_IDS configured and no previously synced projects.",
    );
  });

  it("does not track a project whose only sync failed", async () => {
    const gitlab = new MockGitLab();
    gitlab.addProject(1, issuesFor(1, 1), { failStatus: 403 });
    const driver = new NodeSqliteDriver(":memory:");
    const first = await setup({ gitlab, driver, projectIds: [1] });
    expect((await first.engine.sync()).failed_projects).toHaveLength(1);

    const { engine } = await setup({ gitlab, driver, projectIds: [] });
    await expect(engine.sync()).rejects.toThrow(/No PROJECT_IDS/);
  });
});

describe("InsightsEngine reconcile", () => {
  async function reconcileSetup(reconcileIntervalMs: number | null) {
    const ctx = await setup({ reconcileIntervalMs });
    ctx.gitlab.addProject(1, issuesFor(1, 3));
    return ctx;
  }

  it("reconciles when the interval has elapsed and not before", async () => {
    const { engine, gitlab } = await reconcileSetup(3_600_000);

    const first = await engine.sync();
    expect(first.reconciled_projects).toEqual([1]);

    clock = new Date(START.getTime() + 30 * 60_000);
    gitlab.requests.length = 0;
    const second = await engine.sync();
    expect(second.reconciled_projects).toEqual([]);
    expect(gitlab.graphqlRequests("IssueSweep")).toHaveLength(0);

    clock = new Date(START.getTime() + 61 * 60_000);
    const third = await engine.sync();
    expect(third.reconciled_projects).toEqual([1]);
    expect(gitlab.graphqlRequests("IssueSweep").length).toBeGreaterThan(0);
  });

  it("without an interval reconciles a never-reconciled project once, then only when forced", async () => {
    const { engine, gitlab } = await reconcileSetup(null);

    expect((await engine.sync()).reconciled_projects).toEqual([1]);
    gitlab.requests.length = 0;

    clock = new Date(START.getTime() + 1000 * 3_600_000);
    expect((await engine.sync()).reconciled_projects).toEqual([]);
    expect(gitlab.graphqlRequests("IssueSweep")).toHaveLength(0);

    expect((await engine.sync({ reconcile: true })).reconciled_projects).toEqual([1]);
  });

  it("removes issues GitLab deleted and reports them", async () => {
    const { engine, gitlab } = await reconcileSetup(null);
    await engine.sync();
    const project = gitlab.projects.get(1);
    if (project) project.issues = project.issues.slice(0, 2);

    const summary = await engine.sync({ reconcile: true });

    expect(summary.deleted_issues).toBe(1);
    expect((await engine.getDashboard()).issues).toHaveLength(2);
  });

  it("reports last_full_sync_at as the oldest reconcile of the tracked projects", async () => {
    const { engine, gitlab, driver } = await setup({ projectIds: [1, 2, 3] });
    gitlab.addProject(1, issuesFor(1, 2));
    gitlab.addProject(2, issuesFor(2, 2));
    gitlab.addProject(3, [], {});
    await engine.sync();
    const lastFull = async () => (await engine.getDashboard()).sync_status.last_full_sync_at;
    // Project 3 has no issues and is ignored.
    expect(await lastFull()).toBe("2025-02-01T12:00:00Z");

    await driver.run("UPDATE projects SET last_reconciled_at = ? WHERE id = 2", [
      "2025-01-15T08:00:00.000Z",
    ]);
    engine.invalidate();
    expect(await lastFull()).toBe("2025-01-15T08:00:00Z");

    await driver.run("UPDATE projects SET last_reconciled_at = NULL WHERE id = 1");
    engine.invalidate();
    expect(await lastFull()).toBeNull();
  });
});

describe("InsightsEngine live GitLab helpers", () => {
  it("checks tracking, picks the token, and syncs a single issue", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();
    expect(await engine.isTracked(1)).toBe(true);
    expect(await engine.isTracked(99)).toBe(false);

    gitlab.requests.length = 0;
    await engine.gitlabClient("user-token").getProject(1);
    await engine.gitlabClient().getProject(1);
    expect(gitlab.requests.map((r) => r.headers.Authorization)).toEqual([
      "Bearer user-token",
      "Bearer server-token",
    ]);

    const before = await engine.getDashboard();
    const project = gitlab.projects.get(1);
    const issue = project?.issues[0];
    if (issue) issue.title = "Renamed";
    const synced = await engine.syncSingleIssue(1, 1);
    expect(synced.title).toBe("Renamed");
    const after = await engine.getDashboard();
    expect(after).not.toBe(before);
    expect(after.issues.find((i) => i.iid === 1)?.title).toBe("Renamed");
  });
});

describe("InsightsEngine restart", () => {
  it("keeps cursors in a file database so a restart does not refetch", async () => {
    const dbPath = join(tmp, "insights.db");
    const gitlab = new MockGitLab();
    gitlab.addProject(1, issuesFor(1, 3));

    const first = new NodeSqliteDriver(dbPath);
    await (await setup({ gitlab, driver: first })).engine.sync();
    first.close();
    gitlab.requests.length = 0;

    const second = new NodeSqliteDriver(dbPath);
    const { engine } = await setup({ gitlab, driver: second });
    const cold = await engine.getDashboard();
    expect(cold.issues).toHaveLength(3);

    const summary = await engine.sync();
    expect(gitlab.issueListRequests()).toHaveLength(0);
    expect(summary.skipped_projects).toEqual([1]);
    second.close();
  });
});

class FakeTimers implements SchedulerTimers {
  readonly pending = new Map<number, { callback: () => void; ms: number }>();
  private next = 1;

  setTimeout(callback: () => void, ms: number): number {
    const id = this.next++;
    this.pending.set(id, { callback, ms });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  /** Fires the single pending timer. */
  fire(): void {
    const [entry] = [...this.pending.entries()];
    if (!entry) throw new Error("no pending timer");
    this.pending.delete(entry[0]);
    entry[1].callback();
  }
}

describe("InsightsEngine scheduler", () => {
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  }

  it("reports a disabled status before it starts", async () => {
    const { engine } = await setup();
    expect(await engine.schedulerStatus()).toEqual({
      enabled: false,
      interval_minutes: 0,
      full_sync_interval_hours: null,
      running: false,
      last_started_at: null,
      last_finished_at: null,
      last_success: null,
      last_full_sync_at: null,
      next_run_at: null,
    });
  });

  it("runs immediately, sleeps after each run, and never overlaps", async () => {
    const g = gate();
    const { engine, gitlab } = await setup({
      wrapFetch: (fetch) => async (url, init) => {
        await g.opened;
        return fetch(url, init);
      },
    });
    gitlab.addProject(1, issuesFor(1, 2));
    const timers = new FakeTimers();
    const events: InsightsEvent[] = [];
    engine.subscribe((event) => events.push(event));

    engine.startScheduler({ intervalMs: 5 * 60_000, reconcileIntervalMs: 24 * 3_600_000, timers });

    const running = await engine.schedulerStatus();
    expect(Object.keys(running).sort()).toEqual(
      [
        "enabled",
        "interval_minutes",
        "full_sync_interval_hours",
        "running",
        "last_started_at",
        "last_finished_at",
        "last_success",
        "last_full_sync_at",
        "next_run_at",
      ].sort(),
    );
    expect(running).toMatchObject({
      enabled: true,
      interval_minutes: 5,
      full_sync_interval_hours: 24,
      running: true,
      last_started_at: START.toISOString(),
      last_finished_at: null,
      last_success: null,
      next_run_at: null,
    });
    expect(timers.pending.size).toBe(0);

    g.open();
    await vi.waitFor(() => expect(timers.pending.size).toBe(1));

    const idle = await engine.schedulerStatus();
    expect(idle).toMatchObject({
      running: false,
      last_finished_at: START.toISOString(),
      last_success: true,
      last_full_sync_at: START.toISOString(),
      next_run_at: new Date(START.getTime() + 5 * 60_000).toISOString(),
    });
    expect([...timers.pending.values()].map((t) => t.ms)).toEqual([5 * 60_000]);
    expect(events.filter((e) => e.type === "started")).toHaveLength(1);

    timers.fire();
    await vi.waitFor(() => expect(events.filter((e) => e.type === "finished")).toHaveLength(2));
    await vi.waitFor(() => expect(timers.pending.size).toBe(1));
    expect(events.filter((e) => e.type === "started")).toHaveLength(2);

    engine.stopScheduler();
    expect(timers.pending.size).toBe(0);
    expect((await engine.schedulerStatus()).enabled).toBe(false);
    await Promise.resolve();
    expect(events.filter((e) => e.type === "started")).toHaveLength(2);
  });

  it("records a failed run", async () => {
    const { engine } = await setup({ projectIds: [] });
    const timers = new FakeTimers();

    engine.startScheduler({ intervalMs: 60_000, reconcileIntervalMs: null, timers });
    await vi.waitFor(() => expect(timers.pending.size).toBe(1));

    expect(await engine.schedulerStatus()).toMatchObject({
      running: false,
      last_success: false,
      full_sync_interval_hours: null,
    });
    engine.stopScheduler();
  });

  it("counts a run with per-project failures as successful", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 1), { failStatus: 403 });
    const timers = new FakeTimers();

    engine.startScheduler({ intervalMs: 60_000, reconcileIntervalMs: null, timers });
    await vi.waitFor(() => expect(timers.pending.size).toBe(1));

    expect(await engine.schedulerStatus()).toMatchObject({ running: false, last_success: true });
    engine.stopScheduler();
  });

  it("reports a scheduled run as not running once its finished event fires", async () => {
    const { engine, gitlab } = await setup();
    gitlab.addProject(1, issuesFor(1, 1));
    const timers = new FakeTimers();
    const seen: boolean[] = [];
    engine.subscribe((event) => {
      if (event.type === "finished") {
        void engine.schedulerStatus().then((status) => seen.push(status.running));
      }
    });

    engine.startScheduler({ intervalMs: 60_000, reconcileIntervalMs: null, timers });
    await vi.waitFor(() => expect(seen).toEqual([false]));
    engine.stopScheduler();
  });

  it("restores the reconcile interval when it stops", async () => {
    const { engine, gitlab } = await setup({ reconcileIntervalMs: null });
    gitlab.addProject(1, issuesFor(1, 2));
    await engine.sync();

    clock = new Date(START.getTime() + 2 * 3_600_000);
    const timers = new FakeTimers();
    engine.startScheduler({ intervalMs: 60_000, reconcileIntervalMs: 3_600_000, timers });
    const during = await engine.sync();
    engine.stopScheduler();
    expect(during.reconciled_projects).toEqual([1]);

    clock = new Date(START.getTime() + 5 * 3_600_000);
    expect((await engine.sync()).reconciled_projects).toEqual([]);
  });

  it("rejects a non-positive interval", async () => {
    const { engine } = await setup();
    expect(() => engine.startScheduler({ intervalMs: 0, reconcileIntervalMs: null })).toThrow(
      RangeError,
    );
  });
});

describe("@insights-for-gitlab/core main entry", () => {
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
  const IMPORT_RE =
    /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;

  function walk(file: string, seen: Set<string>, bare: Set<string>): void {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(IMPORT_RE)) {
      const specifier = match[1] as string;
      if (specifier.startsWith(".")) {
        walk(resolve(dirname(file), specifier.replace(/\.js$/, ".ts")), seen, bare);
      } else {
        bare.add(specifier);
      }
    }
  }

  it("only imports browser-safe modules", () => {
    const files = new Set<string>();
    const bare = new Set<string>();
    walk(join(srcDir, "index.ts"), files, bare);

    expect([...bare]).not.toContainEqual(expect.stringMatching(/^node:/));
    expect([...bare].sort()).toEqual(["yaml"]);
    const names = [...files].map((f) => f.slice(srcDir.length + 1));
    expect(names).toContain("engine.ts");
    expect(names.some((n) => n.startsWith("drivers/") || n.startsWith("fs/"))).toBe(false);
    expect(readdirSync(srcDir)).toContain("drivers");
  });
});
