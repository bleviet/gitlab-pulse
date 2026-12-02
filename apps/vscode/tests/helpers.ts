import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InsightsEngine } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { BASE_URL, MockGitLab, restIssue } from "../../../packages/core/tests/gitlab/mockGitLab";

export { BASE_URL, MockGitLab, restIssue };

export const TEMPLATE_RULE = `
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

export function tempDir(prefix: string): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), prefix));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export interface EngineFixture {
  engine: InsightsEngine;
  gitlab: MockGitLab;
  rulesDir: string;
}

/** A real engine over an in-memory database, a temp rules directory, and the mock GitLab. */
export async function createEngine(
  dir: string,
  options: { token?: string | null; projectIds?: number[] } = {},
): Promise<EngineFixture> {
  const gitlab = new MockGitLab();
  const templateDir = join(dir, "template");
  mkdirSync(templateDir, { recursive: true });
  const template = new NodeRuleFileStore(templateDir);
  await template.write("default.yaml", TEMPLATE_RULE);
  const rulesDir = join(dir, "rules");
  const engine = new InsightsEngine({
    driver: new NodeSqliteDriver(":memory:"),
    ruleFiles: new NodeRuleFileStore(rulesDir),
    templateRules: template,
    fetch: gitlab.fetch,
    gitlab: { baseUrl: BASE_URL, token: options.token === undefined ? "profile-pat" : options.token },
    projectIds: options.projectIds ?? [1],
    version: "9.9.9",
  });
  await engine.init();
  return { engine, gitlab, rulesDir };
}
