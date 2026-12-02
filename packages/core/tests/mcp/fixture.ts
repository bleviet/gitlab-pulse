import type { RuleFileStore } from "../../src/adapters.js";
import { migrate } from "../../src/db/schema.js";
import { InsightsStore } from "../../src/db/store.js";
import { NodeSqliteDriver } from "../../src/drivers/nodeSqlite.js";
import { InsightsEngine } from "../../src/engine.js";
import type { RawIssue } from "../../src/types.js";

export const NOW = new Date("2025-03-01T12:00:00.000Z");

const RULES = `
project_ids: []
team: "core"
classification:
  priority:
    P1:
      labels: ["priority::1"]
    P2:
      labels: ["priority::2"]
contexts:
  rules:
    - name: "ProjectA"
      labels: ["contains:project::A"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"
      description: "Peer review"
validation:
  stale_threshold_days: 30
`;

function memoryRules(): RuleFileStore {
  return {
    read: async (name) => (name === "default.yaml" ? RULES : null),
    write: async () => undefined,
    list: async () => ["default.yaml"],
    delete: async () => undefined,
    history: async () => [],
  };
}

export function makeIssue(id: number, overrides: Partial<RawIssue>): RawIssue {
  return {
    id,
    iid: id,
    project_id: 1,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-02-28T00:00:00Z",
    closed_at: null,
    labels: [],
    description: null,
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: `https://gitlab.example.com/g/p/-/issues/${id}`,
    assignee: "alice",
    milestone: "M1",
    milestone_id: 1,
    milestone_due_date: "2025-02-01",
    milestone_start_date: null,
    ...overrides,
  };
}

export const ISSUES: RawIssue[] = [
  makeIssue(1, {
    title: "Gateway upload fails",
    labels: ["priority::1", "bug", "workflow::review", "project::A"],
    description: "The gateway returns a timeout when uploads exceed 10 MB.",
  }),
  makeIssue(2, {
    title: "Add dark mode",
    labels: ["priority::2", "feature"],
    updated_at: "2024-12-01T00:00:00Z",
    assignee: null,
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    description: "Users ask for a dark theme.",
  }),
  makeIssue(3, {
    title: "Fix login",
    state: "closed",
    closed_at: "2025-02-20T00:00:00Z",
    labels: ["bug"],
    assignee: "bob",
    parent_id: 1,
  }),
  makeIssue(4, {
    iid: 1,
    project_id: 2,
    title: "Other project thing",
    labels: ["feature"],
    milestone: "M2",
    milestone_id: 2,
    milestone_due_date: "2099-01-01",
    description: "Mentions a Timeout too.",
  }),
];

export async function makeEngine(extra: RawIssue[] = []): Promise<InsightsEngine> {
  const driver = new NodeSqliteDriver(":memory:");
  await migrate(driver);
  const store = new InsightsStore(driver);
  await store.upsertProject(1, { path_with_namespace: "g/p", name: "p", last_sync_at: "2025-03-01T11:00:00Z" });
  await store.upsertProject(2, { path_with_namespace: "g/q", name: "q", last_sync_at: "2025-03-01T11:00:00Z" });
  await store.upsertIssues([...ISSUES, ...extra]);
  const engine = new InsightsEngine({
    driver,
    ruleFiles: memoryRules(),
    fetch: async () => {
      throw new Error("The MCP server must not call GitLab.");
    },
    gitlab: { baseUrl: "https://gitlab.example.com", token: null },
    projectIds: [],
    version: "test",
    now: () => NOW,
  });
  await engine.init();
  return engine;
}
