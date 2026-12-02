#!/usr/bin/env node
/**
 * Synthetic data generator. Writes issues and
 * project sync rows into a `insights.db` so the dashboard can be tested without
 * GitLab access. Seeded `id`s live in a reserved range at and above 2^40 that
 * real GitLab ids never reach; `iid` counts 1..n per project and `parent_id`
 * is the parent's iid, as in synced data.
 */

import "./quietWarnings.js";

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { InsightsStore, migrate } from "@insights-for-gitlab/core";
import type { RawIssue, SqlDriver } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";

import { UsageError, parseFloatValue, parseInteger, parseProjectIds, runTool } from "./cli.js";
import { DB_FILE_NAME, defaultDataDir, isMainModule } from "./paths.js";
import { assertNoSyncedProjects, deleteProjectData, localProjectPath } from "./projectData.js";
import { Random } from "./random.js";
import { ADJECTIVES, NOUNS, VERBS, Words } from "./words.js";

export const DEFAULT_PROJECT_IDS: readonly number[] = [101, 102, 103];
export const DEFAULT_ASSIGNMENT_RATE = 0.95;
export const DEFAULT_MAX_TEAM_MEMBERS = 12;
export const DEFAULT_DASHBOARD_URL_BASE = "http://localhost:8501";
export const UNDATED_MILESTONES: readonly string[] = ["v2.0", "Tech Debt", "Customer Requests"];
export const SPIKE_MILESTONE = "Spike: GraphQL sync";

/** First seeded issue id; real GitLab ids stay far below it. */
export const SEED_ID_BASE = 2 ** 40;
/** Id slots per project: seeded id = SEED_ID_BASE + projectId * SEED_PROJECT_SPAN + iid. */
const SEED_PROJECT_SPAN = 2 ** 24;
/** Keeps the highest seeded id a safe integer. */
const MAX_SEED_PROJECT_ID = 2 ** 28;

/** The globally unique, collision-free id of a seeded issue. */
export const seededIssueId = (projectId: number, iid: number): number =>
  SEED_ID_BASE + projectId * SEED_PROJECT_SPAN + iid;

const TYPE_LABELS = ["type::bug", "type::feature", "type::task"] as const;
const IMPACT_LABELS = ["impact::critical", "impact::high", "impact::medium", "impact::low"] as const;
const PRIORITY_LABELS = ["priority::1", "priority::2", "priority::3"] as const;
export const CONTEXT_LABELS: readonly string[] = [
  "project::A",
  "project::B",
  "project::C",
  "p1-urgent",
  "critical-incident",
  "security",
  "cve",
];
const WORKFLOW_LABELS = [
  "workflow::architecture",
  "workflow::implementation",
  "workflow::review",
  "workflow::test",
  "workflow::done",
] as const;
const WORK_ITEM_TYPES = ["ISSUE", "TASK"] as const;

/**
 * Extra labels of `--stress`: none matches a prefix of the default rules, so
 * classification is unchanged. The spaced names exercise quoting in search.
 */
export const STRESS_LABELS: readonly string[] = [
  ...NOUNS.map((noun) => `component::${noun}`),
  ...VERBS.map((verb) => `action::${verb}`),
  ...ADJECTIVES.map((adjective) => `quality::${adjective}`),
  ...ADJECTIVES.flatMap((adjective) => NOUNS.slice(0, 3).map((noun) => `${adjective} ${noun}`)),
];

const MS_PER_SECOND = 1000;
const MS_PER_DAY = 86_400_000;
const MILESTONE_BASE_MS = Date.UTC(2025, 0, 1);

export interface SeedOptions {
  /** Number of issues to generate. */
  count: number;
  projectIds: readonly number[];
  /** Years of history to simulate. */
  years: number;
  injectErrors: boolean;
  /** Heavy data for performance tests: many labels, long descriptions and titles. */
  stress: boolean;
  /** Same seed and `now` give the same rows; omitted: random. */
  seed?: number;
  /** Ratio of issues assigned to a team member, 0 to 1. */
  assignmentRate: number;
  maxTeamMembers: number;
  dashboardUrlBase: string;
  /** Reference time for dates; defaults to the current time. */
  now?: Date;
}

export type SeedInput = Partial<SeedOptions>;

export function resolveSeedOptions(input: SeedInput): SeedOptions {
  const options: SeedOptions = {
    count: input.count ?? 1000,
    projectIds: input.projectIds ?? DEFAULT_PROJECT_IDS,
    years: input.years ?? 2,
    injectErrors: input.injectErrors ?? false,
    stress: input.stress ?? false,
    assignmentRate: input.assignmentRate ?? DEFAULT_ASSIGNMENT_RATE,
    maxTeamMembers: input.maxTeamMembers ?? DEFAULT_MAX_TEAM_MEMBERS,
    dashboardUrlBase: input.dashboardUrlBase ?? DEFAULT_DASHBOARD_URL_BASE,
  };
  if (input.seed !== undefined) options.seed = input.seed;
  if (input.now !== undefined) options.now = input.now;
  if (!Number.isInteger(options.count) || options.count < 0) throw new UsageError("count must be a non-negative integer");
  if (options.projectIds.length === 0) throw new UsageError("At least one project ID is required");
  if (!options.projectIds.every((id) => Number.isInteger(id) && id > 0 && id < MAX_SEED_PROJECT_ID)) {
    throw new UsageError(`Project IDs must be integers between 1 and ${MAX_SEED_PROJECT_ID - 1}`);
  }
  if (options.count >= SEED_PROJECT_SPAN) throw new UsageError(`count must be below ${SEED_PROJECT_SPAN}`);
  if (!(options.assignmentRate >= 0 && options.assignmentRate <= 1)) {
    throw new UsageError("assignment_rate must be between 0.0 and 1.0");
  }
  if (!Number.isInteger(options.maxTeamMembers) || options.maxTeamMembers < 1) {
    throw new UsageError("max_team_members must be at least 1");
  }
  return options;
}

/** The deep link a seeded issue opens in the dashboard. */
export function buildLocalIssueUrl(
  projectId: number,
  issueIid: number,
  dashboardUrlBase: string = DEFAULT_DASHBOARD_URL_BASE,
): string {
  const query = new URLSearchParams({
    issue_source: "local",
    issue_project_id: String(projectId),
    issue_iid: String(issueIid),
  });
  return `${dashboardUrlBase.replace(/\/+$/, "")}/?${query.toString()}`;
}

const iso = (ms: number): string => new Date(ms).toISOString();

function randomDate(rng: Random, startMs: number, endMs: number): number {
  const seconds = Math.max(0, Math.floor((endMs - startMs) / MS_PER_SECOND));
  return startMs + rng.int(0, seconds) * MS_PER_SECOND;
}

function buildTeamMembers(words: Words, size: number): string[] {
  const members: string[] = [];
  const seen = new Set<string>();
  let attempts = 0;
  while (members.length < size) {
    attempts += 1;
    let name = words.userName();
    if (attempts > size * 20) name = `${name}${attempts}`;
    if (seen.has(name)) continue;
    seen.add(name);
    members.push(name);
  }
  return members;
}

function buildAssigneeSequence(
  rng: Random,
  count: number,
  team: readonly string[],
  assignmentRate: number,
): (string | null)[] {
  const assignees: (string | null)[] = new Array<string | null>(count).fill(null);
  const assignedCount = Math.min(count, Math.round(count * assignmentRate));
  if (assignedCount === 0) return assignees;

  const assignedIndexes = rng.sample(
    Array.from({ length: count }, (_, i) => i),
    assignedCount,
  );
  const guaranteed = [...team];
  rng.shuffle(guaranteed);
  const guaranteedCount = Math.min(guaranteed.length, assignedCount);
  for (let i = 0; i < guaranteedCount; i++) {
    assignees[assignedIndexes[i] as number] = guaranteed[i] as string;
  }
  for (const index of assignedIndexes.slice(guaranteedCount)) {
    assignees[index] = rng.choice(team);
  }
  return assignees;
}

function generateLabels(rng: Random, injectErrors: boolean, state: "opened" | "closed"): string[] {
  const labels: string[] = [];
  if (injectErrors && rng.next() < 0.05) return [];
  if (injectErrors && rng.next() < 0.01) return ["type::bug", "type::feature"];

  if (rng.next() < 0.95) labels.push(rng.choice(TYPE_LABELS));
  if (rng.next() < 0.75) labels.push(rng.choice(IMPACT_LABELS));
  if (rng.next() < 0.7) labels.push(rng.choice(PRIORITY_LABELS));
  if (rng.next() < 0.8) {
    if (rng.next() < 0.3) labels.push(...rng.sample(CONTEXT_LABELS, rng.int(2, 3)));
    else labels.push(rng.choice(CONTEXT_LABELS));
  }

  const active = WORKFLOW_LABELS.slice(0, -1);
  if (state === "closed") {
    labels.push(rng.next() < 0.9 ? "workflow::done" : rng.choice(active));
  } else {
    labels.push(rng.choice(active));
  }
  return labels;
}

function generateTitle(rng: Random, words: Words, labels: readonly string[]): string {
  let templates: string[];
  if (labels.includes("type::bug")) {
    templates = [
      `Fix ${words.word()} error in ${words.word()} module`,
      `Bug: ${words.sentence(4)}`,
      `Crash when ${words.verb()}ing ${words.word()}`,
      `Error handling for ${words.word()} fails`,
    ];
  } else if (labels.includes("type::feature")) {
    templates = [
      `Add ${words.word()} feature to ${words.word()}`,
      `Implement ${words.word()} functionality`,
      `Feature: ${words.sentence(4)}`,
      `Enable ${words.word()} support`,
    ];
  } else {
    templates = [
      `Update ${words.word()} documentation`,
      `Refactor ${words.word()} component`,
      `Task: ${words.sentence(4)}`,
      `Clean up ${words.word()} code`,
      "Investigate vulnerability report",
      `Review CVE-2024-${rng.int(1000, 9999)}`,
    ];
  }
  if (rng.next() < 0.3) {
    const keywords = ["Go", "SQL", "Postgres", "Database", "Vulnerability", "Exploit"];
    templates.push(`${rng.choice(keywords)}: ${words.sentence(5)}`);
  }
  return rng.choice(templates);
}

function generateDescription(rng: Random, words: Words, labels: readonly string[]): string {
  let templates: string[];
  if (labels.includes("type::bug")) {
    templates = [
      `## Bug Description
The ${words.word()} module is throwing an unexpected error when processing ${words.word()} requests.

### Steps to Reproduce
1. Navigate to the ${words.word()} page
2. Click on ${words.word()} button
3. Observe the error in console

### Expected Behavior
The system should ${words.sentence(6)}

### Actual Behavior
Instead, we see: \`ERROR: ${words.sentence(4)}\`

### Environment
- Version: ${rng.int(1, 5)}.${rng.int(0, 9)}.${rng.int(0, 99)}
- OS: ${rng.choice(["Linux", "Windows", "macOS"])}
`,
      `Error observed in production:
\`\`\`
${words.word().toUpperCase()}_ERROR: Failed to ${words.word()} the ${words.word()}
Stack trace:
  at ${words.word()}.${words.word()}() line ${rng.int(10, 500)}
  at ${words.word()}.${words.word()}() line ${rng.int(10, 500)}
\`\`\`

This started occurring after the last deployment. Affects approximately ${rng.int(1, 50)}% of users.
`,
    ];
  } else if (labels.includes("type::feature")) {
    templates = [
      `## Feature Request

### Description
As a user, I want to be able to ${words.sentence(6)} so that I can ${words.sentence(5)}.

### Acceptance Criteria
- [ ] ${words.sentence(6)}
- [ ] ${words.sentence(5)}
- [ ] ${words.sentence(4)}

### Technical Notes
This will require modifications to the ${words.word()} component.
`,
      `Implement ${words.word()} functionality to improve user experience.

**Business Value:** ${words.sentence(8)}

**Technical Approach:**
1. Update the ${words.word()} API endpoint
2. Add new ${words.word()} validation
3. Modify the ${words.word()} component
`,
    ];
  } else {
    templates = [
      `## Task Description

${words.paragraph(3)}

### Checklist
- [ ] Review ${words.word()} documentation
- [ ] Update ${words.word()} configuration
- [ ] Test changes in staging
`,
      `${words.paragraph(2)}

Related to: ${words.word()} refactoring initiative.
`,
    ];
  }
  return rng.choice(templates);
}

/** 5-40 labels from `STRESS_LABELS`; 2% of issues carry all of them. */
function stressLabels(rng: Random): string[] {
  if (rng.next() < 0.02) return [...STRESS_LABELS];
  return rng.sample(STRESS_LABELS, rng.int(5, 40));
}

/** Markdown sections of about 1 KB each: 2-50 per issue, 300 (about 300 KB) for 1%. */
function stressDescription(rng: Random, words: Words): string {
  const sections = rng.next() < 0.01 ? 300 : rng.int(2, 50);
  const parts: string[] = [];
  for (let i = 1; i <= sections; i++) {
    parts.push(`### ${i}. ${words.sentence(5)}

${words.paragraph(rng.int(4, 10))}

| ${words.word()} | ${words.word()} | ${words.word()} |
|---|---|---|
| ${words.verb()} | ${rng.int(1, 999)} ms | ${words.sentence(3)} |

\`\`\`
${words.word()}.${words.verb()}(${words.word()}) // line ${rng.int(1, 9999)}
\`\`\`

- [ ] ${words.sentence(6)}
- [x] ${words.sentence(4)}
`);
  }
  return parts.join("\n");
}

/** A title near GitLab's 255-character limit. */
function stressTitle(words: Words, title: string): string {
  let long = title;
  while (long.length < 240) long = `${long} ${words.sentence(6)}`;
  return long.slice(0, 255);
}

function priorityRank(issue: RawIssue): number {
  if (issue.labels.includes("priority::1")) return 0;
  if (issue.labels.includes("priority::2")) return 1;
  if (issue.labels.includes("priority::3")) return 2;
  return 3;
}

/** Candidate parents ordered like the dashboard's default sort: P1 first, then oldest update. */
function byPriorityThenUpdate(a: RawIssue, b: RawIssue): number {
  return priorityRank(a) - priorityRank(b) || Date.parse(a.updated_at) - Date.parse(b.updated_at);
}

/** Copies milestone and context labels from the parent so both stay in scope together. */
function syncChildScope(task: RawIssue, parent: RawIssue): void {
  if (parent.milestone !== null) {
    task.milestone = parent.milestone;
    task.milestone_id = parent.milestone_id;
    task.milestone_due_date = parent.milestone_due_date;
    task.milestone_start_date = parent.milestone_start_date;
  }
  if (task.labels.length === 0) return;
  const parentContexts = parent.labels.filter((label) => CONTEXT_LABELS.includes(label));
  if (parentContexts.length === 0) return;
  task.labels = [...task.labels.filter((label) => !CONTEXT_LABELS.includes(label)), ...parentContexts];
}

/** Child TASKs under parent ISSUEs of the same project (2-5 tasks per parent). */
function assignTaskHierarchy(rng: Random, issues: RawIssue[], injectErrors: boolean): void {
  const byProjectState = new Map<string, RawIssue[]>();
  const byProject = new Map<number, RawIssue[]>();
  const push = <K,>(map: Map<K, RawIssue[]>, key: K, issue: RawIssue): void => {
    const list = map.get(key);
    if (list) list.push(issue);
    else map.set(key, [issue]);
  };
  for (const issue of issues) {
    if (issue.work_item_type !== "ISSUE") continue;
    push(byProjectState, `${issue.project_id}:${issue.state}`, issue);
    push(byProject, issue.project_id, issue);
  }
  for (const group of byProjectState.values()) group.sort(byPriorityThenUpdate);
  for (const group of byProject.values()) group.sort(byPriorityThenUpdate);

  const capacity = new Map<number, number>();
  for (const issue of issues) {
    if (issue.work_item_type === "ISSUE") capacity.set(issue.id, rng.int(2, 5));
  }
  const zombieParent = issues.reduce((max, issue) => Math.max(max, issue.iid + 1), 99_999);

  for (const task of issues) {
    if (task.work_item_type !== "TASK") continue;
    if (rng.next() >= 0.92) continue;
    if (injectErrors && rng.next() < 0.02) {
      task.parent_id = zombieParent;
      continue;
    }
    const candidates = byProjectState.get(`${task.project_id}:${task.state}`) ?? byProject.get(task.project_id);
    if (!candidates || candidates.length === 0) continue;

    const parent =
      candidates.find((candidate) => candidate.child_ids.length < (capacity.get(candidate.id) ?? 3)) ??
      rng.choice(candidates);
    task.parent_id = parent.iid;
    parent.child_ids.push(task.iid);
    syncChildScope(task, parent);
  }
}

/** A few closed leaf issues in an undated milestone that has no open issues. */
function assignClosedSpikeMilestone(issues: RawIssue[]): void {
  const candidates = issues.filter(
    (issue) =>
      issue.state === "closed" && issue.milestone === null && issue.parent_id === null && issue.child_ids.length === 0,
  );
  for (const issue of candidates.slice(0, 5)) {
    issue.milestone = SPIKE_MILESTONE;
    issue.milestone_id = 610;
  }
}

/**
 * Generates synthetic issues: ~60% closed, ~72% ISSUE / ~28% TASK, milestones
 * on ~60%, labels the default rules recognise, and with `injectErrors` issues
 * without labels, conflicting type labels, and tasks with a missing parent.
 */
export function generateIssues(input: SeedInput = {}): RawIssue[] {
  const options = resolveSeedOptions(input);
  const rng = new Random(options.seed ?? Math.floor(Math.random() * 2 ** 32));
  const words = new Words(rng);
  const nowMs = Math.floor((options.now ?? new Date()).getTime() / MS_PER_SECOND) * MS_PER_SECOND;
  const startMs = nowMs - options.years * 365 * MS_PER_DAY;
  const team = buildTeamMembers(words, options.maxTeamMembers);
  const assignees = buildAssigneeSequence(rng, options.count, team, options.assignmentRate);

  const issues: RawIssue[] = [];
  const nextIid = new Map<number, number>();
  for (let i = 0; i < options.count; i++) {
    const projectId = rng.choice(options.projectIds);
    const iid = (nextIid.get(projectId) ?? 0) + 1;
    nextIid.set(projectId, iid);
    const createdMs = randomDate(rng, startMs, nowMs);

    const closed = rng.next() < 0.6;
    const state = closed ? "closed" : "opened";
    const closedMs = closed ? Math.min(createdMs + Math.floor(rng.exponential(14)) * MS_PER_DAY, nowMs) : null;

    let updatedMs = randomDate(rng, createdMs, closedMs ?? nowMs);
    if (state === "opened" && rng.next() < 0.12) {
      updatedMs = Math.max(createdMs, nowMs - rng.int(35, 90) * MS_PER_DAY);
    }

    const labels = generateLabels(rng, options.injectErrors, state);
    const workItemType = WORK_ITEM_TYPES[rng.weightedIndex([0.72, 0.28])];

    let milestone: string | null = null;
    let milestoneId: number | null = null;
    let dueDate: string | null = null;
    let startDate: string | null = null;
    if (rng.next() < 0.6) {
      if (rng.next() < 0.25) {
        const index = rng.below(UNDATED_MILESTONES.length);
        milestone = UNDATED_MILESTONES[index] as string;
        milestoneId = 601 + index;
      } else {
        const version = rng.int(1, 5);
        milestone = `v1.${version}`;
        milestoneId = 500 + version;
        const startMs0 = MILESTONE_BASE_MS + (version - 1) * 30 * MS_PER_DAY;
        startDate = iso(startMs0);
        dueDate = iso(startMs0 + 28 * MS_PER_DAY);
      }
    }

    let title = generateTitle(rng, words, labels);
    let description = generateDescription(rng, words, labels);
    if (options.stress) {
      if (labels.length > 0) labels.push(...stressLabels(rng));
      description += `\n${stressDescription(rng, words)}`;
      if (rng.next() < 0.1) title = stressTitle(words, title);
    }

    issues.push({
      id: seededIssueId(projectId, iid),
      iid,
      project_id: projectId,
      title,
      description,
      state,
      created_at: iso(createdMs),
      updated_at: iso(updatedMs),
      closed_at: closedMs === null ? null : iso(closedMs),
      labels,
      work_item_type: workItemType ?? "ISSUE",
      parent_id: null,
      child_ids: [],
      web_url: buildLocalIssueUrl(projectId, iid, options.dashboardUrlBase),
      assignee: assignees[i] ?? null,
      milestone,
      milestone_id: milestoneId,
      milestone_due_date: dueDate,
      milestone_start_date: startDate,
    });
  }

  assignTaskHierarchy(rng, issues, options.injectErrors);
  assignClosedSpikeMilestone(issues);
  return issues;
}

export interface SeedResult {
  issues: number;
  /** Projects that received issues. */
  projectIds: number[];
}

/**
 * Generates issues and stores them, replacing whatever the target projects
 * held, and records a sync row per project (cursor and sync times set to the
 * seeding time) so the freshness UI has data. The schema is created if needed.
 * Seeded ids are project-specific and in a reserved range, so seeding never
 * overwrites issues of other projects.
 */
export async function seedDatabase(driver: SqlDriver, input: SeedInput = {}): Promise<SeedResult> {
  const options = resolveSeedOptions(input);
  await migrate(driver);
  const store = new InsightsStore(driver);

  const now = options.now ?? new Date();
  const issues = generateIssues({ ...options, now });

  await deleteProjectData(driver, options.projectIds);
  await store.upsertIssues(issues);

  const syncedAt = iso(Math.floor(now.getTime() / MS_PER_SECOND) * MS_PER_SECOND);
  const projectIds: number[] = [];
  for (const projectId of options.projectIds) {
    const own = issues.filter((issue) => issue.project_id === projectId);
    if (own.length === 0) continue;
    projectIds.push(projectId);
    await store.upsertProject(projectId, {
      path_with_namespace: localProjectPath(projectId),
      name: `Local project ${projectId}`,
      last_issue_updated_at: own.reduce((latest, i) => (i.updated_at > latest ? i.updated_at : latest), ""),
      last_sync_at: syncedAt,
      last_reconciled_at: syncedAt,
      last_delta_count: 0,
      last_error: null,
    });
  }
  return { issues: issues.length, projectIds };
}

const USAGE = `Usage: insights-seed [options]

  --count <n>               Number of issues to generate (default 1000)
  --projects <ids>          Comma-separated project IDs (default 101,102,103)
  --inject-errors           Inject quality errors
  --stress                  Heavy data for performance tests: ${STRESS_LABELS.length} extra labels, long descriptions and titles
  --output <dir>            Data directory holding ${DB_FILE_NAME} (default: DATA_DIR or data)
  --seed <n>                Random seed for reproducibility
  --assignment-rate <r>     Ratio of issues assigned to a team member, 0.0 to 1.0 (default ${DEFAULT_ASSIGNMENT_RATE})
  --max-team-members <n>    Maximum number of distinct assignees (default ${DEFAULT_MAX_TEAM_MEMBERS})
  --dashboard-url-base <u>  Base dashboard URL for synthetic issue links (default ${DEFAULT_DASHBOARD_URL_BASE})
  --force                   Replace projects that hold data synced from GitLab
  -h, --help                Show this help
`;

/** Seeding options of the shared command line flags (`seed.ts` and `data.ts`). */
export function seedInputFromFlags(flags: {
  count?: string;
  "inject-errors"?: boolean;
  stress?: boolean;
  seed?: string;
  "assignment-rate"?: string;
  "max-team-members"?: string;
  "dashboard-url-base"?: string;
}): SeedInput {
  const input: SeedInput = {
    count: parseInteger("--count", flags.count, 1000),
    injectErrors: flags["inject-errors"] ?? false,
    stress: flags.stress ?? false,
    assignmentRate: parseFloatValue("--assignment-rate", flags["assignment-rate"], DEFAULT_ASSIGNMENT_RATE),
    maxTeamMembers: parseInteger("--max-team-members", flags["max-team-members"], DEFAULT_MAX_TEAM_MEMBERS),
    dashboardUrlBase: flags["dashboard-url-base"] ?? DEFAULT_DASHBOARD_URL_BASE,
  };
  if (flags.seed !== undefined) input.seed = parseInteger("--seed", flags.seed, 0);
  return input;
}

export const SEED_FLAG_OPTIONS = {
  count: { type: "string" },
  "inject-errors": { type: "boolean" },
  stress: { type: "boolean" },
  seed: { type: "string" },
  "assignment-rate": { type: "string" },
  "max-team-members": { type: "string" },
  "dashboard-url-base": { type: "string" },
} as const;

export async function runCli(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...SEED_FLAG_OPTIONS,
      projects: { type: "string" },
      output: { type: "string" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const projectIds = parseProjectIds(values.projects ?? DEFAULT_PROJECT_IDS.join(","));
  const input = { ...seedInputFromFlags(values), projectIds };
  const outputDir = values.output ? resolve(values.output) : defaultDataDir();
  const dbPath = join(outputDir, DB_FILE_NAME);

  mkdirSync(outputDir, { recursive: true });
  const driver = new NodeSqliteDriver(dbPath);
  try {
    await migrate(driver);
    await assertNoSyncedProjects(driver, projectIds, values.force ?? false);
    const result = await seedDatabase(driver, input);
    const options = resolveSeedOptions(input);
    console.log(`\nGenerated ${result.issues} synthetic issues`);
    console.log(`   Projects: [${projectIds.join(", ")}]`);
    console.log(`   Errors injected: ${options.injectErrors}`);
    console.log(`   Stress data: ${options.stress}`);
    console.log(`   Assignment rate: ${options.assignmentRate}`);
    console.log(`   Max team members: ${options.maxTeamMembers}`);
    console.log(`   Dashboard URL base: ${options.dashboardUrlBase}`);
    console.log(`   Output: ${dbPath}`);
  } finally {
    driver.close();
  }
}

if (isMainModule(import.meta.url)) {
  runTool(runCli);
}
