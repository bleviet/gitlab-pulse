import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteDriver } from "../../src/drivers/nodeSqlite.js";
import { InsightsEngine } from "../../src/engine.js";
import { NodeRuleFileStore } from "../../src/fs/nodeRuleFileStore.js";
import { createLocalHandlers } from "../../src/host/local.js";
import type { RuleSetBody } from "../../src/host/ruleBody.js";
import { TRANSPORT_METHOD_NAMES } from "../../src/host/types.js";
import type { TransportHandlers } from "../../src/host/types.js";
import { BASE_URL, MockGitLab, restIssue } from "../gitlab/mockGitLab.js";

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

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SECRET = "0123456789abcdef0123456789abcdef";

let tmp: string;
let gitlab: MockGitLab;
let engine: InsightsEngine;
let handlers: TransportHandlers;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function createEngine(token: string | null): Promise<InsightsEngine> {
  const templateDir = join(tmp, "template");
  mkdirSync(templateDir, { recursive: true });
  const template = new NodeRuleFileStore(templateDir);
  await template.write("default.yaml", TEMPLATE_RULE);
  const created = new InsightsEngine({
    driver: new NodeSqliteDriver(":memory:"),
    ruleFiles: new NodeRuleFileStore(join(tmp, "rules")),
    templateRules: template,
    fetch: gitlab.fetch,
    gitlab: { baseUrl: BASE_URL, token },
    projectIds: [1],
    version: "9.9.9",
  });
  await created.init();
  return created;
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tmp = mkdtempSync(join(tmpdir(), "insights-host-local-"));
  gitlab = new MockGitLab();
  gitlab.addProject(
    1,
    [1, 2, 3].map((iid) =>
      restIssue(1, iid, `2025-01-01T10:0${iid}:00.000Z`, { labels: ["priority::1"] }),
    ),
  );
  engine = await createEngine("profile-pat");
  handlers = createLocalHandlers(engine, { token: "profile-pat", writeToken: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

async function defaultRule(): Promise<{ revision: string; rule: RuleSetBody }> {
  const first = (await handlers.fetchRules()).rule_sets[0];
  if (!first) throw new Error("template rules missing");
  return { revision: first.revision, rule: first.rule };
}

describe("local handlers: coverage", () => {
  it("answers every transport method", () => {
    expect(Object.keys(handlers).sort()).toEqual([...TRANSPORT_METHOD_NAMES].sort());
  });
});

describe("local handlers: dashboard and admin", () => {
  it("maps run/collector to a sync and fetchDashboard to the engine payload", async () => {
    const job = await handlers.runCollector();
    expect(job).toMatchObject({ step: "Collector (L1)", returncode: 0, success: true });
    expect(job.stdout).toContain("Project 1: synced");

    const payload = await handlers.fetchDashboard();
    expect(payload.issues).toHaveLength(3);
    expect(payload.version).toBe("9.9.9");
  });

  it("reports a failed sync as a failed job, not an exception", async () => {
    const tokenless = createLocalHandlers(await createEngine(null), { token: null, writeToken: null });
    const job = await tokenless.runCollector();
    expect(job).toMatchObject({ returncode: 1, success: false });
    expect(job.stderr).toContain("No GitLab token");
  });

  it("maps run/processor and clear-cache to cache invalidation", async () => {
    await handlers.runCollector();
    const first = await handlers.fetchDashboard();
    expect(await handlers.fetchDashboard()).toBe(first);

    expect(await handlers.runProcessor()).toMatchObject({ step: "Processor (L2)", success: true });
    const rebuilt = await handlers.fetchDashboard();
    expect(rebuilt).not.toBe(first);

    expect(await handlers.clearDashboardCache()).toEqual({ ok: true });
    expect(await handlers.fetchDashboard()).not.toBe(rebuilt);
  });

  it("treats the single-user profile as always authenticated", async () => {
    expect(await handlers.fetchAdminStatus()).toEqual({ authenticated: true });
    expect(await handlers.adminLogin("anything")).toEqual({ authenticated: true });
    expect(await handlers.adminLogout()).toEqual({ authenticated: true });
  });

  it("searches issue descriptions in the local database and checks the text", async () => {
    expect(await handlers.searchIssueText("gateway")).toEqual({ hits: [] });
    gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-01T10:01:00.000Z", { description: "The Gateway times out" }),
      restIssue(1, 2, "2025-01-01T10:02:00.000Z", { description: "unrelated" }),
    ]);
    await handlers.runCollector();
    const { hits } = await handlers.searchIssueText("gateway");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain("\u0002Gateway\u0003");
    await expect(handlers.searchIssueText(" ")).rejects.toMatchObject({ status: 422 });
    await expect(handlers.searchIssueText("x".repeat(501))).rejects.toMatchObject({ status: 422 });
  });

  it("lists the ranked description hits without snippets and checks the text", async () => {
    expect(await handlers.searchIssueTextIds("gateway")).toEqual({ hits: [] });
    gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-01T10:01:00.000Z", { description: "The Gateway times out" }),
      restIssue(1, 2, "2025-01-01T10:02:00.000Z", { description: "unrelated" }),
    ]);
    await handlers.runCollector();
    const full = await handlers.searchIssueText("gateway");
    const { hits } = await handlers.searchIssueTextIds("gateway");
    expect(hits).toEqual(full.hits.map((hit) => ({ id: hit.id })));
    expect(hits).toHaveLength(1);
    await expect(handlers.searchIssueTextIds(" ")).rejects.toMatchObject({ status: 422 });
    await expect(handlers.searchIssueTextIds("x".repeat(501))).rejects.toMatchObject({ status: 422 });
  });

  it("returns the snippets of the requested ids in request order, skipping ids without one", async () => {
    gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-01T10:01:00.000Z", { description: "The Gateway times out" }),
      restIssue(1, 2, "2025-01-01T10:02:00.000Z", { description: "unrelated" }),
      restIssue(1, 3, "2025-01-01T10:03:00.000Z", { description: "gateway again" }),
    ]);
    await handlers.runCollector();
    const { hits } = await handlers.searchIssueTextIds("gateway");
    const [a, b] = hits.map((hit) => hit.id);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    const unrelated = 999_999;

    const { snippets } = await handlers.fetchIssueTextSnippets("gateway", [b ?? 0, unrelated, a ?? 0, b ?? 0]);
    expect(snippets.map((item) => item.id)).toEqual([b, a]);
    expect(snippets[0]?.snippet).toContain("\u0002");
    expect((await handlers.fetchIssueTextSnippets("gateway", [unrelated])).snippets).toEqual([]);
  });

  it("rejects a bad snippet request", async () => {
    await expect(handlers.fetchIssueTextSnippets(" ", [1])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueTextSnippets("gateway", [])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueTextSnippets("gateway", [1, 0])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueTextSnippets("gateway", ["1"] as never)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueTextSnippets("gateway", "1" as never)).rejects.toMatchObject({ status: 422 });
    const many = Array.from({ length: 201 }, (_, i) => i + 1);
    await expect(handlers.fetchIssueTextSnippets("gateway", many)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueTextSnippets("gateway", many.slice(0, 200))).resolves.toEqual({ snippets: [] });
  });

  it("reports the scheduler as off while this host does not run it", async () => {
    expect(await handlers.fetchSyncSchedulerStatus()).toMatchObject({ enabled: false, running: false });
  });
});

describe("local handlers: rules", () => {
  it("lists the template rules, then saves a revision into the user rules", async () => {
    const listing = await handlers.fetchRules();
    expect(listing.source).toBe("template");
    expect(listing.default_name).toBe("default");

    const { revision, rule } = await defaultRule();
    const saved = await handlers.saveRuleSet("default", revision, { ...rule, team: "renamed" });
    expect(saved.rule_set.rule.team).toBe("renamed");
    expect(saved.job).toMatchObject({ step: "Processor (L2)", success: true });
    expect((await handlers.fetchRules()).source).toBe("user");

    const versions = await handlers.fetchRuleVersions("default");
    expect(versions.versions.length).toBeGreaterThan(0);
    const id = versions.versions[0]?.id ?? "";
    expect((await handlers.fetchRuleVersion("default", id)).rule.team).toBe("default");
  });

  it("maps a stale revision to 409", async () => {
    const { revision, rule } = await defaultRule();
    await handlers.saveRuleSet("default", revision, rule);
    await expect(handlers.saveRuleSet("default", revision, rule)).rejects.toMatchObject({
      status: 409,
      message: "These rules were changed by someone else. Reload to see the latest version.",
    });
  });

  it("maps unknown and invalid names to 404 and 422", async () => {
    await expect(handlers.fetchRuleText("missing")).rejects.toMatchObject({ status: 404 });
    await expect(handlers.fetchRuleText("../escape")).rejects.toMatchObject({ status: 422 });
  });

  it("maps validation problems to 422 with the problem list", async () => {
    const { revision, rule } = await defaultRule();
    const [category] = rule.classification;
    if (!category) throw new Error("template has no classification");
    const duplicated: RuleSetBody = { ...rule, classification: [category, category] };

    const error = await handlers.saveRuleSet("default", revision, duplicated).catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 422,
      message: "1 problem needs fixing before these rules can be saved.",
    });
    expect((error as { problems: { path: string }[] }).problems[0]?.path).toContain("classification.");

    const preview = await handlers.previewRuleSet("default", duplicated);
    expect(preview.impact).toBeNull();
    expect(preview.problems).toHaveLength(1);
  });

  it("rejects a malformed rule body with 422", async () => {
    await expect(handlers.previewRuleSet("default", { team: 5 } as never)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.createRuleSet(null as never)).rejects.toMatchObject({ status: 422 });
  });

  it("previews an unsaved edit over the stored issues", async () => {
    await handlers.runCollector();
    const { rule } = await defaultRule();
    const preview = await handlers.previewRuleSet("default", rule);
    expect(preview.problems).toEqual([]);
    expect(preview.impact?.total_issues).toBe(3);
  });

  it("creates a rule set named after its team and protects the default one from deletion", async () => {
    const { rule } = await defaultRule();
    const created = await handlers.createRuleSet({ ...rule, team: "Platform", project_ids: [7] });
    expect(created.rule_set.name).toBe("platform");

    const listing = await handlers.fetchRules();
    expect(listing.rule_sets.map((s) => s.name).sort()).toEqual(["default", "platform"]);
    const standard = listing.rule_sets.find((s) => s.name === "default");
    await expect(handlers.deleteRuleSet("default", standard?.revision ?? "")).rejects.toMatchObject({
      status: 422,
      message: "The rule set that applies to all other projects cannot be deleted.",
    });

    expect((await handlers.deleteRuleSet("platform", created.rule_set.revision)).job.success).toBe(true);
    expect((await handlers.fetchRules()).rule_sets.map((s) => s.name)).toEqual(["default"]);
  });

  it("reads and saves rule text through the YAML parser", async () => {
    const { revision } = await defaultRule();
    const { text } = await handlers.fetchRuleText("default");
    expect(text).toContain("priority");

    await expect(handlers.saveRuleText("default", revision, "team: [unclosed")).rejects.toMatchObject({
      status: 422,
    });
    const saved = await handlers.saveRuleText("default", revision, text.replace('"default"', '"edited"'));
    expect(saved.rule_set.rule.team).toBe("edited");
  });

  it("previews and imports a rule file as a copy", async () => {
    const yaml =
      'project_ids: [9]\nteam: "Imported"\nclassification:\n  priority:\n    P1:\n      labels: ["p1"]\n';

    await expect(handlers.previewRuleImport("imported", "team: [unclosed")).rejects.toMatchObject({
      status: 422,
    });
    const preview = await handlers.previewRuleImport("imported", yaml);
    expect(preview.problems).toEqual([]);
    expect(preview.impact).not.toBeNull();

    const imported = await handlers.importRuleText("imported", yaml);
    expect(imported.rule_set.name).toBe("imported");
    expect((await handlers.fetchRules()).rule_sets.map((s) => s.name)).toContain("imported");

    await expect(handlers.importRuleText("../bad", yaml)).rejects.toMatchObject({ status: 422 });
  });
});

describe("local handlers: live GitLab", () => {
  const authorization = (index: number): string | undefined =>
    gitlab.requestsTo(/\/api\/v4\/user$/)[index]?.headers.Authorization;

  it("uses the webview's token first, then the profile token, and maps GitLab statuses", async () => {
    gitlab.override = (request) =>
      request.path === "/api/v4/user"
        ? json({ name: "Ada", username: "ada", avatar_url: null, web_url: null })
        : undefined;
    expect(await handlers.fetchGitLabUser(null)).toMatchObject({ username: "ada" });
    await handlers.fetchGitLabUser("webview-pat");
    await handlers.fetchGitLabUser("   ");
    expect([0, 1, 2].map(authorization)).toEqual([
      "Bearer profile-pat",
      "Bearer webview-pat",
      "Bearer profile-pat",
    ]);

    for (const [status, message] of [
      [401, "GitLab rejected the access token."],
      [403, "GitLab denied this action for your account."],
      [404, "Not found in GitLab."],
      [500, "GitLab request failed."],
    ] as const) {
      gitlab.override = () => json({ message: "x" }, status);
      await expect(handlers.fetchGitLabUser(null)).rejects.toMatchObject({
        status: status === 500 ? 502 : status,
        message,
      });
    }
  });

  it("adds the scopes of the validated token to the account", async () => {
    gitlab.override = (request) => {
      if (request.path === "/api/v4/user") return json({ name: "Ada", username: "ada" });
      if (request.path === "/api/v4/personal_access_tokens/self") return json({ scopes: ["read_api"] });
      return undefined;
    };
    expect(await handlers.fetchGitLabUser("webview-pat")).toEqual({
      name: "Ada",
      username: "ada",
      avatar_url: null,
      web_url: null,
      scopes: ["read_api"],
    });
    gitlab.override = (request) =>
      request.path === "/api/v4/user" ? json({ name: "Ada", username: "ada" }) : json({ message: "x" }, 404);
    expect(await handlers.fetchGitLabUser("webview-pat")).toMatchObject({ scopes: null });
  });

  it("passes the webview's token to every GitLab call", async () => {
    await handlers.runCollector();
    gitlab.override = (request) => {
      if (request.path.includes("/uploads/")) return new Response(PNG);
      if (request.path.endsWith("/labels")) return json([]);
      if (request.path === "/api/v4/projects/1") return json({ id: 1 });
      return undefined;
    };
    gitlab.requests.length = 0;

    await handlers.fetchProjectLabels(1, "webview-pat");
    await handlers.fetchIssueUpload(1, SECRET, "a.png", "webview-pat");
    await handlers.syncProject(1, "webview-pat");

    const live = gitlab.requests.filter((r) => /\/(labels|uploads\/.*|projects\/1)$/.test(r.path));
    expect(live.length).toBeGreaterThanOrEqual(3);
    expect(new Set(live.map((r) => r.headers.Authorization))).toEqual(new Set(["Bearer webview-pat"]));
  });

  it("requires a token for live calls", async () => {
    const tokenless = createLocalHandlers(engine, { token: null, writeToken: null });
    await expect(tokenless.fetchGitLabUser(null)).rejects.toMatchObject({
      status: 401,
      message: "A personal GitLab access token is required for this action.",
    });
    await expect(tokenless.postIssueNote(1, 1, "hi")).rejects.toMatchObject({ status: 401 });
    gitlab.override = () => json({ name: "Ada", username: "ada" });
    await expect(tokenless.fetchGitLabUser("webview-pat")).resolves.toMatchObject({ username: "ada" });
  });

  it("validates note and label bodies", async () => {
    await expect(handlers.postIssueNote(1, 1, "  ")).rejects.toMatchObject({ status: 422 });
    await expect(handlers.updateIssueLabels(1, 1, [], [])).rejects.toMatchObject({ status: 422 });
  });

  it("returns uploads as base64 with the sniffed image type", async () => {
    gitlab.override = (request) =>
      request.path.includes("/uploads/")
        ? new Response(PNG, { status: 200, headers: { "Content-Type": "application/octet-stream" } })
        : undefined;
    const upload = await handlers.fetchIssueUpload(1, SECRET, "shot.png");
    expect(upload.contentType).toBe("image/png");
    expect(Buffer.from(upload.base64, "base64")).toEqual(Buffer.from(PNG));
  });

  it("rejects non-image uploads, bad secrets, and traversal names", async () => {
    gitlab.override = (request) =>
      request.path.includes("/uploads/")
        ? new Response("plain text", { status: 200, headers: { "Content-Type": "text/plain" } })
        : undefined;
    await expect(handlers.fetchIssueUpload(1, SECRET, "notes.txt")).rejects.toMatchObject({ status: 415 });
    await expect(handlers.fetchIssueUpload(1, "short", "a.png")).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueUpload(1, SECRET, "..")).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueUpload(1, SECRET, "a/b.png")).rejects.toMatchObject({ status: 422 });
  });

  it("never lets a bad id reach GitLab", async () => {
    gitlab.requests.length = 0;
    for (const bad of ["../../admin", "1/../2", 0, -3, 1.5, NaN, 2 ** 60, null, undefined]) {
      await expect(handlers.fetchIssueDetail(bad as never, 1), String(bad)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.fetchProjectLabels(bad as never), String(bad)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.fetchIssueUpload(bad as never, SECRET, "a.png"), String(bad)).rejects.toMatchObject({
        status: 422,
      });
      await expect(handlers.postIssueNote(1, bad as never, "x"), String(bad)).rejects.toMatchObject({ status: 422 });
      await expect(handlers.syncProject(bad as never), String(bad)).rejects.toMatchObject({ status: 422 });
    }
    await expect(handlers.updateIssueLabels(1, 2, "a" as never, [])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.updateIssueLabels(1, 2, [5 as never], [])).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchIssueDetail(1, 2, 5 as never)).rejects.toMatchObject({ status: 422 });
    await expect(handlers.fetchRuleText({} as never)).rejects.toMatchObject({ status: 422 });
    expect(gitlab.requests).toEqual([]);
  });

  it("syncs only the written project and refuses an untracked one", async () => {
    await handlers.runCollector();
    const sync = vi.spyOn(engine, "sync");
    gitlab.override = (request) => (request.path === "/api/v4/projects/1" ? json({ id: 1 }) : undefined);
    expect(await handlers.syncProject(1)).toEqual({ success: true });
    expect(sync).toHaveBeenCalledWith({ projectIds: [1] });
    await expect(handlers.syncProject(99)).rejects.toMatchObject({
      status: 404,
      message: "Project is not tracked by Insights for GitLab.",
    });
  });
});

describe("local handlers: issue editing", () => {
  const EDITED = {
    ...restIssue(1, 2, "2025-03-04T10:20:30.123Z", { description: "Raw *text*", labels: ["type::feature"] }),
    assignees: [{ id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: null }],
    milestone: { id: 31, title: "v1", due_date: null, start_date: null },
  };
  const DETAIL = {
    data: {
      projects: {
        nodes: [
          {
            issue: {
              iid: "2",
              title: "T",
              state: "opened",
              webUrl: "https://x/2",
              confidential: false,
              descriptionHtml: "<p>hi</p>",
              createdAt: "2025-01-01T00:00:00Z",
              updatedAt: "2025-03-04T10:20:30Z",
              closedAt: null,
              author: null,
              assignees: { nodes: [] },
              labels: { nodes: [] },
              milestone: null,
              notes: { pageInfo: { hasPreviousPage: false }, nodes: [] },
            },
          },
        ],
      },
    },
  };

  beforeEach(() => {
    gitlab.override = (request) => {
      if (request.path === "/api/graphql") return json(DETAIL);
      if (request.path === "/api/v4/projects/1/issues/2/links") return json([]);
      if (request.path === "/api/v4/projects/1/issues/2") return json(EDITED);
      if (request.path === "/api/v4/projects/1") return json({ path_with_namespace: "g/p1", name: "P" });
      if (request.path === "/api/v4/markdown") return json({ html: "<p>x</p>" }, 201);
      if (request.path.endsWith("/members/all")) {
        return json([{ id: 5, name: "Ada", username: "ada", state: "active", avatar_url: null, web_url: null }]);
      }
      if (request.path.endsWith("/milestones")) return json([]);
      return undefined;
    };
    gitlab.requests.length = 0;
  });

  const writes = () => gitlab.requests.filter((r) => r.method === "PUT");

  it("reads the edit state, members, milestones and a Markdown preview with the token precedence", async () => {
    expect(await handlers.fetchIssueEditState(1, 2)).toMatchObject({
      description: "Raw *text*",
      milestone_id: 31,
      assignees: [{ id: 5, username: "ada" }],
    });
    expect((await handlers.fetchProjectMembers(1, "ad", "webview-pat")).map((m) => m.id)).toEqual([5]);
    expect(await handlers.fetchProjectMilestones(1)).toEqual([]);
    expect(await handlers.previewIssueMarkdown(1, "# x")).toEqual({ html: "<p>x</p>" });

    const members = gitlab.requests.find((r) => r.path.endsWith("/members/all"));
    expect(members?.params.get("query")).toBe("ad");
    expect(members?.headers.Authorization).toBe("Bearer webview-pat");
    expect(gitlab.requests.find((r) => r.path === "/api/v4/markdown")?.headers.Authorization).toBe("Bearer profile-pat");
  });

  it("writes assignees, milestone and description and returns the refreshed detail with the write flag", async () => {
    const assignees = await handlers.updateIssueAssignees(1, 2, [5, 6]);
    await handlers.updateIssueAssignees(1, 2, []);
    const milestone = await handlers.updateIssueMilestone(1, 2, null);
    await handlers.updateIssueMilestone(1, 2, 31);
    const description = await handlers.updateIssueDescription(1, 2, "New", "2025-03-04T10:20:30.123Z");

    expect(writes().map((r) => r.body)).toEqual([
      { assignee_ids: [5, 6] },
      { assignee_ids: [] },
      { milestone_id: 0 },
      { milestone_id: 31 },
      { description: "New" },
    ]);
    for (const detail of [assignees, milestone, description]) {
      expect(detail).toMatchObject({ iid: 2, server_write_enabled: true });
    }
  });

  it("writes the state, due date, weight and title and returns the refreshed detail", async () => {
    const closed = await handlers.updateIssueState(1, 2, "close");
    await handlers.updateIssueState(1, 2, "reopen");
    const due = await handlers.updateIssueDueDate(1, 2, "2025-03-04");
    await handlers.updateIssueDueDate(1, 2, null);
    const weight = await handlers.updateIssueWeight(1, 2, 0);
    await handlers.updateIssueWeight(1, 2, null);
    const title = await handlers.updateIssueTitle(1, 2, "  New title ");

    expect(writes().map((r) => r.body)).toEqual([
      { state_event: "close" },
      { state_event: "reopen" },
      { due_date: "2025-03-04" },
      { due_date: null },
      { weight: 0 },
      { weight: null },
      { title: "New title" },
    ]);
    for (const detail of [closed, due, weight, title]) {
      expect(detail).toMatchObject({ iid: 2, server_write_enabled: true });
    }
  });

  describe("replies, note edits and older notes", () => {
    const THREAD = "d".repeat(40);

    it("replies, edits and deletes with the REST note paths and returns the refreshed detail", async () => {
      const before = gitlab.override;
      gitlab.override = (request) => (request.path.includes("/notes") ? json({}) : before?.(request));
      const reply = await handlers.replyToIssueNote(1, 2, THREAD, "re");
      await handlers.updateIssueNote(1, 2, 42, "edited");
      const deleted = await handlers.deleteIssueNote(1, 2, 42);

      expect(
        gitlab.requests
          .filter((r) => r.path.includes("/notes"))
          .map((r) => [r.method, r.path, r.body]),
      ).toEqual([
        ["POST", `/api/v4/projects/1/issues/2/discussions/${THREAD}/notes`, { body: "re" }],
        ["PUT", "/api/v4/projects/1/issues/2/notes/42", { body: "edited" }],
        ["DELETE", "/api/v4/projects/1/issues/2/notes/42", null],
      ]);
      for (const detail of [reply, deleted]) expect(detail).toMatchObject({ iid: 2, server_write_enabled: true });
    });

    it("reads the page before a cursor with internal notes included", async () => {
      const before = gitlab.override;
      gitlab.override = (request) =>
        request.path === "/api/graphql" && String((request.body as { query?: unknown }).query).includes("$before")
          ? json({
              data: {
                projects: { nodes: [{ issue: { confidential: true, notes: { pageInfo: { hasPreviousPage: false }, nodes: [] } } }] },
              },
            })
          : before?.(request);

      expect(await handlers.fetchIssueNotesBefore(1, 2, "abc==")).toEqual({
        notes: [],
        notes_truncated: false,
        notes_cursor: null,
      });
      const sent = gitlab.requests.find((r) => String((r.body as { query?: unknown } | null)?.query).includes("$before"));
      expect((sent?.body as { variables?: unknown }).variables).toMatchObject({ before: "abc==" });
    });

    it("requires a token, a valid discussion id, note id, cursor and text before any request", async () => {
      gitlab.requests.length = 0;
      const tokenless = createLocalHandlers(engine, { token: null, writeToken: null });
      await expect(tokenless.deleteIssueNote(1, 2, 3)).rejects.toMatchObject({ status: 401 });
      const checks: Promise<unknown>[] = [
        handlers.replyToIssueNote(1, 2, "short", "x"),
        handlers.replyToIssueNote(1, 2, "D".repeat(40), "x"),
        handlers.replyToIssueNote(1, 2, `../${"d".repeat(37)}`, "x"),
        handlers.replyToIssueNote(1, 2, THREAD, "  "),
        handlers.replyToIssueNote(1, 2, THREAD, 5 as never),
        handlers.updateIssueNote(1, 2, 0, "x"),
        handlers.updateIssueNote(1, 2, "3" as never, "x"),
        handlers.updateIssueNote(1, 2, 3, ""),
        handlers.deleteIssueNote(1, 2, -1),
        handlers.deleteIssueNote(1, 2, 1.5),
        handlers.fetchIssueNotesBefore(1, 2, ""),
        handlers.fetchIssueNotesBefore(1, 2, "a b"),
        handlers.fetchIssueNotesBefore(1, 2, "a/../b?x"),
        handlers.fetchIssueNotesBefore(1, 2, 5 as never),
      ];
      for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
      expect(gitlab.requests).toEqual([]);
    });

    it("passes GitLab's refusal to edit another user's note on as 403", async () => {
      const before = gitlab.override;
      gitlab.override = (request) =>
        request.method === "PUT" && request.path.endsWith("/notes/7") ? json({ message: "403 Forbidden" }, 403) : before?.(request);
      await expect(handlers.updateIssueNote(1, 2, 7, "x")).rejects.toMatchObject({
        status: 403,
        message: "GitLab denied this action for your account.",
      });
    });
  });

  describe("links and child items", () => {
    const gql = (variables: unknown) => (variables as { input?: unknown } | undefined)?.input;
    const base = () => gitlab.override;

    beforeEach(() => {
      const before = base();
      gitlab.override = (request) => {
        if (request.method === "POST" && request.path === "/api/v4/projects/1/issues/2/links") return json({}, 201);
        if (request.method === "DELETE") return json({});
        if (request.path === "/api/v4/projects/1/issues/3") return json({ id: 1003, iid: 3 });
        if (request.path === "/api/graphql") {
          const query = String((request.body as { query?: unknown }).query);
          if (query.includes("workItemTypes")) {
            return json({ data: { namespace: { workItemTypes: { nodes: [{ id: "gid://gitlab/WorkItems::Type/5" }] } } } });
          }
          if (query.includes("workItemUpdate") || query.includes("workItemCreate")) {
            return json({ data: { workItemUpdate: { errors: [] }, workItemCreate: { errors: [] } } });
          }
        }
        return before?.(request);
      };
    });

    const sent = (method: string) => gitlab.requests.filter((r) => r.method === method);
    const mutations = () =>
      gitlab.requests
        .filter((r) => r.path === "/api/graphql" && String((r.body as { query?: unknown }).query).includes("mutation"))
        .map((r) => gql((r.body as { variables?: unknown }).variables));

    it("adds and removes links and returns the refreshed detail", async () => {
      const added = await handlers.addIssueLink(1, 2, 8, 4, "is_blocked_by");
      const removed = await handlers.removeIssueLink(1, 2, 55);

      expect(sent("POST").filter((r) => r.path.endsWith("/links")).map((r) => [r.path, r.body])).toEqual([
        ["/api/v4/projects/1/issues/2/links", { target_project_id: 8, target_issue_iid: 4, link_type: "is_blocked_by" }],
      ]);
      expect(sent("DELETE").map((r) => r.path)).toEqual(["/api/v4/projects/1/issues/2/links/55"]);
      for (const detail of [added, removed]) expect(detail).toMatchObject({ iid: 2, server_write_enabled: true });
    });

    it("adds, creates and removes child items with the work item gids and a trimmed title", async () => {
      await handlers.addChildItem(1, 2, 3);
      await handlers.createChildTask(1, 2, "  New task  ");
      const removed = await handlers.removeChildItem(1, 2, 3);

      expect(mutations()).toEqual([
        { id: "gid://gitlab/WorkItem/1002", hierarchyWidget: { childrenIds: ["gid://gitlab/WorkItem/1003"] } },
        expect.objectContaining({ title: "New task", hierarchyWidget: { parentId: "gid://gitlab/WorkItem/1002" } }),
        { id: "gid://gitlab/WorkItem/1003", hierarchyWidget: { parentId: null } },
      ]);
      expect(removed).toMatchObject({ iid: 2, server_write_enabled: true });
    });

    it("shows GitLab's own refusal as a 422 with its message", async () => {
      const before = base();
      gitlab.override = (request) =>
        request.method === "POST" && request.path.endsWith("/links")
          ? json({ message: "Blocked issues not available for current license" }, 403)
          : before?.(request);
      await expect(handlers.addIssueLink(1, 2, 1, 4, "blocks")).rejects.toMatchObject({
        status: 422,
        message: "Blocked issues not available for current license",
      });

      gitlab.override = (request) =>
        request.path === "/api/graphql" ? json({ data: { workItemUpdate: { errors: ["Cycle."] } } }) : before?.(request);
      await expect(handlers.addChildItem(1, 2, 3)).rejects.toMatchObject({ status: 422, message: "Cycle." });
    });

    it("validates ids, the link type and the title before any request", async () => {
      gitlab.requests.length = 0;
      const checks: Promise<unknown>[] = [
        handlers.addIssueLink(1, 2, 0, 4, "relates_to"),
        handlers.addIssueLink(1, 2, 1, "4" as never, "relates_to"),
        handlers.addIssueLink(1, 2, 1, 4, "duplicates" as never),
        handlers.removeIssueLink(1, 2, 0),
        handlers.removeIssueLink(1, 2, "5" as never),
        handlers.addChildItem(1, 2, 1.5),
        handlers.removeChildItem(1, 2, -1),
        handlers.createChildTask(1, 2, "   "),
        handlers.createChildTask(1, 2, "x".repeat(256)),
        handlers.createChildTask(1, 2, 5 as never),
      ];
      for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
      expect(gitlab.requests).toEqual([]);
    });
  });

  it("answers 409 with the shared message and writes nothing when the issue changed", async () => {
    await expect(handlers.updateIssueDescription(1, 2, "New", "2025-03-04T10:20:29.000Z")).rejects.toMatchObject({
      status: 409,
      message: "This issue was changed in GitLab since you opened it. Reload to see the latest version.",
    });
    expect(writes()).toEqual([]);
  });

  it("checks the value the editor started from, unwrapped from { value }, before it writes", async () => {
    await handlers.updateIssueAssignees(1, 2, [9], { value: [5] });
    await handlers.updateIssueMilestone(1, 2, null, { value: 31 });
    await handlers.updateIssueDueDate(1, 2, "2025-03-04", { value: null });
    await handlers.updateIssueWeight(1, 2, 3, { value: null });
    await handlers.updateIssueTitle(1, 2, "New", { value: " Issue 2 " });
    expect(writes().map((r) => r.body)).toEqual([
      { assignee_ids: [9] },
      { milestone_id: 0 },
      { due_date: "2025-03-04" },
      { weight: 3 },
      { title: "New" },
    ]);

    gitlab.requests.length = 0;
    const refusals = [
      handlers.updateIssueAssignees(1, 2, [9], { value: [6] }),
      handlers.updateIssueMilestone(1, 2, null, { value: null }),
      handlers.updateIssueDueDate(1, 2, null, { value: "2030-01-01" }),
      handlers.updateIssueWeight(1, 2, 3, { value: 1 }),
      handlers.updateIssueTitle(1, 2, "New", { value: "Other" }),
    ];
    const conflicts = await Promise.all(
      refusals.map((refusal) => refusal.catch((e: unknown) => (e as { status: number; conflict: unknown })).then((e) => e)),
    );
    expect(conflicts).toMatchObject([
      { status: 409, conflict: { field: "assignees", current: [{ id: 5, username: "ada" }] } },
      { status: 409, conflict: { field: "milestone", current: { id: 31, title: "v1" } } },
      { status: 409, conflict: { field: "due_date", current: null } },
      { status: 409, conflict: { field: "weight", current: null } },
      { status: 409, conflict: { field: "title", current: "Issue 2" } },
    ]);
    expect(writes()).toEqual([]);
  });

  it("treats a null expected as not sent", async () => {
    await handlers.updateIssueWeight(1, 2, 3, null);
    await handlers.updateIssueTitle(1, 2, "New", undefined);
    expect(writes()).toHaveLength(2);
  });

  it("maps GitLab failures with the shared mapper", async () => {
    gitlab.override = (request) => (request.method === "PUT" ? json({ message: "x" }, 403) : json(EDITED));
    await expect(handlers.updateIssueAssignees(1, 2, [5])).rejects.toMatchObject({
      status: 403,
      message: "GitLab denied this action for your account.",
    });
    gitlab.override = () => json({ message: "x" }, 500);
    await expect(handlers.fetchProjectMilestones(1)).rejects.toMatchObject({ status: 502 });
  });

  describe("new issues and templates", () => {
    const CREATED = { id: 2100, iid: 100, project_id: 1, web_url: "https://gitlab.example.com/g/p1/-/issues/100" };
    const FIELDS = {
      title: "  New issue ",
      description: "Text",
      labels: ["bug"],
      assignee_ids: [5],
      milestone_id: 31,
      due_date: "2030-05-06",
      weight: 2,
    };
    const posts = () => gitlab.requests.filter((r) => r.method === "POST");

    beforeEach(() => {
      const base = gitlab.override;
      gitlab.override = (request) => {
        if (request.method === "POST" && request.path === "/api/v4/projects/1/issues") return json(CREATED, 201);
        if (request.path === "/api/v4/projects/1/templates/issues") return json([{ key: "Default", name: "Default" }]);
        if (request.path === "/api/v4/projects/1/templates/issues/Bug%20report") return json({ name: "Bug report", content: "## Bug" });
        return base?.(request);
      };
    });

    it("reads the templates and one template with the token precedence", async () => {
      expect(await handlers.fetchIssueTemplates(1, "webview-pat")).toEqual([{ key: "Default", name: "Default" }]);
      expect(await handlers.fetchIssueTemplate(1, "Bug report")).toEqual({ content: "## Bug" });
      expect(gitlab.requests.map((r) => r.headers.Authorization)).toEqual(["Bearer webview-pat", "Bearer profile-pat"]);
    });

    it("creates an issue from checked fields and returns the ids and URL", async () => {
      expect(await handlers.createIssue(1, FIELDS)).toEqual(CREATED);
      await handlers.createIssue(1, { title: "Only a title" } as never);

      expect(posts().map((r) => r.body)).toEqual([
        {
          title: "New issue",
          description: "Text",
          labels: "bug",
          assignee_ids: [5],
          milestone_id: 31,
          due_date: "2030-05-06",
          weight: 2,
        },
        { title: "Only a title" },
      ]);
    });

    it("passes GitLab's refusal on with its message", async () => {
      gitlab.override = () => json({ message: "Milestone is not a valid milestone" }, 400);
      await expect(handlers.createIssue(1, FIELDS)).rejects.toMatchObject({
        status: 422,
        message: "Milestone is not a valid milestone",
      });
    });

    it("tells a read-only token what it needs", async () => {
      gitlab.override = () => json({ error: "insufficient_scope", scope: "api" }, 403);
      await expect(handlers.createIssue(1, FIELDS)).rejects.toMatchObject({
        status: 403,
        message: "Your GitLab token can only read. Creating and changing issues needs a token with the api scope.",
      });
    });

    it("requires a token and validates every argument before any request", async () => {
      const tokenless = createLocalHandlers(engine, { token: null, writeToken: null });
      await expect(tokenless.createIssue(1, FIELDS)).rejects.toMatchObject({ status: 401 });
      await expect(tokenless.fetchIssueTemplates(1)).rejects.toMatchObject({ status: 401 });
      await expect(tokenless.fetchIssueTemplate(1, "Default")).rejects.toMatchObject({ status: 401 });

      const bad = [
        handlers.createIssue(0, FIELDS),
        handlers.createIssue(1, null as never),
        handlers.createIssue(1, [] as never),
        handlers.createIssue(1, {} as never),
        handlers.createIssue(1, { ...FIELDS, title: "   " }),
        handlers.createIssue(1, { ...FIELDS, title: "x".repeat(256) }),
        handlers.createIssue(1, { ...FIELDS, title: 5 as never }),
        handlers.createIssue(1, { ...FIELDS, description: 5 as never }),
        handlers.createIssue(1, { ...FIELDS, description: "x".repeat(1_048_577) }),
        handlers.createIssue(1, { ...FIELDS, labels: "bug" as never }),
        handlers.createIssue(1, { ...FIELDS, labels: [5 as never] }),
        handlers.createIssue(1, { ...FIELDS, assignee_ids: [0] }),
        handlers.createIssue(1, { ...FIELDS, assignee_ids: [5, 5] }),
        handlers.createIssue(1, { ...FIELDS, assignee_ids: Array.from({ length: 101 }, (_, i) => i + 1) }),
        handlers.createIssue(1, { ...FIELDS, milestone_id: 0 }),
        handlers.createIssue(1, { ...FIELDS, due_date: "2025-02-30" }),
        handlers.createIssue(1, { ...FIELDS, due_date: "" }),
        handlers.createIssue(1, { ...FIELDS, weight: -1 }),
        handlers.createIssue(1, { ...FIELDS, weight: 1.5 }),
        handlers.fetchIssueTemplates(0),
        handlers.fetchIssueTemplate(1, "  "),
        handlers.fetchIssueTemplate(1, "x".repeat(256)),
        handlers.fetchIssueTemplate(1, 5 as never),
        handlers.fetchIssueTemplate(0, "Default"),
      ];
      for (const result of await Promise.allSettled(bad)) {
        expect(result).toMatchObject({ status: "rejected", reason: { status: 422 } });
      }
      expect(gitlab.requests).toEqual([]);
    });
  });

  it("requires a token", async () => {
    const tokenless = createLocalHandlers(engine, { token: null, writeToken: null });
    await expect(tokenless.updateIssueAssignees(1, 2, [5])).rejects.toMatchObject({ status: 401 });
    await expect(tokenless.updateIssueState(1, 2, "close")).rejects.toMatchObject({ status: 401 });
    await expect(tokenless.fetchIssueEditState(1, 2)).rejects.toMatchObject({ status: 401 });
    await expect(tokenless.previewIssueMarkdown(1, "x")).rejects.toMatchObject({ status: 401 });
    expect(gitlab.requests).toEqual([]);
  });

  it("validates ids, lists, strings and lengths before any request", async () => {
    const tooLong = "x".repeat(1_048_577);
    const checks: Promise<unknown>[] = [
      handlers.updateIssueAssignees(1, 2, "5" as never),
      handlers.updateIssueAssignees(1, 2, [0]),
      handlers.updateIssueAssignees(1, 2, [1.5]),
      handlers.updateIssueAssignees(1, 2, ["5" as never]),
      handlers.updateIssueAssignees(1, 2, [5, 5]),
      handlers.updateIssueAssignees(1, 2, Array.from({ length: 101 }, (_, i) => i + 1)),
      handlers.updateIssueMilestone(1, 2, 0),
      handlers.updateIssueMilestone(1, 2, "3" as never),
      handlers.updateIssueMilestone(1, 2, undefined as never),
      handlers.updateIssueState(1, 2, "closed" as never),
      handlers.updateIssueState(1, 2, undefined as never),
      handlers.updateIssueDueDate(1, 2, "2025-02-30"),
      handlers.updateIssueDueDate(1, 2, "2025-3-4"),
      handlers.updateIssueDueDate(1, 2, "" as never),
      handlers.updateIssueDueDate(1, 2, undefined as never),
      handlers.updateIssueWeight(1, 2, -1),
      handlers.updateIssueWeight(1, 2, 1.5),
      handlers.updateIssueWeight(1, 2, "3" as never),
      handlers.updateIssueWeight(1, 2, undefined as never),
      handlers.updateIssueTitle(1, 2, "  "),
      handlers.updateIssueTitle(1, 2, "x".repeat(256)),
      handlers.updateIssueTitle(1, 2, 5 as never),
      handlers.updateIssueAssignees(1, 2, [5], { value: "5" as never }),
      handlers.updateIssueAssignees(1, 2, [5], { value: [0] }),
      handlers.updateIssueAssignees(1, 2, [5], 5 as never),
      handlers.updateIssueMilestone(1, 2, null, { value: 0 }),
      handlers.updateIssueMilestone(1, 2, null, {} as never),
      handlers.updateIssueDueDate(1, 2, null, { value: "2025-02-30" }),
      handlers.updateIssueWeight(1, 2, null, { value: -1 }),
      handlers.updateIssueTitle(1, 2, "New", { value: "  " }),
      handlers.updateIssueTitle(1, 2, "New", { value: "x".repeat(256) }),
      handlers.updateIssueDescription(1, 2, 5 as never, "2025-01-01T00:00:00Z"),
      handlers.updateIssueDescription(1, 2, tooLong, "2025-01-01T00:00:00Z"),
      handlers.updateIssueDescription(1, 2, "x", "yesterday"),
      handlers.updateIssueDescription(1, 2, "x", 5 as never),
      handlers.previewIssueMarkdown(1, tooLong),
      handlers.previewIssueMarkdown(1, 5 as never),
      handlers.fetchProjectMembers(1, "x".repeat(101)),
      handlers.fetchProjectMembers(1, 5 as never),
      handlers.fetchIssueEditState("../1" as never, 2),
      handlers.fetchProjectMilestones(-1),
    ];
    for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
    expect(gitlab.requests).toEqual([]);
  });

  describe("reactions and suggestions", () => {
    const mutation = (request: { path: string; body: unknown }) =>
      request.path === "/api/graphql" && String((request.body as { query?: unknown } | null)?.query).includes("awardEmojiToggle");

    it("toggles an emoji on the issue and on a note with the webview's token and returns the refreshed detail", async () => {
      const before = gitlab.override;
      gitlab.override = (request) =>
        mutation(request)
          ? json({ data: { awardEmojiToggle: { errors: [] } } })
          : request.path === "/api/v4/projects/1/issues/2/notes/42"
            ? json({ id: 42 })
            : before?.(request);

      const onIssue = await handlers.toggleReaction(1, 2, { kind: "issue" }, "rocket", "webview-pat");
      const onNote = await handlers.toggleReaction(1, 2, { kind: "note", note_id: 42 }, "+1");

      const sent = gitlab.requests.filter(mutation);
      expect(sent.map((r) => (r.body as { variables: unknown }).variables)).toEqual([
        { input: { awardableId: "gid://gitlab/Issue/1002", name: "rocket" } },
        { input: { awardableId: "gid://gitlab/Note/42", name: "+1" } },
      ]);
      expect(sent.map((r) => r.headers.Authorization)).toEqual(["Bearer webview-pat", "Bearer profile-pat"]);
      for (const detail of [onIssue, onNote]) expect(detail).toMatchObject({ iid: 2, server_write_enabled: true, reactions: [] });
    });

    it("answers 404 for a note the issue does not have, without toggling anything", async () => {
      const before = gitlab.override;
      gitlab.override = (request) =>
        request.path === "/api/v4/projects/1/issues/2/notes/9" ? json({ message: "404 Not found" }, 404) : before?.(request);
      await expect(handlers.toggleReaction(1, 2, { kind: "note", note_id: 9 }, "rocket")).rejects.toMatchObject({ status: 404 });
      expect(gitlab.requests.some(mutation)).toBe(false);
    });

    it("shows GitLab's refusal of the emoji as 422 with its message", async () => {
      const before = gitlab.override;
      gitlab.override = (request) =>
        mutation(request) ? json({ data: { awardEmojiToggle: { errors: ["nope is not a valid emoji name"] } } }) : before?.(request);
      await expect(handlers.toggleReaction(1, 2, { kind: "issue" }, "nope")).rejects.toMatchObject({
        status: 422,
        message: "nope is not a valid emoji name",
      });
    });

    it("requires a token and a valid emoji name, target and ids before any request", async () => {
      gitlab.requests.length = 0;
      await expect(createLocalHandlers(engine, { token: null, writeToken: null }).toggleReaction(1, 2, { kind: "issue" }, "rocket")).rejects.toMatchObject({
        status: 401,
      });
      const issue = { kind: "issue" } as const;
      const checks: Promise<unknown>[] = [
        handlers.toggleReaction(0, 2, issue, "rocket"),
        handlers.toggleReaction(1, 0, issue, "rocket"),
        handlers.toggleReaction(1, 2, issue, "Not Valid"),
        handlers.toggleReaction(1, 2, issue, ""),
        handlers.toggleReaction(1, 2, issue, "a".repeat(65)),
        handlers.toggleReaction(1, 2, issue, "../x"),
        handlers.toggleReaction(1, 2, issue, 5 as never),
        handlers.toggleReaction(1, 2, { kind: "note", note_id: 0 }, "rocket"),
        handlers.toggleReaction(1, 2, { kind: "note", note_id: "3" } as never, "rocket"),
        handlers.toggleReaction(1, 2, { kind: "note" } as never, "rocket"),
        handlers.toggleReaction(1, 2, { kind: "thread" } as never, "rocket"),
        handlers.toggleReaction(1, 2, "issue" as never, "rocket"),
        handlers.toggleReaction(1, 2, null as never, "rocket"),
      ];
      for (const result of checks) await expect(result).rejects.toMatchObject({ status: 422 });
      expect(gitlab.requests).toEqual([]);
    });

    it("searches merge requests and group epics, validating the text first", async () => {
      const before = gitlab.override;
      gitlab.override = (request) => {
        if (request.path === "/api/v4/projects/1/merge_requests") return json([{ iid: 7, title: "Dark mode", draft: true }]);
        if (request.path === "/api/v4/projects/1") return json({ id: 1, namespace: { id: 70, kind: "group" } });
        if (request.path === "/api/v4/groups/70/epics") return json([{ iid: 3, title: "Epic" }]);
        return before?.(request);
      };

      expect(await handlers.fetchProjectMergeRequests(1, "dark", "webview-pat")).toEqual([{ iid: 7, title: "Dark mode", draft: true }]);
      expect(await handlers.fetchGroupEpics(1, "")).toEqual({ available: true, epics: [{ iid: 3, title: "Epic" }] });
      expect(gitlab.requests.find((r) => r.path.endsWith("/merge_requests"))?.headers.Authorization).toBe("Bearer webview-pat");

      gitlab.requests.length = 0;
      for (const result of [
        handlers.fetchProjectMergeRequests(1, "x".repeat(101)),
        handlers.fetchProjectMergeRequests(1, 5 as never),
        handlers.fetchProjectMergeRequests(0, ""),
        handlers.fetchGroupEpics(1, "x".repeat(101)),
        handlers.fetchGroupEpics(1, 5 as never),
        handlers.fetchGroupEpics(-1, ""),
      ]) {
        await expect(result).rejects.toMatchObject({ status: 422 });
      }
      expect(gitlab.requests).toEqual([]);
    });

    it("reports a group without epics as unavailable and passes GitLab's other failures on", async () => {
      const before = gitlab.override;
      gitlab.override = (request) => {
        if (request.path === "/api/v4/projects/1") return json({ id: 1, namespace: { id: 70, kind: "group" } });
        if (request.path === "/api/v4/groups/70/epics") return json({ message: "403 Forbidden" }, 403);
        return before?.(request);
      };
      expect(await handlers.fetchGroupEpics(1, "")).toEqual({ available: false, epics: [] });

      gitlab.override = (request) => (request.path.endsWith("/merge_requests") ? json({ message: "x" }, 500) : before?.(request));
      await expect(handlers.fetchProjectMergeRequests(1, "")).rejects.toMatchObject({ status: 502 });
    });
  });

  it("sends two labels of one scope as given and keeps the issue's other labels of that scope", async () => {
    await handlers.updateIssueLabels(1, 2, ["type::bug", "type::task"], []);
    expect(writes().map((r) => r.body)).toEqual([{ add_labels: "type::bug,type::task" }]);
  });
});

describe("local handlers: read and write tokens", () => {
  const bearers = (pattern: RegExp): (string | undefined)[] =>
    gitlab.requests.filter((r) => pattern.test(r.path)).map((r) => r.headers.Authorization);

  const withTokens = (token: string | null, writeToken: string | null): TransportHandlers =>
    createLocalHandlers(engine, { token, writeToken });

  beforeEach(() => {
    gitlab.override = (request) => {
      if (request.path === "/api/v4/user") return json({ name: "Ada", username: "ada" });
      if (request.path === "/api/v4/projects/1/labels") return json([]);
      if (request.path === "/api/v4/projects/1/members/all") return json([]);
      if (request.path.endsWith("/uploads/" + SECRET + "/a.png")) return new Response(PNG);
      return undefined;
    };
    gitlab.requests.length = 0;
  });

  it("serves writes and the server's write-client reads with the write token, other reads with the read token", async () => {
    const both = withTokens("read-pat", "write-pat");
    await both.fetchProjectLabels(1);
    await both.fetchIssueUpload(1, SECRET, "a.png");
    await both.fetchGitLabUser(null);
    await both.fetchProjectMembers(1, "");
    expect(bearers(/\/labels$/)).toEqual(["Bearer read-pat"]);
    expect(bearers(/\/uploads\//)).toEqual(["Bearer read-pat"]);
    expect(bearers(/\/api\/v4\/user$/)).toEqual(["Bearer write-pat"]);
    expect(bearers(/\/members\/all$/)).toEqual(["Bearer write-pat"]);
  });

  it("sends an issue edit with the write token", async () => {
    gitlab.override = (request) =>
      request.method === "POST" && request.path.endsWith("/notes") ? json({ id: 5 }, 201) : undefined;
    await withTokens("read-pat", "write-pat")
      .postIssueNote(1, 1, "hi")
      .catch(() => undefined);
    const post = gitlab.requests.find((r) => r.method === "POST" && r.path.endsWith("/notes"));
    expect(post?.headers.Authorization).toBe("Bearer write-pat");
  });

  it("probes project access with the read token, the one that syncs", async () => {
    await handlers.runCollector();
    gitlab.override = (request) => (request.path === "/api/v4/projects/1" ? json({ id: 1 }) : undefined);
    gitlab.requests.length = 0;
    await withTokens("read-pat", "write-pat").syncProject(1);
    expect(bearers(/\/api\/v4\/projects\/1$/)[0]).toBe("Bearer read-pat");
  });

  it("uses the read token for writes when there is no write token", async () => {
    await withTokens("read-pat", null).fetchGitLabUser(null);
    expect(bearers(/\/api\/v4\/user$/)).toEqual(["Bearer read-pat"]);
  });

  it("lets an explicit user token win over both profile tokens", async () => {
    const both = withTokens("read-pat", "write-pat");
    await both.fetchGitLabUser("webview-pat");
    await both.fetchProjectLabels(1, "webview-pat");
    expect(new Set(bearers(/\/(api\/v4\/user|labels)$/))).toEqual(new Set(["Bearer webview-pat"]));
  });

  it("uses the write token alone when the read token is missing", async () => {
    await withTokens(null, "write-pat").fetchGitLabUser(null);
    expect(bearers(/\/api\/v4\/user$/)).toEqual(["Bearer write-pat"]);
    await expect(withTokens(null, "write-pat").fetchProjectLabels(1)).rejects.toMatchObject({ status: 401 });
  });
});

describe("local handlers: me and to-dos", () => {
  const bearers = (pattern: RegExp): (string | undefined)[] =>
    gitlab.requests.filter((r) => pattern.test(r.path)).map((r) => r.headers.Authorization);

  beforeEach(() => {
    gitlab.override = (request) => {
      if (request.path === "/api/v4/user") return json({ id: 5, name: "Ada", username: "ada" });
      if (request.path === "/api/v4/todos/9/mark_as_done") return json({ id: 9, state: "done" });
      if (request.path === "/api/v4/todos") return json([]);
      return undefined;
    };
    gitlab.requests.length = 0;
  });

  it("reads with the read token and marks done with the write token, the webview's token winning", async () => {
    const both = createLocalHandlers(engine, { token: "read-pat", writeToken: "write-pat" });

    expect(await both.fetchMe()).toMatchObject({ username: "ada" });
    expect(await both.fetchTodos()).toEqual({ items: [], more: false });
    expect(await both.markTodoDone(9)).toEqual({ ok: true });
    expect(new Set(gitlab.requests.filter((r) => r.method === "GET").map((r) => r.headers.Authorization))).toEqual(new Set(["Bearer read-pat"]));
    expect(bearers(/mark_as_done$/)).toEqual(["Bearer write-pat"]);

    gitlab.requests.length = 0;
    await both.fetchMe("webview-pat");
    await both.fetchTodos("webview-pat");
    await both.markTodoDone(9, "webview-pat");
    expect(new Set(gitlab.requests.map((r) => r.headers.Authorization))).toEqual(new Set(["Bearer webview-pat"]));
  });

  it("answers 401 without any token and 422 for a bad to-do id, before any request", async () => {
    const tokenless = createLocalHandlers(engine, { token: null, writeToken: null });
    await expect(tokenless.fetchMe()).rejects.toMatchObject({ status: 401 });
    await expect(tokenless.fetchTodos()).rejects.toMatchObject({ status: 401 });
    await expect(tokenless.markTodoDone(9)).rejects.toMatchObject({ status: 401 });
    for (const id of [0, -1, 1.5, "9" as never]) await expect(handlers.markTodoDone(id)).rejects.toMatchObject({ status: 422 });
    expect(gitlab.requests).toEqual([]);
  });

  it("passes GitLab's refusal on", async () => {
    gitlab.override = () => json({ message: "403 Forbidden" }, 403);
    await expect(handlers.markTodoDone(9)).rejects.toMatchObject({ status: 403 });
    await expect(handlers.fetchMe()).rejects.toMatchObject({ status: 403 });
    await expect(handlers.fetchTodos()).rejects.toMatchObject({ status: 403 });
  });
});
