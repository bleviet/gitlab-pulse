/**
 * Transport conformance: the UI talks to a `InsightsTransport`, and the three ways
 * it reaches data must behave alike. Every transport method runs through
 *
 *   http    `HttpTransport` against `apps/server` (`createApp`) on a random port,
 *   local   `VsCodeBridgeTransport` over an in-memory loopback to core's
 *           `createLocalHandlers` (a Local profile),
 *   remote  `VsCodeBridgeTransport` over a loopback to core's
 *           `createRemoteHandlers`, forwarding to a second `apps/server`,
 *
 * with the same inputs, and the three results must be equal after
 * normalization, errors included (`ApiError` status, message, problems).
 *
 * Isolation: each target has its own mock GitLab (built from one fixed
 * anchor, so the datasets are identical), its own engine, SQLite file and rule
 * directory. Cases run in the same order on every target, so write cases leave
 * the three targets in the same state. The engines share one fixed clock, so
 * `generated_at`, sync times and rule-history ids come out equal and need no
 * scrubbing; only the mock GitLab's own URL is replaced.
 *
 * Intentional differences are written down in `KNOWN_LOCAL_DIFFERENCES` below
 * and asserted explicitly per case (`local`), never skipped:
 *  - A Local profile has one user, the owner, so it is always admin
 *    authenticated: no admin login, no 401 on admin calls.
 *  - It has no server token: GitLab calls need the user's token (401 without),
 *    and `server_write_enabled` is always true.
 *  - Only the bridge transports have `subscribeHostEvents`; `HttpTransport` does not.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { InsightsEngine, createLocalHandlers, createRemoteHandlers } from "@insights-for-gitlab/core";
import type { TransportHandlers } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { bridgeHandlers, parseRpcRequest } from "../../../apps/vscode/src/rpc";
import { createApp } from "../../../apps/server/src/app";
import { VsCodeBridgeTransport, handleRpcRequest } from "../../ui/src/lib/bridge";
import type { InsightsRpcResponse } from "../../ui/src/lib/bridge";
import { ApiError, HttpTransport } from "../../ui/src/lib/transport";
import type { InsightsHostEvent, InsightsTransport } from "../../ui/src/lib/transport";
import type { IssueConflict, RuleProblem, RuleSetBody } from "../../ui/src/lib/types";
import { SECRETS, SERVER_TOKEN, USER_TOKEN } from "../src/dataset.js";
import { MockGitLab } from "../src/mockGitLab.js";
import { normalize } from "../src/normalize.js";
import { ADMIN_PASSWORD } from "../src/servers.js";

const here = dirname(fileURLToPath(import.meta.url));
const RULES_TEMPLATE = resolve(here, "..", "..", "..", "packages", "core", "templates", "rules");
const TOKEN_KEY = "insights_gitlab_token";
const realFetch = globalThis.fetch;

/** Every method of `InsightsTransport` except the optional event subscription (tested on its own). */
const METHODS = {
  fetchDashboard: true,
  fetchSyncSchedulerStatus: true,
  searchIssueText: true,
  searchIssueTextIds: true,
  fetchIssueTextSnippets: true,
  fetchAdminStatus: true,
  adminLogin: true,
  adminLogout: true,
  runCollector: true,
  runProcessor: true,
  clearDashboardCache: true,
  fetchRules: true,
  saveRuleSet: true,
  previewRuleSet: true,
  createRuleSet: true,
  deleteRuleSet: true,
  fetchRuleVersions: true,
  fetchRuleVersion: true,
  fetchRuleText: true,
  saveRuleText: true,
  importRuleText: true,
  previewRuleImport: true,
  fetchGitLabUser: true,
  fetchIssueDetail: true,
  fetchIssueUpload: true,
  fetchProjectLabels: true,
  postIssueNote: true,
  fetchIssueNotesBefore: true,
  replyToIssueNote: true,
  updateIssueNote: true,
  deleteIssueNote: true,
  toggleReaction: true,
  updateIssueLabels: true,
  fetchIssueEditState: true,
  fetchProjectMembers: true,
  fetchProjectMilestones: true,
  fetchIssueTemplates: true,
  fetchIssueTemplate: true,
  createIssue: true,
  fetchProjectMergeRequests: true,
  fetchGroupEpics: true,
  fetchMe: true,
  fetchTodos: true,
  markTodoDone: true,
  previewIssueMarkdown: true,
  updateIssueAssignees: true,
  updateIssueMilestone: true,
  updateIssueState: true,
  updateIssueDueDate: true,
  updateIssueTitle: true,
  updateIssueWeight: true,
  addIssueLink: true,
  removeIssueLink: true,
  addChildItem: true,
  createChildTask: true,
  removeChildItem: true,
  updateIssueDescription: true,
  syncProject: true,
} as const satisfies Record<Exclude<keyof InsightsTransport, "subscribeHostEvents">, true>;
type Method = keyof typeof METHODS;

/** Methods without an error path: they take no input and need no permission (an anonymous session is an answer, not an error). */
const NO_ERROR_PATH: ReadonlySet<Method> = new Set([
  "fetchDashboard",
  "fetchSyncSchedulerStatus",
  "fetchAdminStatus",
  "adminLogout",
  "fetchRules",
]);

// ---- Outcomes ------------------------------------------------------------------

type Outcome =
  | { ok: true; value: unknown }
  | { ok: false; status: number; message: string; problems: RuleProblem[]; conflict?: IssueConflict };

const ok = (value: unknown): Outcome => ({ ok: true, value });
const fail = (status: number, message: string, problems: RuleProblem[] = []): Outcome => ({
  ok: false,
  status,
  message,
  problems,
});

/** A thrown error that is not an `ApiError` is a conformance failure, so it gets status -1. */
async function capture(task: () => Promise<unknown>, scrub: (text: string) => string): Promise<Outcome> {
  try {
    const value = await task();
    return ok(normalize(JSON.parse(scrub(JSON.stringify(value ?? null)))));
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ok: false,
        status: error.status,
        message: scrub(error.message),
        problems: error.problems,
        conflict: error.conflict,
      };
    }
    return fail(-1, `not an ApiError: ${error instanceof Error ? error.stack : String(error)}`);
  }
}

// ---- Targets ---------------------------------------------------------------------

type Label = "http" | "local" | "remote";

interface Target {
  label: Label;
  /** The data directory; rule file paths in responses name it. */
  dir: string;
  transport: InsightsTransport;
  mock: MockGitLab;
  /** Pushes a host event to the webview side; bridge targets only. */
  push?: (event: InsightsHostEvent) => void;
}

const cleanups: (() => Promise<void> | void)[] = [];
const FIXED_NOW = new Date(Math.floor(Date.now() / 1000) * 1000);

interface Backend {
  engine: InsightsEngine;
  mock: MockGitLab;
  dir: string;
}

/** A mock GitLab, an engine on its own temp dir, synced once. */
async function startBackend(): Promise<Backend> {
  const dir = mkdtempSync(join(tmpdir(), "insights-transport-"));
  const mock = await MockGitLab.start(FIXED_NOW.getTime());
  const driver = new NodeSqliteDriver(join(dir, "insights.db"));
  cleanups.push(async () => {
    driver.close();
    await mock.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const engine = new InsightsEngine({
    driver,
    ruleFiles: new NodeRuleFileStore(join(dir, "rules")),
    templateRules: new NodeRuleFileStore(RULES_TEMPLATE),
    fetch: realFetch,
    gitlab: { baseUrl: mock.url, token: SERVER_TOKEN },
    projectIds: [99, 101],
    version: "conformance",
    now: () => FIXED_NOW,
  });
  await engine.init();
  const summary = await engine.sync({});
  if (summary.failed_projects.length > 0) throw new Error(`initial sync failed: ${JSON.stringify(summary)}`);
  return { engine, mock, dir };
}

/** `apps/server`'s app around `engine`, listening on a random local port. */
async function listen(engine: InsightsEngine): Promise<string> {
  const uiDist = mkdtempSync(join(tmpdir(), "insights-transport-ui-"));
  mkdirSync(join(uiDist, "assets"));
  const app = createApp(engine, {
    gitlabToken: SERVER_TOKEN,
    defaultUserToken: null,
    adminPassword: ADMIN_PASSWORD,
    uiDist,
    version: "conformance",
  });
  const server = await new Promise<Server>((resolveServer) => {
    const created = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolveServer(created as Server));
  });
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(uiDist, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * The webview/host pair of the bridge hosts, in one process: requests and
 * replies go through JSON, as `postMessage` does, and the handlers are wrapped
 * with the extension's own HostError to ApiError mapping (`apps/vscode/src/rpc.ts`).
 */
function loopback(handlers: TransportHandlers): { transport: VsCodeBridgeTransport; push: (e: InsightsHostEvent) => void } {
  const map = bridgeHandlers(handlers);
  let deliver: ((message: unknown) => void) | null = null;
  const toWebview = (message: unknown): void => deliver?.(JSON.parse(JSON.stringify(message)));
  const transport = new VsCodeBridgeTransport(
    (request) => {
      const parsed = parseRpcRequest(JSON.parse(JSON.stringify(request)));
      if (parsed === null || !parsed.ok) throw new Error("the transport sent a malformed request");
      void handleRpcRequest(map, parsed.request).then((response: InsightsRpcResponse) => toWebview(response));
    },
    (handler) => {
      deliver = handler;
      return () => {
        deliver = null;
      };
    },
    { timeoutMs: 0 },
  );
  cleanups.push(() => transport.dispose());
  return { transport, push: (event) => toWebview({ kind: "insights-event", event }) };
}

let currentToken: string | null = null;
let httpBase = "";
const jar = new Map<string, string>();

/** `fetch` for `HttpTransport` with the cookie jar a browser would supply (Node has none). */
const jarFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const mine = url.startsWith(httpBase);
  const headers = new Headers(init?.headers);
  if (mine && jar.size > 0) headers.set("Cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
  const response = await realFetch(input, { ...init, headers });
  if (mine) {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      const [name, value] = [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()];
      if (/max-age=0/i.test(line) || value === "" || value === '""') jar.delete(name);
      else jar.set(name, value);
    }
  }
  return response;
};

let targets: Target[] = [];

beforeAll(async () => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === TOKEN_KEY ? currentToken : null),
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  vi.stubGlobal("fetch", jarFetch);
  cleanups.push(() => {
    vi.unstubAllGlobals();
  });

  const [forHttp, forLocal, forRemote] = [await startBackend(), await startBackend(), await startBackend()];
  httpBase = await listen(forHttp.engine);
  const remoteBase = await listen(forRemote.engine);
  const local = loopback(createLocalHandlers(forLocal.engine, { token: null, writeToken: null }));
  const remote = loopback(createRemoteHandlers({ baseUrl: remoteBase, fetch: realFetch, token: null }));
  targets = [
    { label: "http", dir: forHttp.dir, transport: new HttpTransport(httpBase), mock: forHttp.mock },
    { label: "local", dir: forLocal.dir, transport: local.transport, mock: forLocal.mock, push: local.push },
    { label: "remote", dir: forRemote.dir, transport: remote.transport, mock: forRemote.mock, push: remote.push },
  ];
});

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

// ---- Cases -----------------------------------------------------------------------

interface Case {
  method: Method;
  title: string;
  /** Admin session to establish through the transport before the call; default "admin". */
  auth?: "admin" | "anon";
  /** The webview's stored GitLab token; default the user token. */
  token?: string | null;
  call: (t: InsightsTransport) => Promise<unknown>;
  /** The outcome all of http, local and remote must show, checked on top of their equality. */
  expect: "ok" | { status: number; message?: string | RegExp; conflict?: IssueConflict };
  /**
   * An intentional Local-profile difference: what Local does instead, as a
   * function of what the server (http) answered. Local must produce exactly this.
   */
  local?: { reason: string; expected: (server: Outcome) => unknown };
}

const AUTH_REQUIRED = "Admin authentication required.";
const NEED_TOKEN = "A personal GitLab access token is required for this action.";
const BAD_NAME = "Rule set names may only use lowercase letters, digits, '-' and '_'.";
const CONFLICT = "These rules were changed by someone else. Reload to see the latest version.";
const NOT_FOUND_GITLAB = "Not found in GitLab.";
const STALE_ISSUE = "This issue was changed in GitLab since you opened it. Reload to see the latest version.";
const FIELD_CHANGED = "This field was changed in GitLab since you opened it.";
const NOT_AN_IMAGE = "Only image uploads can be shown in Insights for GitLab.";
const LOCAL_IS_ADMIN = "A Local profile is always admin authenticated: there is no login and no 401 on admin calls.";
const LOCAL_NO_SERVER_TOKEN = "A Local profile has no server token to fall back to; GitLab calls need the user's token.";

const authenticated = (value: boolean): Outcome => ok({ authenticated: value });

const blobInfo = async (blob: Blob): Promise<unknown> => ({
  type: blob.type,
  base64: Buffer.from(await blob.arrayBuffer()).toString("base64"),
});

const templateRule = async (t: InsightsTransport): Promise<RuleSetBody> => {
  const found = (await t.fetchRules()).rule_sets.find((set) => set.name === "default");
  if (!found) throw new Error("the default rule set is missing");
  return found.rule;
};

const draft = async (t: InsightsTransport, overrides: Partial<RuleSetBody> = {}): Promise<RuleSetBody> => ({
  ...structuredClone(await templateRule(t)),
  team: "Ops Team",
  project_ids: [101],
  ...overrides,
});

const badRegexDraft = async (t: InsightsTransport): Promise<RuleSetBody> =>
  draft(t, {
    team: "Regex",
    project_ids: [556],
    contexts: { rules: [{ name: "X", labels: ["regex:("], title: [] }], require_assignment: false },
  } as Partial<RuleSetBody>);

const revisionOf = async (t: InsightsTransport, name: string): Promise<string> => {
  const found = (await t.fetchRules()).rule_sets.find((set) => set.name === name);
  if (!found) throw new Error(`rule set ${name} is missing`);
  return found.revision;
};

const OPS = "ops-team";
const IMPORTED = "imported-team";
const UNKNOWN = "nope";

/** The rule file text of `OPS` with its team renamed, for the import and text-edit cases. */
const importText = async (t: InsightsTransport): Promise<string> =>
  (await t.fetchRuleText(OPS)).text
    .replace(/^team:.*$/m, 'team: "Imported Team"')
    .replace(/^project_ids:\n(- \d+\n)+/m, "project_ids:\n- 102\n");

const NEW_ISSUE = {
  title: "Conformance issue",
  description: "Text",
  labels: ["frontend"],
  assignee_ids: [3],
  milestone_id: 5001,
  due_date: "2030-05-06",
  weight: null,
};

const BLANK_COMMENT = /Comment body must not be blank\./;

/** A well-formed discussion id no issue has. */
const NO_THREAD = "0".repeat(40);

/** The ids of a note of issue 99#3 by `username`, optionally with this raw text; the case fails when there is none. */
async function noteBy(t: InsightsTransport, username: string, body?: string): Promise<{ note_id: number; discussion_id: string }> {
  const found = (await t.fetchIssueDetail(99, 3)).notes.find(
    (n) => n.author?.username === username && (body === undefined || n.body === body),
  );
  if (found?.note_id == null || found.discussion_id === null) {
    throw new Error(`issue 99#3 has no note by ${username}${body === undefined ? "" : ` with ${body}`}`);
  }
  return { note_id: found.note_id, discussion_id: found.discussion_id };
}

/**
 * Execution order matters: read-only cases first, then rule edits (create,
 * update, versions, import, delete), then GitLab writes, then a last read of
 * the dashboard that shows everything the writes changed.
 */
const CASES: Case[] = [
  // -- reads
  { method: "fetchDashboard", title: "returns the payload", call: (t) => t.fetchDashboard(), expect: "ok" },
  { method: "fetchSyncSchedulerStatus", title: "returns the scheduler status", call: (t) => t.fetchSyncSchedulerStatus(), expect: "ok" },
  { method: "searchIssueText", title: "finds issues by description text", auth: "anon", call: (t) => t.searchIssueText("checkout"), expect: "ok" },
  { method: "searchIssueText", title: "finds nothing for terms under three characters", auth: "anon", call: (t) => t.searchIssueText("ab"), expect: "ok" },
  {
    method: "searchIssueText",
    title: "rejects blank search text",
    auth: "anon",
    call: (t) => t.searchIssueText("  "),
    expect: { status: 422, message: "The search text must not be empty." },
  },
  { method: "searchIssueTextIds", title: "finds the ids of issues by description text", auth: "anon", call: (t) => t.searchIssueTextIds("checkout"), expect: "ok" },
  { method: "searchIssueTextIds", title: "finds nothing for terms under three characters", auth: "anon", call: (t) => t.searchIssueTextIds("ab"), expect: "ok" },
  {
    method: "searchIssueTextIds",
    title: "rejects blank search text",
    auth: "anon",
    call: (t) => t.searchIssueTextIds("  "),
    expect: { status: 422, message: "The search text must not be empty." },
  },
  {
    method: "fetchIssueTextSnippets",
    title: "returns the snippets of the found ids",
    auth: "anon",
    call: async (t) => {
      const { hits } = await t.searchIssueTextIds("checkout");
      return t.fetchIssueTextSnippets("checkout", hits.map((hit) => hit.id));
    },
    expect: "ok",
  },
  {
    method: "fetchIssueTextSnippets",
    title: "skips ids whose description does not match",
    auth: "anon",
    call: (t) => t.fetchIssueTextSnippets("checkout", [987654321]),
    expect: "ok",
  },
  {
    method: "fetchIssueTextSnippets",
    title: "rejects blank search text",
    auth: "anon",
    call: (t) => t.fetchIssueTextSnippets("  ", [1]),
    expect: { status: 422, message: "The search text must not be empty." },
  },
  {
    method: "fetchIssueTextSnippets",
    title: "rejects more than 200 ids",
    auth: "anon",
    call: (t) => t.fetchIssueTextSnippets("checkout", Array.from({ length: 201 }, (_, i) => i + 1)),
    expect: { status: 422, message: "The issue ids must be a list of 1 to 200 ids." },
  },
  { method: "fetchRules", title: "lists the template rule set without admin rights", auth: "anon", call: (t) => t.fetchRules(), expect: "ok" },

  // -- admin session
  {
    method: "fetchAdminStatus",
    title: "reports an anonymous session",
    auth: "anon",
    call: (t) => t.fetchAdminStatus(),
    expect: "ok",
    local: { reason: LOCAL_IS_ADMIN, expected: () => authenticated(true) },
  },
  { method: "fetchAdminStatus", title: "reports the admin session", call: (t) => t.fetchAdminStatus(), expect: "ok" },
  {
    method: "adminLogin",
    title: "rejects a wrong password with 401",
    auth: "anon",
    call: (t) => t.adminLogin("wrong-password"),
    expect: { status: 401, message: "Invalid admin password." },
    local: { reason: "A Local profile accepts any password: it has no admin password.", expected: () => authenticated(true) },
  },
  { method: "adminLogin", title: "logs in with the admin password", auth: "anon", call: (t) => t.adminLogin(ADMIN_PASSWORD), expect: "ok" },
  {
    method: "adminLogout",
    title: "ends the admin session",
    call: (t) => t.adminLogout(),
    expect: "ok",
    local: { reason: "A Local profile cannot log out of being its own admin.", expected: () => authenticated(true) },
  },
  {
    method: "adminLogout",
    title: "is idempotent without a session",
    auth: "anon",
    call: (t) => t.adminLogout(),
    expect: "ok",
    local: { reason: "A Local profile cannot log out of being its own admin.", expected: () => authenticated(true) },
  },

  // -- pipeline
  {
    method: "runCollector",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.runCollector(),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: LOCAL_IS_ADMIN, expected: () => ok(expect.objectContaining({ step: "Collector (L1)", success: true })) },
  },
  { method: "runCollector", title: "syncs the tracked projects", call: (t) => t.runCollector(), expect: "ok" },
  {
    method: "runProcessor",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.runProcessor(),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: LOCAL_IS_ADMIN, expected: () => ok(expect.objectContaining({ step: "Processor (L2)", success: true })) },
  },
  { method: "runProcessor", title: "re-derives the dashboard", call: (t) => t.runProcessor(), expect: "ok" },
  {
    method: "clearDashboardCache",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.clearDashboardCache(),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: LOCAL_IS_ADMIN, expected: () => ok({ ok: true }) },
  },
  { method: "clearDashboardCache", title: "clears the cache", call: (t) => t.clearDashboardCache(), expect: "ok" },

  // -- rule sets: 401 gate (Local has none; its answers below come from the same invalid inputs)
  {
    method: "createRuleSet",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: async (t) => t.createRuleSet(await badRegexDraft(t)),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: {
      reason: `${LOCAL_IS_ADMIN} The invalid draft reaches validation instead.`,
      expected: () => ({
        ok: false,
        status: 422,
        message: "1 problem needs fixing before these rules can be saved.",
        problems: [{ path: "contexts.rules.0.labels.0", message: expect.stringMatching(/^This advanced pattern is not valid/) }],
      }),
    },
  },
  {
    method: "saveRuleSet",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: async (t) => t.saveRuleSet(UNKNOWN, "x", await draft(t)),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: `${LOCAL_IS_ADMIN} The unknown name reaches the lookup instead.`, expected: () => fail(404, `Rule set '${UNKNOWN}' does not exist.`) },
  },
  {
    method: "deleteRuleSet",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.deleteRuleSet(UNKNOWN, "x"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: `${LOCAL_IS_ADMIN} The unknown name reaches the lookup instead.`, expected: () => fail(404, `Rule set '${UNKNOWN}' does not exist.`) },
  },
  {
    method: "previewRuleSet",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: async (t) => t.previewRuleSet(UNKNOWN, await draft(t)),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: `${LOCAL_IS_ADMIN} The unknown name reaches the lookup instead.`, expected: () => fail(404, `Rule set '${UNKNOWN}' does not exist.`) },
  },
  {
    method: "saveRuleText",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.saveRuleText(UNKNOWN, "x", "team: x\n"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: `${LOCAL_IS_ADMIN} The unknown name reaches the lookup instead.`, expected: () => fail(404, `Rule set '${UNKNOWN}' does not exist.`) },
  },
  {
    method: "importRuleText",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.importRuleText(UNKNOWN, "team: [unterminated"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: {
      reason: `${LOCAL_IS_ADMIN} The invalid text reaches parsing instead.`,
      expected: () => ({ ok: false, status: 422, message: expect.stringMatching(/^YAML syntax error/), problems: [] }),
    },
  },
  {
    method: "previewRuleImport",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.previewRuleImport(UNKNOWN, "team: [unterminated"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: {
      reason: `${LOCAL_IS_ADMIN} The invalid text reaches parsing instead.`,
      expected: () => ({ ok: false, status: 422, message: expect.stringMatching(/./), problems: [] }),
    },
  },
  {
    method: "fetchRuleVersions",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.fetchRuleVersions("default"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: LOCAL_IS_ADMIN, expected: () => ok({ versions: [{ id: "template", kind: "template", saved_at: null }] }) },
  },
  {
    method: "fetchRuleVersion",
    title: "answers 401 without an admin session",
    auth: "anon",
    call: (t) => t.fetchRuleVersion("default", "template"),
    expect: { status: 401, message: AUTH_REQUIRED },
    local: { reason: LOCAL_IS_ADMIN, expected: () => ok({ rule: expect.objectContaining({ team: "default" }) }) },
  },

  // -- rule sets: create
  {
    method: "createRuleSet",
    title: "rejects an invalid pattern with 422 and the problem list",
    call: async (t) => t.createRuleSet(await badRegexDraft(t)),
    expect: { status: 422, message: "1 problem needs fixing before these rules can be saved." },
  },
  {
    method: "createRuleSet",
    title: "rejects duplicate categories with 422",
    call: async (t) =>
      t.createRuleSet(
        await draft(t, {
          team: "Dup",
          project_ids: [557],
          classification: [
            { name: "type", values: [] },
            { name: "type", values: [] },
          ],
        } as Partial<RuleSetBody>),
      ),
    expect: { status: 422 },
  },
  {
    method: "createRuleSet",
    title: "creates a rule set named after the team and re-runs the pipeline",
    call: async (t) => t.createRuleSet(await draft(t)),
    expect: "ok",
  },
  {
    method: "createRuleSet",
    title: "rejects a project another rule set already claims with 422",
    call: async (t) => t.createRuleSet(await draft(t)),
    expect: { status: 422, message: "1 problem needs fixing before these rules can be saved." },
  },

  // -- rule sets: update
  {
    method: "saveRuleSet",
    title: "answers 404 for an unknown rule set",
    call: async (t) => t.saveRuleSet(UNKNOWN, "x", await draft(t)),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "saveRuleSet",
    title: "answers 422 for a bad name",
    call: async (t) => t.saveRuleSet("Bad.Name", "x", await draft(t)),
    expect: { status: 422, message: BAD_NAME },
  },
  {
    method: "saveRuleSet",
    title: "answers 409 for a stale revision",
    call: async (t) => t.saveRuleSet(OPS, "stale-revision", await draft(t)),
    expect: { status: 409, message: CONFLICT },
  },
  {
    method: "saveRuleSet",
    title: "answers 422 with problems for an invalid pattern",
    call: async (t) => t.saveRuleSet(OPS, await revisionOf(t, OPS), await badRegexDraft(t)),
    expect: { status: 422, message: "1 problem needs fixing before these rules can be saved." },
  },
  {
    method: "saveRuleSet",
    title: "saves with the current revision",
    call: async (t) => {
      const base = await draft(t);
      return t.saveRuleSet(OPS, await revisionOf(t, OPS), { ...base, validation: { ...base.validation, stale_threshold_days: 7 } });
    },
    expect: "ok",
  },

  // -- rule sets: preview
  {
    method: "previewRuleSet",
    title: "answers 404 for an unknown rule set",
    call: async (t) => t.previewRuleSet(UNKNOWN, await draft(t)),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "previewRuleSet",
    title: "returns the problems with a 200 for an invalid draft",
    call: async (t) => t.previewRuleSet(OPS, await badRegexDraft(t)),
    expect: "ok",
  },
  {
    method: "previewRuleSet",
    title: "returns the impact of a draft",
    call: async (t) => {
      const base = await draft(t);
      return t.previewRuleSet(OPS, { ...base, validation: { ...base.validation, stale_threshold_days: 3 } });
    },
    expect: "ok",
  },

  // -- rule sets: text
  { method: "fetchRuleText", title: "returns the rule file text", auth: "anon", call: (t) => t.fetchRuleText(OPS), expect: "ok" },
  {
    method: "fetchRuleText",
    title: "answers 404 for an unknown rule set",
    auth: "anon",
    call: (t) => t.fetchRuleText(UNKNOWN),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "fetchRuleText",
    title: "answers 422 for a bad name",
    auth: "anon",
    call: (t) => t.fetchRuleText("Bad.Name"),
    expect: { status: 422, message: BAD_NAME },
  },
  {
    method: "saveRuleText",
    title: "answers 404 for an unknown rule set",
    call: (t) => t.saveRuleText(UNKNOWN, "x", "team: x\n"),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "saveRuleText",
    title: "answers 422 for text that is not YAML",
    call: async (t) => t.saveRuleText(OPS, await revisionOf(t, OPS), "team: [unterminated"),
    expect: { status: 422 },
  },
  {
    method: "saveRuleText",
    title: "answers 409 for a stale revision",
    call: async (t) => t.saveRuleText(OPS, "stale-revision", (await t.fetchRuleText(OPS)).text),
    expect: { status: 409, message: CONFLICT },
  },
  {
    method: "saveRuleText",
    title: "saves edited text with the current revision",
    call: async (t) => t.saveRuleText(OPS, await revisionOf(t, OPS), `${(await t.fetchRuleText(OPS)).text}\n# edited\n`),
    expect: "ok",
  },
  {
    method: "importRuleText",
    title: "answers 422 for a bad name",
    call: async (t) => t.importRuleText("Bad.Name", await importText(t)),
    expect: { status: 422, message: BAD_NAME },
  },
  {
    method: "importRuleText",
    title: "answers 422 for text that is not YAML",
    call: (t) => t.importRuleText(IMPORTED, "team: [unterminated"),
    expect: { status: 422 },
  },
  {
    method: "previewRuleImport",
    title: "answers 422 for text that is not YAML",
    call: (t) => t.previewRuleImport(IMPORTED, "team: [unterminated"),
    expect: { status: 422 },
  },
  {
    method: "previewRuleImport",
    title: "returns the impact of a new rule set",
    call: async (t) => t.previewRuleImport(IMPORTED, await importText(t)),
    expect: "ok",
  },
  {
    method: "importRuleText",
    title: "imports text as a new rule set",
    call: async (t) => t.importRuleText(IMPORTED, await importText(t)),
    expect: "ok",
  },

  // -- rule sets: versions
  {
    method: "fetchRuleVersions",
    title: "answers 404 for an unknown rule set",
    call: (t) => t.fetchRuleVersions(UNKNOWN),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "fetchRuleVersions",
    title: "answers 422 for a bad name",
    call: (t) => t.fetchRuleVersions("Bad.Name"),
    expect: { status: 422, message: BAD_NAME },
  },
  { method: "fetchRuleVersions", title: "lists the snapshots newest first", call: (t) => t.fetchRuleVersions(OPS), expect: "ok" },
  {
    method: "fetchRuleVersions",
    title: "offers the shipped template for the rule set of the same name",
    call: (t) => t.fetchRuleVersions("default"),
    expect: "ok",
  },
  {
    method: "fetchRuleVersion",
    title: "returns the content of a snapshot",
    call: async (t) => t.fetchRuleVersion(OPS, (await t.fetchRuleVersions(OPS)).versions[0]?.id ?? "missing"),
    expect: "ok",
  },
  { method: "fetchRuleVersion", title: "returns the shipped template", call: (t) => t.fetchRuleVersion("default", "template"), expect: "ok" },
  {
    method: "fetchRuleVersion",
    title: "answers 404 for a malformed version id",
    call: (t) => t.fetchRuleVersion(OPS, "garbage"),
    expect: { status: 404, message: "This version does not exist." },
  },
  {
    method: "fetchRuleVersion",
    title: "answers 404 for a well-formed unknown version id",
    call: (t) => t.fetchRuleVersion(OPS, "20250101T000000000000Z"),
    expect: { status: 404, message: "This version does not exist." },
  },
  {
    method: "fetchRuleVersion",
    title: "answers 404 for an unknown rule set",
    call: (t) => t.fetchRuleVersion(UNKNOWN, "template"),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },

  // -- rule sets: delete
  {
    method: "deleteRuleSet",
    title: "answers 404 for an unknown rule set",
    call: (t) => t.deleteRuleSet(UNKNOWN, "x"),
    expect: { status: 404, message: `Rule set '${UNKNOWN}' does not exist.` },
  },
  {
    method: "deleteRuleSet",
    title: "answers 422 for a bad name",
    call: (t) => t.deleteRuleSet("Bad.Name", "x"),
    expect: { status: 422, message: BAD_NAME },
  },
  {
    method: "deleteRuleSet",
    title: "answers 409 for a stale revision",
    call: (t) => t.deleteRuleSet(IMPORTED, "stale-revision"),
    expect: { status: 409, message: CONFLICT },
  },
  {
    method: "deleteRuleSet",
    title: "refuses the rule set that applies to all other projects with 422",
    call: async (t) => t.deleteRuleSet("default", await revisionOf(t, "default")),
    expect: { status: 422, message: "The rule set that applies to all other projects cannot be deleted." },
  },
  {
    method: "deleteRuleSet",
    title: "deletes with the current revision",
    call: async (t) => t.deleteRuleSet(IMPORTED, await revisionOf(t, IMPORTED)),
    expect: "ok",
  },
  {
    method: "deleteRuleSet",
    title: "deletes the rule set created earlier",
    call: async (t) => t.deleteRuleSet(OPS, await revisionOf(t, OPS)),
    expect: "ok",
  },

  // -- GitLab: user
  {
    method: "fetchGitLabUser",
    title: "validates the given token",
    token: null,
    call: (t) => t.fetchGitLabUser(USER_TOKEN),
    expect: "ok",
  },
  {
    method: "fetchGitLabUser",
    title: "answers 401 without a token",
    token: null,
    call: (t) => t.fetchGitLabUser(null),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchGitLabUser",
    title: "passes through GitLab's 401 for a rejected token",
    token: null,
    call: (t) => t.fetchGitLabUser("bad-token"),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },

  // -- GitLab: issue detail
  { method: "fetchIssueDetail", title: "returns the detail with the user's token", call: (t) => t.fetchIssueDetail(99, 2), expect: "ok", local: serverWriteFlag() },
  {
    method: "fetchIssueDetail",
    title: "returns the development and participants of an issue with and without merge requests",
    call: async (t) => {
      const [withMr, without] = await Promise.all([t.fetchIssueDetail(99, 2), t.fetchIssueDetail(99, 3)]);
      return [withMr, without].map(({ development, participants }) => ({ development, participants }));
    },
    expect: "ok",
  },
  {
    method: "fetchIssueDetail",
    title: "shows a confidential issue to a user token",
    call: (t) => t.fetchIssueDetail(99, 9),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "fetchIssueDetail",
    title: "serves a tracked project with the server token when the user has none",
    token: null,
    call: (t) => t.fetchIssueDetail(99, 2),
    expect: "ok",
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueDetail",
    title: "refuses a confidential issue to the server token with 403",
    token: null,
    call: (t) => t.fetchIssueDetail(99, 9),
    expect: { status: 403, message: "Connect your GitLab account to view this confidential issue." },
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueDetail",
    title: "refuses an untracked project without a user token with 401",
    token: null,
    call: (t) => t.fetchIssueDetail(103, 1),
    expect: { status: 401, message: "A personal GitLab access token is required for this project." },
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueDetail",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.fetchIssueDetail(99, 999),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueDetail",
    title: "passes through GitLab's 401 for a rejected token",
    token: "bad-token",
    call: (t) => t.fetchIssueDetail(99, 2),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },

  {
    method: "fetchIssueNotesBefore",
    title: "returns the notes before a cursor with the user's token",
    call: (t) => t.fetchIssueNotesBefore(99, 3, "1"),
    expect: "ok",
  },
  {
    method: "fetchIssueNotesBefore",
    title: "returns an empty last page for the first cursor",
    call: (t) => t.fetchIssueNotesBefore(99, 3, "0"),
    expect: "ok",
  },
  {
    method: "fetchIssueNotesBefore",
    title: "serves a tracked project with the server token when the user has none",
    token: null,
    call: (t) => t.fetchIssueNotesBefore(99, 2, "3"),
    expect: "ok",
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueNotesBefore",
    title: "refuses an untracked project without a user token with 401",
    token: null,
    call: (t) => t.fetchIssueNotesBefore(103, 1, "1"),
    expect: { status: 401, message: "A personal GitLab access token is required for this project." },
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueNotesBefore",
    title: "refuses a confidential issue to the server token with 403",
    token: null,
    call: (t) => t.fetchIssueNotesBefore(99, 9, "1"),
    expect: { status: 403, message: "Connect your GitLab account to view this confidential issue." },
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueNotesBefore",
    title: "rejects a malformed cursor with 422",
    call: (t) => t.fetchIssueNotesBefore(99, 3, "not a cursor"),
    expect: { status: 422, message: "The cursor is not a valid page cursor." },
  },
  {
    method: "fetchIssueNotesBefore",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.fetchIssueNotesBefore(99, 999, "1"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueNotesBefore",
    title: "passes through GitLab's 401 for a rejected token",
    token: "bad-token",
    call: (t) => t.fetchIssueNotesBefore(99, 2, "3"),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },

  // -- GitLab: uploads (type sniffing)
  {
    method: "fetchIssueUpload",
    title: "sniffs a PNG served as octet-stream",
    call: async (t) => blobInfo(await t.fetchIssueUpload(99, SECRETS.png, "screen.png")),
    expect: "ok",
  },
  {
    method: "fetchIssueUpload",
    title: "sniffs a JPEG behind a .png name",
    call: async (t) => blobInfo(await t.fetchIssueUpload(99, SECRETS.spoof, "actually-jpeg.png")),
    expect: "ok",
  },
  {
    method: "fetchIssueUpload",
    title: "serves an SVG served as text/plain",
    call: async (t) => blobInfo(await t.fetchIssueUpload(99, SECRETS.svg, "diagram.svg")),
    expect: "ok",
  },
  {
    method: "fetchIssueUpload",
    title: "answers 415 for HTML behind an .svg name",
    call: (t) => t.fetchIssueUpload(99, SECRETS.spoof, "script.svg"),
    expect: { status: 415, message: NOT_AN_IMAGE },
  },
  {
    method: "fetchIssueUpload",
    title: "answers 415 for text behind a .png name",
    call: (t) => t.fetchIssueUpload(99, SECRETS.spoof, "notes.png"),
    expect: { status: 415, message: NOT_AN_IMAGE },
  },
  {
    method: "fetchIssueUpload",
    title: "passes through GitLab's 404 for a missing file",
    call: (t) => t.fetchIssueUpload(99, SECRETS.png, "missing.png"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueUpload",
    title: "serves a tracked project with the server token when the user has none",
    token: null,
    call: async (t) => blobInfo(await t.fetchIssueUpload(99, SECRETS.png, "screen.png")),
    expect: "ok",
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },

  // -- GitLab: labels
  { method: "fetchProjectLabels", title: "lists every label page", call: (t) => t.fetchProjectLabels(99), expect: "ok" },
  {
    method: "fetchProjectLabels",
    title: "serves a tracked project with the server token when the user has none",
    token: null,
    call: (t) => t.fetchProjectLabels(99),
    expect: "ok",
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchProjectLabels",
    title: "passes through GitLab's 403",
    call: (t) => t.fetchProjectLabels(104),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "fetchProjectLabels",
    title: "maps a GitLab 5xx to 502",
    call: (t) => t.fetchProjectLabels(105),
    expect: { status: 502, message: "GitLab request failed." },
  },
  {
    method: "fetchProjectLabels",
    title: "passes through GitLab's 404",
    call: (t) => t.fetchProjectLabels(998),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },

  {
    method: "fetchIssueTemplates",
    title: "lists the project's issue templates",
    call: (t) => t.fetchIssueTemplates(99),
    expect: "ok",
  },
  {
    method: "fetchIssueTemplates",
    title: "serves a tracked project with the server token when the user has none",
    token: null,
    call: (t) => t.fetchIssueTemplates(99),
    expect: "ok",
    local: { reason: LOCAL_NO_SERVER_TOKEN, expected: () => fail(401, NEED_TOKEN) },
  },
  {
    method: "fetchIssueTemplates",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.fetchIssueTemplates(998),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueTemplate",
    title: "returns the content of a template whose key has a space",
    call: (t) => t.fetchIssueTemplate(99, "Bug report"),
    expect: "ok",
  },
  {
    method: "fetchIssueTemplate",
    title: "passes through GitLab's 404 for an unknown template",
    call: (t) => t.fetchIssueTemplate(99, "Nope"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueTemplate",
    title: "answers 422 for a blank key",
    call: (t) => t.fetchIssueTemplate(99, "  "),
    expect: { status: 422 },
  },

  // -- GitLab: writes
  {
    method: "postIssueNote",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.postIssueNote(99, 3, "hi"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "postIssueNote",
    title: "rejects a blank comment with 422",
    call: (t) => t.postIssueNote(99, 3, "   "),
    expect: { status: 422, message: BLANK_COMMENT },
  },
  {
    method: "postIssueNote",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.postIssueNote(99, 999, "x"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "postIssueNote",
    title: "adds the note and returns the refreshed detail",
    call: (t) => t.postIssueNote(99, 3, "conformance note"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "replyToIssueNote",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.replyToIssueNote(99, 3, NO_THREAD, "hi"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "replyToIssueNote",
    title: "rejects a discussion id that is not 40 hex characters with 422",
    call: (t) => t.replyToIssueNote(99, 3, "not-a-discussion", "hi"),
    expect: { status: 422, message: /The discussion id must be 40 lowercase hex characters\./ },
  },
  {
    method: "replyToIssueNote",
    title: "rejects a blank reply with 422",
    call: (t) => t.replyToIssueNote(99, 3, NO_THREAD, "  "),
    expect: { status: 422, message: BLANK_COMMENT },
  },
  {
    method: "replyToIssueNote",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.replyToIssueNote(99, 999, NO_THREAD, "x"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "replyToIssueNote",
    title: "passes through GitLab's 404 for an unknown discussion",
    call: (t) => t.replyToIssueNote(99, 3, NO_THREAD, "x"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "replyToIssueNote",
    title: "adds the reply to the thread and returns the refreshed detail",
    call: async (t) => t.replyToIssueNote(99, 3, (await noteBy(t, "carol")).discussion_id, "conformance reply"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueNote",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueNote(99, 3, 1, "hi"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueNote",
    title: "rejects a blank text with 422",
    call: (t) => t.updateIssueNote(99, 3, 1, " "),
    expect: { status: 422, message: BLANK_COMMENT },
  },
  {
    method: "updateIssueNote",
    title: "passes through GitLab's 404 for an unknown note",
    call: (t) => t.updateIssueNote(99, 3, 987654, "x"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueNote",
    title: "passes through GitLab's 403 for another user's note",
    call: async (t) => t.updateIssueNote(99, 3, (await noteBy(t, "carol")).note_id, "mine now"),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "updateIssueNote",
    title: "saves the new text and returns the refreshed detail",
    call: async (t) => t.updateIssueNote(99, 3, (await noteBy(t, "alice", "conformance reply")).note_id, "conformance edited"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "deleteIssueNote",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.deleteIssueNote(99, 3, 1),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "deleteIssueNote",
    title: "passes through GitLab's 404 for an unknown note",
    call: (t) => t.deleteIssueNote(99, 3, 987654),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "deleteIssueNote",
    title: "passes through GitLab's 403 for another user's note",
    call: async (t) => t.deleteIssueNote(99, 3, (await noteBy(t, "carol")).note_id),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "deleteIssueNote",
    title: "deletes the note and returns the refreshed detail",
    call: async (t) => t.deleteIssueNote(99, 3, (await noteBy(t, "alice", "conformance edited")).note_id),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "toggleReaction",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.toggleReaction(99, 3, { kind: "issue" }, "rocket"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "toggleReaction",
    title: "rejects an emoji name GitLab cannot have with 422",
    call: (t) => t.toggleReaction(99, 3, { kind: "issue" }, "Not Valid"),
    expect: { status: 422, message: /The emoji name must be 1 to 64 lowercase letters, digits, "_", "\+" or "-"\./ },
  },
  {
    method: "toggleReaction",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.toggleReaction(99, 999, { kind: "issue" }, "rocket"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "toggleReaction",
    title: "shows GitLab's refusal of an unknown emoji as 422",
    call: (t) => t.toggleReaction(99, 3, { kind: "issue" }, "no_such_emoji"),
    expect: { status: 422, message: "no_such_emoji is not a valid emoji name" },
  },
  {
    method: "toggleReaction",
    title: "passes through GitLab's 404 for an unknown note",
    call: (t) => t.toggleReaction(99, 3, { kind: "note", note_id: 987654 }, "rocket"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "toggleReaction",
    title: "passes through GitLab's 404 for a note of another issue",
    call: async (t) => {
      const other = (await t.fetchIssueDetail(99, 2)).notes.find((n) => n.note_id !== null && !n.system);
      return t.toggleReaction(99, 3, { kind: "note", note_id: other?.note_id ?? 1 }, "rocket");
    },
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "toggleReaction",
    title: "adds the user's emoji to the issue and returns the refreshed detail",
    call: (t) => t.toggleReaction(99, 3, { kind: "issue" }, "rocket"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "toggleReaction",
    title: "takes the user's emoji off a note when it is there",
    call: async (t) => t.toggleReaction(99, 3, { kind: "note", note_id: (await noteBy(t, "carol")).note_id }, "thumbsup"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "toggleReaction",
    title: "takes the emoji off the issue again",
    call: (t) => t.toggleReaction(99, 3, { kind: "issue" }, "rocket"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueLabels",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueLabels(99, 3, ["x"], []),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueLabels",
    title: "requires at least one label with 422",
    call: (t) => t.updateIssueLabels(99, 3, [], []),
    expect: { status: 422, message: /Provide at least one label to add or remove\./ },
  },
  {
    method: "updateIssueLabels",
    title: "adds two labels of one scope and returns the refreshed detail",
    call: (t) => t.updateIssueLabels(99, 10, ["sprint::1126", "sprint::1226"], []),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueLabels",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueLabels(99, 999, ["x"], []),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueLabels",
    title: "adds and removes labels and returns the refreshed detail",
    call: (t) => t.updateIssueLabels(99, 10, ["backend", "frontend"], ["workflow::implementation"]),
    expect: "ok",
    local: serverWriteFlag(),
  },
  // -- GitLab: issue editors (the Node server and its hosts)
  {
    method: "fetchIssueEditState",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchIssueEditState(99, 3),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchIssueEditState",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.fetchIssueEditState(99, 999),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchIssueEditState",
    title: "returns the raw description, ids and updated_at",
    call: (t) => t.fetchIssueEditState(99, 3),
    expect: "ok",
  },
  {
    method: "fetchProjectMembers",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchProjectMembers(99, "ali"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchProjectMembers",
    title: "passes through GitLab's 403",
    call: (t) => t.fetchProjectMembers(104, ""),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "fetchProjectMembers",
    title: "searches the project's members",
    call: (t) => t.fetchProjectMembers(99, "ali"),
    expect: "ok",
  },
  {
    method: "fetchProjectMilestones",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchProjectMilestones(99),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchProjectMilestones",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.fetchProjectMilestones(998),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchProjectMilestones",
    title: "lists active milestones before closed ones",
    call: (t) => t.fetchProjectMilestones(99),
    expect: "ok",
  },
  {
    method: "fetchProjectMergeRequests",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchProjectMergeRequests(99, "dark"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchProjectMergeRequests",
    title: "passes through GitLab's 403",
    call: (t) => t.fetchProjectMergeRequests(104, ""),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "fetchProjectMergeRequests",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.fetchProjectMergeRequests(998, ""),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchProjectMergeRequests",
    title: "lists the open merge requests that match the text",
    call: (t) => t.fetchProjectMergeRequests(99, "dark"),
    expect: "ok",
  },
  {
    method: "fetchProjectMergeRequests",
    title: "finds a merge request by its iid",
    call: (t) => t.fetchProjectMergeRequests(99, "15"),
    expect: "ok",
  },
  {
    method: "fetchGroupEpics",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchGroupEpics(99, ""),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchGroupEpics",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.fetchGroupEpics(998, ""),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "fetchGroupEpics",
    title: "lists the open epics of the project's group",
    call: (t) => t.fetchGroupEpics(99, "plat"),
    expect: "ok",
  },
  {
    method: "fetchGroupEpics",
    title: "answers an empty, unavailable list for a project in a user namespace",
    call: (t) => t.fetchGroupEpics(103, ""),
    expect: "ok",
  },
  {
    method: "fetchMe",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchMe(),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchMe",
    title: "answers 401 when GitLab rejects the token",
    token: "bad-token",
    call: (t) => t.fetchMe(),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },
  {
    method: "fetchMe",
    title: "answers the current user",
    call: (t) => t.fetchMe(),
    expect: "ok",
  },
  {
    method: "fetchTodos",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.fetchTodos(),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "fetchTodos",
    title: "answers 401 when GitLab rejects the token",
    token: "bad-token",
    call: (t) => t.fetchTodos(),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },
  {
    method: "fetchTodos",
    title: "answers the pending to-dos",
    call: (t) => t.fetchTodos(),
    expect: "ok",
  },
  {
    method: "markTodoDone",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.markTodoDone(701),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "markTodoDone",
    title: "passes through GitLab's 403 for a token without the api scope",
    token: SERVER_TOKEN,
    call: (t) => t.markTodoDone(701),
    expect: { status: 403, message: "GitLab denied this action for your account." },
  },
  {
    method: "markTodoDone",
    title: "marks a to-do done",
    call: (t) => t.markTodoDone(701),
    expect: "ok",
  },
  {
    method: "previewIssueMarkdown",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.previewIssueMarkdown(99, "**x**"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "previewIssueMarkdown",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.previewIssueMarkdown(998, "x"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "previewIssueMarkdown",
    title: "renders the text in the project's context",
    call: (t) => t.previewIssueMarkdown(99, "**x** <b>"),
    expect: "ok",
  },
  {
    method: "updateIssueAssignees",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueAssignees(99, 3, [2]),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueAssignees",
    title: "rejects a repeated assignee with 422",
    call: (t) => t.updateIssueAssignees(99, 3, [2, 2]),
    expect: { status: 422, message: /Provide at most 100 different assignees\./ },
  },
  {
    method: "updateIssueAssignees",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueAssignees(99, 999, [2]),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueAssignees",
    title: "assigns and returns what GitLab kept (the mock keeps one, like GitLab Free)",
    call: (t) => t.updateIssueAssignees(99, 3, [3, 2]),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueAssignees",
    title: "unassigns with an empty list",
    call: (t) => t.updateIssueAssignees(99, 3, []),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueAssignees",
    title: "answers 409 with the current assignees when they are not those the editor opened with",
    call: (t) => t.updateIssueAssignees(99, 3, [2], [4]),
    expect: { status: 409, message: FIELD_CHANGED, conflict: { field: "assignees", current: [] } },
  },
  {
    method: "updateIssueAssignees",
    title: "assigns when the assignees are still those the editor opened with",
    call: (t) => t.updateIssueAssignees(99, 3, [2], []),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueMilestone",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueMilestone(99, 3, 5001),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueMilestone",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueMilestone(99, 999, 5001),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueMilestone",
    title: "sets the milestone",
    call: (t) => t.updateIssueMilestone(99, 3, 5001),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueMilestone",
    title: "clears the milestone",
    call: (t) => t.updateIssueMilestone(99, 3, null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueMilestone",
    title: "answers 409 with the current milestone when it is not the one the editor opened with",
    call: (t) => t.updateIssueMilestone(99, 3, 5001, 5002),
    expect: { status: 409, message: FIELD_CHANGED, conflict: { field: "milestone", current: null } },
  },
  {
    method: "updateIssueMilestone",
    title: "sets the milestone when it is still the one the editor opened with (none)",
    call: (t) => t.updateIssueMilestone(99, 3, 5001, null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueState",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueState(99, 3, "close"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueState",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueState(99, 999, "close"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueState",
    title: "closes the issue",
    call: (t) => t.updateIssueState(99, 3, "close"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueState",
    title: "reopens the issue",
    call: (t) => t.updateIssueState(99, 3, "reopen"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueDueDate",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueDueDate(99, 3, "2030-05-06"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueDueDate",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueDueDate(99, 999, "2030-05-06"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueDueDate",
    title: "sets the due date",
    call: (t) => t.updateIssueDueDate(99, 3, "2030-05-06"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueDueDate",
    title: "clears the due date",
    call: (t) => t.updateIssueDueDate(99, 3, null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueDueDate",
    title: "answers 409 with the current due date when it is not the one the editor opened with",
    call: (t) => t.updateIssueDueDate(99, 3, "2031-01-01", "2030-05-06"),
    expect: { status: 409, message: FIELD_CHANGED, conflict: { field: "due_date", current: null } },
  },
  {
    method: "updateIssueDueDate",
    title: "sets the due date when it is still the one the editor opened with (none)",
    call: (t) => t.updateIssueDueDate(99, 3, "2031-01-01", null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueTitle",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueTitle(99, 3, "Renamed"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueTitle",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueTitle(99, 999, "Renamed"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueTitle",
    title: "answers 422 for an empty title",
    call: (t) => t.updateIssueTitle(99, 3, "   "),
    expect: { status: 422 },
  },
  {
    method: "updateIssueTitle",
    title: "answers 422 for a title over 255 characters",
    call: (t) => t.updateIssueTitle(99, 3, "x".repeat(256)),
    expect: { status: 422 },
  },
  {
    method: "updateIssueTitle",
    title: "renames the issue",
    call: (t) => t.updateIssueTitle(99, 3, "Renamed"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueTitle",
    title: "answers 409 with the current title when it is not the one the editor opened with",
    call: (t) => t.updateIssueTitle(99, 3, "Mine", "Old title"),
    expect: { status: 409, message: FIELD_CHANGED, conflict: { field: "title", current: "Renamed" } },
  },
  {
    method: "updateIssueTitle",
    title: "answers 422 for an expected title that is empty",
    call: (t) => t.updateIssueTitle(99, 3, "Mine", "  "),
    expect: { status: 422 },
  },
  {
    method: "updateIssueTitle",
    title: "renames when the title is still the one the editor opened with",
    call: (t) => t.updateIssueTitle(99, 3, "Renamed again", "Renamed"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueWeight",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueWeight(99, 3, 3),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueWeight",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueWeight(99, 999, 3),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueWeight",
    title: "sets the weight",
    call: (t) => t.updateIssueWeight(99, 3, 3),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueWeight",
    title: "clears the weight",
    call: (t) => t.updateIssueWeight(99, 3, null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "updateIssueWeight",
    title: "answers 409 with the current weight when it is not the one the editor opened with",
    call: (t) => t.updateIssueWeight(99, 3, 8, 3),
    expect: { status: 409, message: FIELD_CHANGED, conflict: { field: "weight", current: null } },
  },
  {
    method: "updateIssueWeight",
    title: "sets the weight when it is still the one the editor opened with (none)",
    call: (t) => t.updateIssueWeight(99, 3, 8, null),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "addIssueLink",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.addIssueLink(99, 3, 99, 4, "relates_to"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "addIssueLink",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.addIssueLink(99, 999, 99, 4, "relates_to"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "addIssueLink",
    title: "links two issues",
    call: (t) => t.addIssueLink(99, 3, 99, 4, "blocks"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "removeIssueLink",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.removeIssueLink(99, 3, 1),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "removeIssueLink",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.removeIssueLink(99, 999, 1),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "removeIssueLink",
    title: "removes the link by its link id",
    call: async (t) => {
      const { linked_items: links } = await t.fetchIssueDetail(99, 3);
      const link = links?.find((l) => l.iid === 4);
      if (link === undefined) throw new Error("the link was not added");
      return t.removeIssueLink(99, 3, link.issue_link_id);
    },
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "addChildItem",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.addChildItem(99, 3, 8),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "addChildItem",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.addChildItem(99, 999, 8),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "addChildItem",
    title: "adds an existing issue as a child",
    call: (t) => t.addChildItem(99, 3, 8),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "removeChildItem",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.removeChildItem(99, 3, 8),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "removeChildItem",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.removeChildItem(99, 999, 8),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "removeChildItem",
    title: "removes a child",
    call: (t) => t.removeChildItem(99, 3, 8),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "createChildTask",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.createChildTask(99, 3, "Conformance task"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "createChildTask",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.createChildTask(99, 999, "Conformance task"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "createChildTask",
    title: "creates a task under the issue",
    call: (t) => t.createChildTask(99, 3, "Conformance task"),
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "createIssue",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.createIssue(99, NEW_ISSUE),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "createIssue",
    title: "answers 422 for a blank title",
    call: (t) => t.createIssue(99, { ...NEW_ISSUE, title: "   " }),
    expect: { status: 422 },
  },
  {
    method: "createIssue",
    title: "answers 422 for a title over 255 characters",
    call: (t) => t.createIssue(99, { ...NEW_ISSUE, title: "x".repeat(256) }),
    expect: { status: 422 },
  },
  {
    method: "createIssue",
    title: "shows GitLab's refusal as a 422 with its message",
    call: (t) => t.createIssue(99, { ...NEW_ISSUE, milestone_id: 987654 }),
    expect: { status: 422, message: "Milestone is not a valid milestone" },
  },
  {
    method: "createIssue",
    title: "passes through GitLab's 404 for an unknown project",
    call: (t) => t.createIssue(998, NEW_ISSUE),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "createIssue",
    title: "creates the issue",
    call: (t) => t.createIssue(99, NEW_ISSUE),
    expect: "ok",
  },
  {
    method: "updateIssueDescription",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.updateIssueDescription(99, 3, "x", "2025-01-01T00:00:00.000Z"),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "updateIssueDescription",
    title: "passes through GitLab's 404 for an unknown issue",
    call: (t) => t.updateIssueDescription(99, 999, "x", "2025-01-01T00:00:00.000Z"),
    expect: { status: 404, message: NOT_FOUND_GITLAB },
  },
  {
    method: "updateIssueDescription",
    title: "answers 409 when the issue changed since it was loaded",
    call: (t) => t.updateIssueDescription(99, 3, "stale edit", "2000-01-01T00:00:00.000Z"),
    expect: { status: 409, message: STALE_ISSUE },
  },
  {
    method: "updateIssueDescription",
    title: "saves the description and returns the refreshed detail",
    call: async (t) => {
      const { updated_at: loadedAt } = await t.fetchIssueEditState(99, 3);
      return t.updateIssueDescription(99, 3, "conformance **description**", loadedAt);
    },
    expect: "ok",
    local: serverWriteFlag(),
  },
  {
    method: "fetchIssueEditState",
    title: "shows the edits just made",
    call: (t) => t.fetchIssueEditState(99, 3),
    expect: "ok",
  },
  {
    method: "syncProject",
    title: "answers 401 without a user token",
    token: null,
    call: (t) => t.syncProject(99),
    expect: { status: 401, message: NEED_TOKEN },
  },
  {
    method: "syncProject",
    title: "answers 404 for a project Insights does not track",
    call: (t) => t.syncProject(103),
    expect: { status: 404, message: "Project is not tracked by Insights for GitLab." },
  },
  {
    method: "syncProject",
    title: "passes through GitLab's 401 for a rejected token",
    token: "bad-token",
    call: (t) => t.syncProject(99),
    expect: { status: 401, message: "GitLab rejected the access token." },
  },
  {
    method: "syncProject",
    title: "re-syncs the project after the writes",
    call: (t) => t.syncProject(99),
    expect: "ok",
  },

  // -- the state everything above left behind
  {
    method: "fetchDashboard",
    title: "shows the rule edits and the GitLab writes",
    call: (t) => t.fetchDashboard(),
    expect: "ok",
  },
  { method: "fetchRules", title: "lists the rule sets left after the edits", auth: "anon", call: (t) => t.fetchRules(), expect: "ok" },
  { method: "fetchSyncSchedulerStatus", title: "is unchanged by the other calls", call: (t) => t.fetchSyncSchedulerStatus(), expect: "ok" },
];

/** Local answers what the server does, except that issue details always carry `server_write_enabled: true`. */
function serverWriteFlag(): NonNullable<Case["local"]> {
  return {
    reason: "A Local profile can always write with the profile's own token, so server_write_enabled is true; the server reports whether it has a default user token (not configured here).",
    expected: (server) =>
      server.ok ? ok({ ...(server.value as Record<string, unknown>), server_write_enabled: true }) : server,
  };
}

function matches(actual: string, wanted: string | RegExp): boolean {
  return typeof wanted === "string" ? actual === wanted : wanted.test(actual);
}

async function ensureAuth(target: Target, auth: "admin" | "anon"): Promise<void> {
  const { authenticated: isAdmin } = await target.transport.fetchAdminStatus();
  if (auth === "admin" && !isAdmin) await target.transport.adminLogin(ADMIN_PASSWORD);
  if (auth === "anon" && isAdmin) await target.transport.adminLogout();
}

async function runOn(target: Target, testCase: Case): Promise<Outcome> {
  await ensureAuth(target, testCase.auth ?? "admin");
  currentToken = testCase.token === undefined ? USER_TOKEN : testCase.token;
  const gitlab = target.mock.url;
  return capture(
    () => testCase.call(target.transport),
    (text) => text.replaceAll(gitlab, "<gitlab>").replaceAll(target.dir, "<data>"),
  );
}

describe("transport conformance", () => {
  describe("coverage", () => {
    const proto = (ctor: { prototype: object }): string[] =>
      Object.getOwnPropertyNames(ctor.prototype).filter((name) => name !== "constructor");
    const NOT_OPERATIONS = new Set(["request", "dispose", "subscribeHostEvents"]);

    it("has a case for every InsightsTransport method of both implementations", () => {
      const covered = new Set(CASES.map((c) => c.method));
      const declared = Object.keys(METHODS);
      for (const implementation of [proto(HttpTransport), proto(VsCodeBridgeTransport)]) {
        const operations = implementation.filter((name) => !NOT_OPERATIONS.has(name));
        expect(operations.sort()).toEqual([...declared].sort());
      }
      expect([...covered].sort()).toEqual([...declared].sort());
    });

    it("has a success case and an error case for every method that can fail", () => {
      for (const method of Object.keys(METHODS) as Method[]) {
        const own = CASES.filter((c) => c.method === method);
        expect(own.some((c) => c.expect === "ok"), `${method}: success case`).toBe(true);
        if (!NO_ERROR_PATH.has(method)) {
          expect(own.some((c) => c.expect !== "ok"), `${method}: error case`).toBe(true);
        }
      }
    });

    it("gives every Local difference a reason", () => {
      for (const c of CASES.filter((candidate) => candidate.local !== undefined)) {
        expect(c.local?.reason.length, `${c.method}: ${c.title}`).toBeGreaterThan(20);
      }
    });
  });

  // One flat list, in CASES order: write cases leave all three targets in the same state for the next case.
  it.each(CASES.map((c) => [`${c.method}: ${c.title}`, c] as const))("%s", async (_name, testCase) => {
    const outcomes = {} as Record<Label, Outcome>;
    for (const target of targets) outcomes[target.label] = await runOn(target, testCase);
    const { http, local, remote } = outcomes;

    if (testCase.expect === "ok") {
      expect(http, "the case must succeed on the server").toMatchObject({ ok: true });
    } else {
      const { status, message } = testCase.expect;
      expect(http, "the case must fail on the server").toMatchObject({ ok: false, status });
      if (message !== undefined && !http.ok) expect(matches(http.message, message), `message: ${http.message}`).toBe(true);
      if (testCase.expect.conflict !== undefined) {
        expect(http.ok ? undefined : http.conflict, "the conflict on the server").toEqual(testCase.expect.conflict);
      }
    }

    expect(remote, "remote vs http").toEqual(http);
    if (testCase.local === undefined) expect(local, "local vs http").toEqual(http);
    else expectLocalOutcome(local, testCase.local.expected(http));
  });

  describe("host events", () => {
    it("are delivered by the bridge transports only", () => {
      const [http, local, remote] = targets;
      expect(http?.transport.subscribeHostEvents, "HttpTransport has no host events (known difference)").toBeUndefined();
      const event: InsightsHostEvent = { type: "sync", state: "completed", message: "done" };
      for (const target of [local, remote]) {
        const received: InsightsHostEvent[] = [];
        const unsubscribe = target?.transport.subscribeHostEvents?.((e) => received.push(e));
        expect(unsubscribe, `${target?.label} subscribes`).toBeTypeOf("function");
        target?.push?.(event);
        unsubscribe?.();
        target?.push?.({ type: "theme", mode: "dark" });
        expect(received, target?.label).toEqual([event]);
      }
    });
  });
});

/**
 * Local's outcome must equal `expected`; asymmetric matchers (`expect.objectContaining`,
 * `expect.stringMatching`) stand in for values that only need a shape.
 */
function expectLocalOutcome(actual: Outcome, expected: unknown): void {
  expect(actual, "local, intentionally different from http").toEqual(expected);
}
