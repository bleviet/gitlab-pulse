/**
 * Deterministic in-memory GitLab dataset for the contract suite.
 *
 * Every timestamp is `anchor - N days - 12 h`, so day-granular metrics
 * (`age_days`, `days_in_stage`, staleness) come out stable
 * as long as a run finishes within 12 hours of building the dataset.
 */

import { createHash } from "node:crypto";

export const SERVER_TOKEN = "server-token";
export const USER_TOKEN = "user-token";
export const OTHER_USER_TOKEN = "other-user-token";
export const DEFAULT_USER_TOKEN = "default-user-token";

export const TRACKED_PROJECTS = [99, 101] as const;
export const UNTRACKED_PROJECT = 103;
export const FORBIDDEN_PROJECT = 104;
export const BROKEN_PROJECT = 105;
/** The group of the tracked projects, which owns the mock's epics. */
export const GROUP_ID = 7;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface MockUser {
  id: number;
  username: string;
  name: string;
  /** Relative avatar paths exercise the `gitlab_url` prefixing of the clients. */
  avatarPath: string | null;
}

/** An emoji `username` awarded; GraphQL `awardEmoji` serves it. */
export interface MockAward {
  name: string;
  username: string;
}

export interface MockNote {
  id: number;
  /** The thread: 40 lowercase hex characters, as GitLab's discussion ids. */
  discussionId: string;
  body: string;
  bodyHtml: string;
  system: boolean;
  internal: boolean;
  createdAt: string;
  authorUsername: string;
  awards: MockAward[];
}

/** A resource event: GitLab records label, milestone and state changes outside the notes. */
export type MockEvent = { id: number; createdAt: string; username: string } & (
  | { kind: "label"; action: "add" | "remove"; labelName: string }
  | { kind: "milestone"; action: "add" | "remove"; milestoneId: number }
  | { kind: "state"; state: "closed" | "reopened"; mergeRequestIid?: number }
);

/** A merge request in an issue's Development section; the GraphQL development widget serves it. */
export interface MockMergeRequest {
  iid: number;
  title: string;
  state: "opened" | "closed" | "merged" | "locked";
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  /** GraphQL `headPipeline.status` (uppercase); null for a merge request without a pipeline. */
  pipelineStatus: string | null;
  /** The author the project merge request list names; absent: none. */
  authorUsername?: string;
  /** Served by the global merge request list for `scope=assigned_to_me`. */
  assigneeUsername?: string;
  /** Served by the global merge request list for `reviewer_id`. */
  reviewerUsernames?: string[];
  /** Iids of the issues of the project it relates to, served by `related_issues`. */
  relatedIssueIids?: number[];
}

export interface MockDevelopment {
  closingMergeRequests: MockMergeRequest[];
  /** May repeat a closing merge request, as GitLab can. */
  relatedMergeRequests: MockMergeRequest[];
  relatedBranches: string[];
}

export interface MockIssue {
  id: number;
  iid: number;
  projectId: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: string[];
  assigneeUsername: string | null;
  milestoneId: number | null;
  dueDate: string | null;
  /** Paid tiers only: when undefined, the REST issue has no `weight` key, as on GitLab Free. */
  weight?: number | null;
  confidential: boolean;
  authorUsername: string;
  workItemType: string;
  parentIid: number | null;
  childIids: number[];
  notes: MockNote[];
  awards: MockAward[];
  /** Served by the three `resource_*_events` APIs, in the order given. */
  events: MockEvent[];
  /** Forces `notes.pageInfo.hasPreviousPage` in the detail query. */
  notesTruncated: boolean;
  /** Served by the development widget. */
  development: MockDevelopment;
  /** Issues linked to this one, served by the issue links API. */
  links: { id: number; projectId: number; iid: number; linkType: "relates_to" | "blocks" | "is_blocked_by" }[];
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export interface MockMilestone {
  id: number;
  iid: number;
  title: string;
  description: string | null;
  state: "active" | "closed";
  dueDate: string | null;
  startDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MockLabel {
  id: number;
  name: string;
  color: string;
  textColor: string;
  description: string | null;
}

/** An issue description template of the project repository, served by the templates API. */
export interface MockIssueTemplate {
  key: string;
  name: string;
  content: string;
}

export interface MockUpload {
  secret: string;
  filename: string;
  content: Buffer;
  contentType: string;
}

/** A to-do item of `username`; the todos API serves the pending ones and `mark_as_done` closes one. */
export interface MockTodo {
  id: number;
  username: string;
  state: "pending" | "done";
  actionName: string;
  targetType: "Issue" | "MergeRequest";
  projectId: number;
  targetIid: number;
  authorUsername: string;
  createdAt: string;
}

/** A group epic; the group epics API serves the open ones to a licensed GitLab. */
export interface MockEpic {
  groupId: number;
  iid: number;
  title: string;
  state: "opened" | "closed";
}

export interface MockProject {
  id: number;
  path: string;
  name: string;
  /** What the REST project's `namespace` says: only a group can have epics. */
  namespace: { id: number; kind: "group" | "user" };
  /** GitLab caps `per_page`; a small cap makes both clients paginate. */
  maxPerPage: number;
  /** Every REST and GraphQL request for the project fails with this status. */
  failStatus: number | null;
  /** Token that may read the project; others get 404 like a private project. */
  onlyUsers: string[] | null;
  issues: MockIssue[];
  /** Served by the merge request list API, for the `!` suggestions. */
  mergeRequests: MockMergeRequest[];
  milestones: MockMilestone[];
  labels: MockLabel[];
  issueTemplates: MockIssueTemplate[];
  uploads: MockUpload[];
}

export interface MockDataset {
  anchor: number;
  users: MockUser[];
  projects: MockProject[];
  epics: MockEpic[];
  todos: MockTodo[];
  /** Token to username. */
  tokens: Map<string, string>;
  /** Token to the scopes `GET /personal_access_tokens/self` reports; a token without an entry gets 404. */
  tokenScopes: Map<string, string[]>;
}

export const SECRETS = {
  png: "0123456789abcdef0123456789abcdef",
  svg: "11111111111111111111111111111111",
  jpeg: "22222222222222222222222222222222",
  gif: "33333333333333333333333333333333",
  webp: "44444444444444444444444444444444",
  spoof: "55555555555555555555555555555555",
} as const;

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF-fixture")]);
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x1a, 0, 0, 0]),
  Buffer.from("WEBPVP8 fixture"),
]);
const SVG_TEXT =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- fixture -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#f00"/></svg>\n';

const toIso = (ms: number): string => new Date(ms).toISOString();
const toDate = (ms: number): string => toIso(ms).slice(0, 10);

interface IssueSpec {
  iid: number;
  title: string;
  labels: string[];
  createdDaysAgo: number;
  updatedDaysAgo: number;
  closedDaysAgo?: number;
  assignee?: string;
  milestoneId?: number;
  dueDate?: string;
  weight?: number | null;
  confidential?: boolean;
  description?: string;
  author?: string;
  workItemType?: string;
  parentIid?: number;
  notes?: Omit<MockNote, "id">[];
  awards?: MockAward[];
  events?: DistributiveOmit<MockEvent, "id">[];
  notesTruncated?: boolean;
  development?: Partial<MockDevelopment>;
  links?: Omit<MockIssue["links"][number], "id">[];
}

/** Builds the dataset. `anchor` is rounded to the second. */
export function buildDataset(anchorMs: number = Date.now()): MockDataset {
  const anchor = Math.floor(anchorMs / 1000) * 1000;
  const ago = (days: number): number => anchor - days * DAY - 12 * HOUR;
  const at = (days: number): string => toIso(ago(days));

  const users: MockUser[] = [
    { id: 1, username: "ci-bot", name: "CI Bot", avatarPath: null },
    { id: 2, username: "alice", name: "Alice Example", avatarPath: "/uploads/-/system/user/avatar/2/alice.png" },
    { id: 3, username: "bob", name: "Bob Example", avatarPath: null },
    { id: 4, username: "carol", name: "Carol Example", avatarPath: "/uploads/-/system/user/avatar/4/carol.png" },
    { id: 5, username: "svc-user", name: "Service User", avatarPath: null },
  ];
  const tokens = new Map<string, string>([
    [SERVER_TOKEN, "ci-bot"],
    [USER_TOKEN, "alice"],
    [OTHER_USER_TOKEN, "bob"],
    [DEFAULT_USER_TOKEN, "svc-user"],
  ]);
  const tokenScopes = new Map<string, string[]>([
    [SERVER_TOKEN, ["read_api"]],
    [USER_TOKEN, ["api", "read_user"]],
    [DEFAULT_USER_TOKEN, ["api"]],
  ]);

  let noteId = 1000;
  let eventId = 5000;
  const event = (
    daysAgo: number,
    username: string,
    detail: DistributiveOmit<MockEvent, "id" | "createdAt" | "username">,
  ): DistributiveOmit<MockEvent, "id"> => ({
    createdAt: at(daysAgo).replace(/\.\d{3}Z$/, "Z"),
    username,
    ...detail,
  });
  let discussionSeq = 0;
  const note = (
    daysAgo: number,
    authorUsername: string,
    body: string,
    flags: { system?: boolean; internal?: boolean; awards?: MockAward[] } = {},
  ): Omit<MockNote, "id"> => ({
    discussionId: createHash("sha1").update(`mock-discussion-${discussionSeq++}`).digest("hex"),
    body,
    bodyHtml: `<p>${body}</p>`,
    system: flags.system ?? false,
    internal: flags.internal ?? false,
    createdAt: at(daysAgo).replace(/\.\d{3}Z$/, "Z"),
    authorUsername,
    awards: flags.awards ?? [],
  });

  const mergeRequest = (
    iid: number,
    title: string,
    state: MockMergeRequest["state"],
    sourceBranch: string,
    pipelineStatus: string | null,
    draft = false,
  ): MockMergeRequest => ({ iid, title, state, draft, sourceBranch, targetBranch: "main", pipelineStatus });

  const makeIssues = (projectId: number, specs: IssueSpec[]): MockIssue[] =>
    specs.map((spec) => {
      const closed = spec.closedDaysAgo !== undefined;
      const parentIid = spec.parentIid ?? null;
      return {
        id: projectId * 1000 + spec.iid,
        iid: spec.iid,
        projectId,
        title: spec.title,
        description: spec.description ?? null,
        state: closed ? "closed" : "opened",
        createdAt: at(spec.createdDaysAgo),
        updatedAt: at(spec.updatedDaysAgo),
        closedAt: closed ? at(spec.closedDaysAgo ?? 0) : null,
        labels: spec.labels,
        assigneeUsername: spec.assignee ?? null,
        milestoneId: spec.milestoneId ?? null,
        dueDate: spec.dueDate ?? null,
        ...(spec.weight === undefined ? {} : { weight: spec.weight }),
        confidential: spec.confidential ?? false,
        authorUsername: spec.author ?? "alice",
        workItemType: spec.workItemType ?? "Issue",
        parentIid,
        childIids: [],
        notes: (spec.notes ?? []).map((n) => ({ ...n, id: noteId++ })),
        awards: spec.awards ?? [],
        events: (spec.events ?? []).map((e) => ({ ...e, id: eventId++ }) as MockEvent),
        notesTruncated: spec.notesTruncated ?? false,
        development: { closingMergeRequests: [], relatedMergeRequests: [], relatedBranches: [], ...spec.development },
        links: (spec.links ?? []).map((link, index) => ({
          ...link,
          id: (projectId * 1000 + spec.iid) * 100 + index,
        })),
      };
    });

  /** Derives each parent's children from the children's `parentIid`. */
  const linkChildren = (issues: MockIssue[]): MockIssue[] => {
    for (const issue of issues) {
      if (issue.parentIid === null) continue;
      issues.find((candidate) => candidate.iid === issue.parentIid)?.childIids.push(issue.iid);
    }
    return issues;
  };

  const labelDef = (id: number, name: string, color: string, textColor = "#FFFFFF"): MockLabel => ({
    id,
    name,
    color,
    textColor,
    description: null,
  });

  // ---- Project 99: acme/web (paginates in pages of 5) ----------------------
  const webIssues = linkChildren(
    makeIssues(99, [
      {
        iid: 1,
        title: "Epic: Redesign checkout",
        labels: ["type::epic", "project::A", "workflow::implementation", "priority::1"],
        createdDaysAgo: 60,
        updatedDaysAgo: 2,
        assignee: "alice",
        milestoneId: 5001,
        description: "Umbrella for the **checkout** redesign.",
      },
      {
        iid: 2,
        title: "Fix crash on login",
        labels: ["type::bug", "impact::high", "priority::1", "workflow::implementation", "project::A"],
        createdDaysAgo: 40,
        updatedDaysAgo: 1,
        assignee: "bob",
        milestoneId: 5001,
        parentIid: 1,
        workItemType: "Task",
        links: [
          { projectId: 99, iid: 4, linkType: "is_blocked_by" },
          { projectId: 99, iid: 5, linkType: "relates_to" },
        ],
        notes: [
          note(30, "alice", "Reproduced on staging."),
          note(29, "bob", "Internal: customer escalation, do not share.", { internal: true }),
          note(28, "ci-bot", "added ~type::bug label", { system: true }),
        ],
        events: [
          event(39, "alice", { kind: "label", action: "add", labelName: "type::bug" }),
          event(39, "alice", { kind: "label", action: "add", labelName: "priority::1" }),
          event(39, "alice", { kind: "label", action: "remove", labelName: "frontend" }),
          event(38, "alice", { kind: "milestone", action: "add", milestoneId: 5001 }),
          event(25, "bob", { kind: "state", state: "closed", mergeRequestIid: 12 }),
          event(24, "bob", { kind: "state", state: "reopened" }),
        ],
        development: {
          closingMergeRequests: [mergeRequest(12, "Fix the login crash", "merged", "2-fix-crash-login", "SUCCESS")],
          relatedMergeRequests: [
            mergeRequest(12, "Fix the login crash", "merged", "2-fix-crash-login", "SUCCESS"),
            mergeRequest(15, "Draft: harden the session store", "opened", "session-hardening", null, true),
          ],
          relatedBranches: ["2-login-experiment"],
        },
      },
      {
        iid: 3,
        title: "Add dark mode",
        labels: ["type::feature", "impact::medium", "priority::2", "workflow::review", "project::A", "frontend"],
        createdDaysAgo: 35,
        updatedDaysAgo: 3,
        assignee: "alice",
        milestoneId: 5001,
        weight: null,
        parentIid: 1,
        workItemType: "Task",
        description: "See ![diagram](/uploads/0123456789abcdef0123456789abcdef/screen.png).",
        awards: [
          { name: "thumbsup", username: "bob" },
          { name: "heart", username: "carol" },
          { name: "thumbsup", username: "carol" },
        ],
        notes: [
          note(20, "carol", "Mockups are ready.", {
            awards: [
              { name: "tada", username: "bob" },
              { name: "thumbsup", username: "alice" },
            ],
          }),
          note(10, "alice", "Looks good to me."),
        ],
      },
      {
        iid: 4,
        title: "Refactor auth module",
        labels: ["type::task", "impact::low", "priority::3", "project::B", "workflow::architecture"],
        createdDaysAgo: 33,
        updatedDaysAgo: 5,
        milestoneId: 5001,
        parentIid: 1,
        workItemType: "Task",
      },
      {
        iid: 5,
        title: "Error handling on upload",
        labels: ["type::bug", "impact::critical", "priority::1", "workflow::test", "project::B"],
        createdDaysAgo: 50,
        updatedDaysAgo: 8,
        closedDaysAgo: 8,
        assignee: "carol",
        milestoneId: 5002,
      },
      {
        iid: 6,
        title: "Update dependencies",
        labels: ["type::task", "project::B", "workflow::done"],
        createdDaysAgo: 45,
        updatedDaysAgo: 20,
        closedDaysAgo: 20,
        assignee: "bob",
        milestoneId: 5002,
      },
      {
        iid: 7,
        title: "Stale old feature request",
        labels: ["type::feature", "project::A"],
        createdDaysAgo: 120,
        updatedDaysAgo: 100,
      },
      { iid: 8, title: "Investigate flaky test", labels: [], createdDaysAgo: 10, updatedDaysAgo: 4, workItemType: "Task" },
      {
        iid: 9,
        title: "Confidential: security audit",
        labels: ["type::task", "project::A"],
        createdDaysAgo: 15,
        updatedDaysAgo: 2,
        assignee: "alice",
        confidential: true,
        description: "Findings are private.",
        notes: [note(5, "alice", "Draft report attached.")],
      },
      {
        iid: 10,
        title: "Clean up CSS",
        labels: ["type::task", "workflow::implementation", "frontend", "project::A"],
        createdDaysAgo: 8,
        updatedDaysAgo: 1,
        assignee: "carol",
      },
      {
        iid: 11,
        title: "Feature: export CSV",
        labels: ["type::feature", "priority::2", "project::B"],
        createdDaysAgo: 25,
        updatedDaysAgo: 12,
        assignee: "carol",
        milestoneId: 5001,
      },
      {
        iid: 12,
        title: "Crash report from iOS",
        labels: ["type::bug", "impact::high", "project::A", "workflow::review"],
        createdDaysAgo: 20,
        updatedDaysAgo: 6,
        assignee: "bob",
        notesTruncated: true,
        notes: [note(6, "bob", "Waiting on a device to reproduce.")],
      },
      {
        iid: 13,
        title: "Docs: add onboarding guide",
        labels: ["priority::3", "project::A"],
        createdDaysAgo: 14,
        updatedDaysAgo: 14,
        assignee: "carol",
      },
      {
        iid: 14,
        title: "Epic: Platform migration",
        labels: ["type::epic", "project::B"],
        createdDaysAgo: 90,
        updatedDaysAgo: 30,
        assignee: "alice",
      },
    ]),
  );

  const web: MockProject = {
    id: 99,
    path: "acme/web",
    name: "Web",
    namespace: { id: GROUP_ID, kind: "group" },
    maxPerPage: 5,
    failStatus: null,
    onlyUsers: null,
    issues: webIssues,
    mergeRequests: [
      mergeRequest(12, "Fix the login crash", "merged", "2-fix-crash-login", "SUCCESS"),
      {
        ...mergeRequest(15, "Draft: harden the session store", "opened", "session-hardening", null, true),
        authorUsername: "bob",
        assigneeUsername: "alice",
        relatedIssueIids: [2, 4],
      },
      {
        ...mergeRequest(16, "Add dark mode toggle", "opened", "dark-mode", "SUCCESS"),
        authorUsername: "carol",
        assigneeUsername: "alice",
        relatedIssueIids: [2],
      },
      {
        ...mergeRequest(17, "Refactor the auth module", "opened", "refactor-auth", "RUNNING"),
        authorUsername: "carol",
        reviewerUsernames: ["alice", "bob"],
      },
    ],
    milestones: [
      {
        id: 5001,
        iid: 1,
        title: "v1.0",
        description: "First release",
        state: "active",
        dueDate: toDate(anchor + 20 * DAY),
        startDate: toDate(anchor - 30 * DAY),
        createdAt: at(70),
        updatedAt: at(3),
      },
      {
        id: 5002,
        iid: 2,
        title: "v0.9",
        description: null,
        state: "closed",
        dueDate: toDate(anchor - 10 * DAY),
        startDate: toDate(anchor - 60 * DAY),
        createdAt: at(80),
        updatedAt: at(9),
      },
    ],
    labels: [
      labelDef(9001, "type::bug", "#d9534f"),
      labelDef(9002, "type::feature", "#5cb85c"),
      labelDef(9003, "type::task", "#428bca"),
      labelDef(9004, "type::epic", "#8e44ad"),
      labelDef(9005, "impact::critical", "#a94442"),
      labelDef(9006, "impact::high", "#e67e22"),
      labelDef(9007, "impact::medium", "#f1c40f", "#333333"),
      labelDef(9008, "impact::low", "#2ecc71"),
      labelDef(9009, "priority::1", "#c0392b"),
      labelDef(9010, "priority::2", "#d35400"),
      labelDef(9011, "priority::3", "#27ae60"),
      labelDef(9012, "workflow::implementation", "#1abc9c"),
      labelDef(9013, "workflow::review", "#3498db"),
      labelDef(9014, "workflow::test", "#9b59b6"),
      labelDef(9015, "workflow::architecture", "#34495e"),
      labelDef(9016, "workflow::done", "#7f8c8d"),
      labelDef(9017, "project::A", "#16a085"),
      labelDef(9018, "project::B", "#2980b9"),
      labelDef(9019, "frontend", "#ecf0f1", "#333333"),
    ],
    issueTemplates: [
      { key: "Bug report", name: "Bug report", content: "## Summary\n\n## Steps to reproduce\n" },
      { key: "Default", name: "Default", content: "## Description\n\nDescribe the issue." },
    ],
    uploads: [
      { secret: SECRETS.png, filename: "screen.png", content: PNG_BYTES, contentType: "application/octet-stream" },
      { secret: SECRETS.png, filename: "my pic.png", content: PNG_BYTES, contentType: "application/octet-stream" },
      { secret: SECRETS.png, filename: "typed.png", content: PNG_BYTES, contentType: "image/png" },
      { secret: SECRETS.svg, filename: "diagram.svg", content: Buffer.from(SVG_TEXT), contentType: "text/plain" },
      {
        secret: SECRETS.svg,
        filename: "plain.svg",
        content: Buffer.from(SVG_TEXT),
        contentType: "application/octet-stream",
      },
      { secret: SECRETS.jpeg, filename: "photo.jpg", content: JPEG_BYTES, contentType: "application/octet-stream" },
      { secret: SECRETS.gif, filename: "anim.gif", content: GIF_BYTES, contentType: "application/octet-stream" },
      { secret: SECRETS.webp, filename: "pic.webp", content: WEBP_BYTES, contentType: "application/octet-stream" },
      // Spoofed names: the extension lies about the content.
      { secret: SECRETS.spoof, filename: "actually-jpeg.png", content: JPEG_BYTES, contentType: "application/octet-stream" },
      { secret: SECRETS.spoof, filename: "actually-png.svg", content: PNG_BYTES, contentType: "application/octet-stream" },
      {
        secret: SECRETS.spoof,
        filename: "script.svg",
        content: Buffer.from("<html><script>alert(1)</script></html>"),
        contentType: "application/octet-stream",
      },
      {
        secret: SECRETS.spoof,
        filename: "notes.png",
        content: Buffer.from("just some text"),
        contentType: "application/octet-stream",
      },
      {
        secret: SECRETS.spoof,
        filename: "page.png",
        content: Buffer.from("<html></html>"),
        contentType: "text/html",
      },
      {
        secret: SECRETS.spoof,
        filename: "notes.txt",
        content: Buffer.from("plain notes"),
        contentType: "text/plain",
      },
    ],
  };

  // ---- Project 101: acme/api ------------------------------------------------
  const apiIssues = linkChildren(
    makeIssues(101, [
      {
        iid: 1,
        title: "Epic: Public API v2",
        labels: ["type::epic", "project::B", "priority::1", "workflow::implementation"],
        createdDaysAgo: 70,
        updatedDaysAgo: 2,
        assignee: "alice",
        milestoneId: 6001,
      },
      {
        iid: 2,
        title: "Add pagination to the list endpoint",
        labels: ["type::feature", "priority::2", "workflow::implementation", "project::B"],
        createdDaysAgo: 30,
        updatedDaysAgo: 3,
        assignee: "bob",
        milestoneId: 6001,
        parentIid: 1,
        workItemType: "Task",
      },
      {
        iid: 3,
        title: "Fix error in token refresh",
        labels: ["type::bug", "impact::critical", "priority::1", "workflow::test", "project::A"],
        createdDaysAgo: 28,
        updatedDaysAgo: 2,
        assignee: "carol",
        milestoneId: 6001,
        parentIid: 1,
        workItemType: "Task",
      },
      {
        iid: 4,
        title: "Update OpenAPI schema",
        labels: ["type::task", "workflow::done", "project::B"],
        createdDaysAgo: 40,
        updatedDaysAgo: 15,
        closedDaysAgo: 15,
        assignee: "alice",
      },
      {
        iid: 5,
        title: "Rate limiter drops valid requests",
        labels: ["type::bug", "impact::high", "project::A", "workflow::review"],
        createdDaysAgo: 18,
        updatedDaysAgo: 4,
        assignee: "bob",
        milestoneId: 6001,
      },
      {
        iid: 6,
        title: "Evaluate gRPC gateway",
        labels: ["type::task", "workflow::architecture", "project::B"],
        createdDaysAgo: 22,
        updatedDaysAgo: 22,
      },
      {
        iid: 7,
        title: "Add audit log",
        labels: ["type::feature", "impact::medium", "priority::3", "project::A"],
        createdDaysAgo: 55,
        updatedDaysAgo: 45,
        assignee: "carol",
      },
      { iid: 8, title: "Untriaged request", labels: [], createdDaysAgo: 5, updatedDaysAgo: 5 },
      {
        iid: 9,
        title: "Refactor request validation",
        labels: ["type::task", "priority::2", "project::A", "workflow::implementation"],
        createdDaysAgo: 12,
        updatedDaysAgo: 1,
        assignee: "alice",
        milestoneId: 6001,
      },
      {
        iid: 10,
        title: "Crash when payload is empty",
        labels: ["type::bug", "impact::medium", "project::B", "workflow::done"],
        createdDaysAgo: 33,
        updatedDaysAgo: 9,
        closedDaysAgo: 9,
        assignee: "bob",
      },
      {
        iid: 11,
        title: "Document webhook retries",
        labels: ["priority::3", "project::B"],
        createdDaysAgo: 9,
        updatedDaysAgo: 7,
      },
      {
        iid: 12,
        title: "Add API key rotation",
        labels: ["type::feature", "impact::high", "priority::1", "project::A", "workflow::implementation"],
        createdDaysAgo: 16,
        updatedDaysAgo: 0,
        assignee: "carol",
        milestoneId: 6001,
      },
    ]),
  );

  const api: MockProject = {
    id: 101,
    path: "acme/api",
    name: "API",
    namespace: { id: GROUP_ID, kind: "group" },
    maxPerPage: 100,
    failStatus: null,
    onlyUsers: null,
    issues: apiIssues,
    mergeRequests: [],
    milestones: [
      {
        id: 6001,
        iid: 1,
        title: "Sprint 12",
        description: "Two week sprint",
        state: "active",
        dueDate: toDate(anchor + 5 * DAY),
        startDate: toDate(anchor - 9 * DAY),
        createdAt: at(20),
        updatedAt: at(2),
      },
    ],
    // Same label name as in project 99 with another colour: the dashboard keeps one.
    labels: [
      labelDef(9101, "type::bug", "#cc0033"),
      labelDef(9102, "type::feature", "#33aa55"),
      labelDef(9103, "priority::1", "#aa0000"),
      labelDef(9104, "backend", "#444444"),
    ],
    issueTemplates: [],
    uploads: [],
  };

  // ---- Project 103: private, not tracked --------------------------------
  const secret = makeIssues(103, [
    { iid: 1, title: "Secret roadmap", labels: ["type::epic"], createdDaysAgo: 10, updatedDaysAgo: 2, assignee: "alice" },
    { iid: 2, title: "Fix leak in vault", labels: ["type::bug"], createdDaysAgo: 8, updatedDaysAgo: 1, confidential: true },
    { iid: 3, title: "Add SSO", labels: ["type::feature"], createdDaysAgo: 6, updatedDaysAgo: 3 },
    { iid: 4, title: "Rotate keys", labels: ["type::task"], createdDaysAgo: 4, updatedDaysAgo: 4 },
  ]);
  const privateProject: MockProject = {
    id: UNTRACKED_PROJECT,
    path: "acme/private",
    name: "Private",
    namespace: { id: 8, kind: "user" },
    maxPerPage: 100,
    failStatus: null,
    onlyUsers: ["alice", "svc-user"],
    issues: secret,
    mergeRequests: [],
    milestones: [],
    labels: [labelDef(9301, "type::epic", "#8e44ad")],
    issueTemplates: [],
    uploads: [],
  };

  const failing = (id: number, status: number, path: string): MockProject => ({
    id,
    path,
    name: path,
    namespace: { id: GROUP_ID, kind: "group" },
    maxPerPage: 100,
    failStatus: status,
    onlyUsers: null,
    issues: [],
    mergeRequests: [],
    milestones: [],
    labels: [],
    issueTemplates: [],
    uploads: [],
  });

  return {
    anchor,
    users,
    tokens,
    tokenScopes,
    todos: [
      { id: 701, username: "alice", state: "pending", actionName: "assigned", targetType: "Issue", projectId: 99, targetIid: 2, authorUsername: "bob", createdAt: at(3) },
      { id: 702, username: "alice", state: "pending", actionName: "mentioned", targetType: "MergeRequest", projectId: 99, targetIid: 16, authorUsername: "carol", createdAt: at(2) },
      { id: 703, username: "alice", state: "pending", actionName: "review_requested", targetType: "MergeRequest", projectId: 99, targetIid: 17, authorUsername: "bob", createdAt: at(1) },
      { id: 710, username: "bob", state: "pending", actionName: "assigned", targetType: "Issue", projectId: 99, targetIid: 3, authorUsername: "alice", createdAt: at(1) },
    ],
    epics: [
      { groupId: GROUP_ID, iid: 1, title: "Checkout redesign", state: "opened" },
      { groupId: GROUP_ID, iid: 2, title: "Platform migration", state: "opened" },
      { groupId: GROUP_ID, iid: 3, title: "Retired initiative", state: "closed" },
    ],
    projects: [
      web,
      api,
      privateProject,
      failing(FORBIDDEN_PROJECT, 403, "acme/forbidden"),
      failing(BROKEN_PROJECT, 500, "acme/broken"),
    ],
  };
}
