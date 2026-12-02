import * as assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

import * as vscode from "vscode";

import { MockGitLab } from "../../../../packages/contract/src/mockGitLab";
import { TRACKED_PROJECTS, USER_TOKEN } from "../../../../packages/contract/src/dataset";
import { waitFor } from "./context";
import type { Context } from "./context";

const PROFILE_ID = "it-local";

export function registerLocalTests(ctx: Context): void {
  let expectedIssues = 0;

  const dashboard = () => {
    const session = ctx.api.sessions.current;
    if (session === null) throw new Error("no active session");
    return session.getDashboard();
  };

  before(async () => {
    const mock = await MockGitLab.start();
    ctx.mock = mock;
    expectedIssues = mock.dataset.projects
      .filter((project) => (TRACKED_PROJECTS as readonly number[]).includes(project.id))
      .reduce((total, project) => total + project.issues.length, 0);
    await ctx.api.host.saveProfile(
      {
        id: PROFILE_ID,
        name: "Integration Local",
        kind: "local",
        gitlabUrl: mock.url,
        projectIds: [...TRACKED_PROJECTS],
        syncIntervalMinutes: 0,
      },
      USER_TOKEN,
    );
    await ctx.api.host.switchProfile(PROFILE_ID);
  });

  it("opens a Local session on node:sqlite", () => {
    assert.equal(ctx.api.sessions.current?.kind, "local");
    assert.equal(ctx.api.store.activeId(), PROFILE_ID);
  });

  it("syncs from the mock GitLab when the profile opens", async () => {
    await waitFor("the first sync", async () => (await dashboard()).issues.length >= expectedIssues, 60_000);
    await waitFor("the sync to finish", () => !ctx.api.statusText().includes("Syncing"));
    assert.equal((await dashboard()).issues.length, expectedIssues);
  });

  it("stores the profile's database under the isolated global storage", () => {
    const { db } = ctx.api.store.paths(PROFILE_ID);
    assert.ok(existsSync(db), `${db} does not exist`);
    assert.ok(db.startsWith(ctx.userDataDir), `${db} is outside ${ctx.userDataDir}`);
    assert.ok(db.endsWith(join("profiles", PROFILE_ID, "insights.db")));
  });

  it("keeps the token in SecretStorage, not in the profile", async () => {
    assert.equal(await ctx.api.store.token(PROFILE_ID), USER_TOKEN);
    assert.deepEqual(Object.keys(ctx.api.store.get(PROFILE_ID) ?? {}).sort(), [
      "gitlabUrl",
      "id",
      "kind",
      "name",
      "projectIds",
      "syncIntervalMinutes",
    ]);
  });

  it("runs Insights for GitLab: Sync Now and picks up a GitLab change", async () => {
    const mock = ctx.mock as MockGitLab;
    mock.updateIssue(99, 3, { title: "Dark mode, renamed in GitLab" });
    mock.clearRequests();
    await vscode.commands.executeCommand("insightsForGitLab.syncNow");
    const issue = (await dashboard()).issues.find((item) => item.project_id === 99 && item.iid === 3);
    assert.equal(issue?.title, "Dark mode, renamed in GitLab");
    assert.ok(mock.requestsTo(/\/api\/v4\/projects\/99\/issues$/).length > 0, "Sync Now did not ask GitLab");
  });

  it("shows the sync age in the status bar", async () => {
    await waitFor("the idle status", () => /Insights · (just now|\d+[smh] ago)/.test(ctx.api.statusText()));
  });

  it("fills the Activity Bar tree with the three groups", async () => {
    const mock = ctx.mock as MockGitLab;
    const roots = ctx.api.tree.getChildren();
    const labels = roots.map((node) => String(ctx.api.tree.getTreeItem(node).label));
    assert.deepEqual(
      labels.map((label) => label.replace(/ \(\d+\)$/, "")),
      ["Assigned to Me", "Priority 1 / Urgent", "Stale Issues"],
    );
    const alice = mock.dataset.projects
      .filter((project) => (TRACKED_PROJECTS as readonly number[]).includes(project.id))
      .flatMap((project) => project.issues)
      .filter((issue) => issue.state === "opened" && issue.assigneeUsername === "alice");
    assert.ok(alice.length > 0, "the fixture has no open issue assigned to alice");
    const assigned = roots[0];
    assert.ok(assigned);
    assert.equal(labels[0], `Assigned to Me (${alice.length})`);
    const children = ctx.api.tree.getChildren(assigned).map((node) => ctx.api.tree.getTreeItem(node));
    assert.equal(children.length, alice.length);
    assert.ok(children.some((item) => item.label === "#3 Dark mode, renamed in GitLab"));
    assert.equal(children[0]?.command?.command, "insightsForGitLab.openIssue");
  });
}
