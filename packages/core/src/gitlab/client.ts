import type { HttpFetcher } from "../adapters.js";
import type { IssueHistoryEvent, RawIssue, RawLabel, RawMergeRequest, RawMilestone } from "../types.js";
import type {
  ConditionalList,
  CreatedIssue,
  EpicSuggestion,
  EpicSuggestions,
  Expected,
  GitLabUser,
  IssueConflict,
  IssueDetail,
  IssueDevelopment,
  IssueEditState,
  IssueEvent,
  IssueLabel,
  IssueLink,
  IssueMember,
  IssueMergeRequest,
  IssueMilestone,
  IssueNote,
  IssueNotesPage,
  IssueReaction,
  IssueSweepEntry,
  IssueTemplateRef,
  MergeRequestSuggestion,
  MyTodo,
  MyTodoList,
  NewIssueFields,
  ReactionTarget,
  WorkItemHierarchy,
} from "./types.js";

const PER_PAGE = "100";
/** Live drawer operations fail on 429 instead of retrying; only sync calls retry. */
const LIVE = { retry: false } as const;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const MAX_RETRY_AFTER_SECONDS = 60;
/** Pages of 100 read for a member or milestone picker; more rows are not offered. */
const MAX_PICKER_PAGES = 3;
/** Pages of 100 pending to-dos that are read at most. */
const MAX_TODO_PAGES = 20;
/** Rows of one merge request or epic search: what the `!` and `&` lists show. */
const SUGGESTION_LIMIT = 8;
const NETWORK_ERROR_STATUS = 502;
/** Projects per aliased Tier 0 query, kept well under GitLab's complexity limit. */
export const PREFLIGHT_CHUNK_SIZE = 20;
/** Work item IIDs per hierarchy query. */
export const HIERARCHY_BATCH_SIZE = 100;

const WORK_ITEMS_QUERY = `
query GetWorkItems($fullPath: ID!, $iids: [String!]) {
  project(fullPath: $fullPath) {
    workItems(iids: $iids, first: 100) {
      nodes {
        iid
        workItemType {
          name
        }
        widgets {
          ... on WorkItemWidgetHierarchy {
            parent {
              iid
            }
            children {
              nodes {
                iid
              }
            }
          }
        }
      }
    }
  }
}
`;

/** The emoji awarded to a note or, in a work item widget, to the issue (the `Issue` type has no `awardEmoji` field). */
const AWARD_EMOJI_FIELDS = "awardEmoji { nodes { name emoji user { username } } }";

/** The fields of one note, shared by the detail query and the older-notes query. */
const NOTE_FIELDS = `
            id
            body
            bodyHtml
            system
            internal
            createdAt
            discussion { id }
            userPermissions { adminNote }
            author { name username avatarUrl webUrl }
            ${AWARD_EMOJI_FIELDS}`;

const ISSUE_DETAIL_QUERY = `
query($ids: [ID!], $iid: String!) {
  currentUser { username }
  projects(ids: $ids) {
    nodes {
      issue(iid: $iid) {
        iid
        title
        state
        webUrl
        confidential
        descriptionHtml
        createdAt
        updatedAt
        closedAt
        author { name username avatarUrl webUrl }
        assignees { nodes { name username avatarUrl webUrl } }
        labels { nodes { title color textColor } }
        milestone { title dueDate }
        notes(last: 100) {
          pageInfo { hasPreviousPage startCursor }
          nodes {${NOTE_FIELDS}
          }
        }
      }
    }
  }
}
`;

/** The merge request fields of the Development section, shared by the closing and the related list. */
const MERGE_REQUEST_FIELDS = `iid title state draft webUrl reference fullReference: reference(full: true) sourceBranch targetBranch headPipeline { status }`;

/** Not part of the detail query: an old GitLab without these widgets must only lose them, not the detail. */
const ISSUE_DEVELOPMENT_QUERY = `
query($ids: [ID!], $iid: String!) {
  currentUser { username }
  projects(ids: $ids) {
    nodes {
      workItems(iid: $iid) {
        nodes {
          widgets {
            ... on WorkItemWidgetDevelopment {
              closingMergeRequests { nodes { mergeRequest { ${MERGE_REQUEST_FIELDS} } } }
              relatedMergeRequests { nodes { ${MERGE_REQUEST_FIELDS} } }
              relatedBranches { nodes { name comparePath } }
            }
            ... on WorkItemWidgetParticipants { participants { nodes { name username webUrl } } }
            ... on WorkItemWidgetAwardEmoji { ${AWARD_EMOJI_FIELDS} }
          }
        }
      }
    }
  }
}
`;

const ISSUE_NOTES_BEFORE_QUERY = `
query($ids: [ID!], $iid: String!, $before: String!) {
  currentUser { username }
  projects(ids: $ids) {
    nodes {
      issue(iid: $iid) {
        confidential
        notes(last: 100, before: $before) {
          pageInfo { hasPreviousPage startCursor }
          nodes {${NOTE_FIELDS}
          }
        }
      }
    }
  }
}
`;

const WORK_ITEM_UPDATE_MUTATION = `
mutation WorkItemUpdate($input: WorkItemUpdateInput!) {
  workItemUpdate(input: $input) {
    errors
  }
}
`;

const WORK_ITEM_CREATE_MUTATION = `
mutation WorkItemCreate($input: WorkItemCreateInput!) {
  workItemCreate(input: $input) {
    errors
  }
}
`;

const AWARD_EMOJI_TOGGLE_MUTATION = `
mutation AwardEmojiToggle($input: AwardEmojiToggleInput!) {
  awardEmojiToggle(input: $input) {
    errors
  }
}
`;

/** The inline `TASK` enum value is accepted by the `name` argument of GitLab 17 and 18 alike. */
const TASK_TYPE_QUERY = `
query TaskType($fullPath: ID!) {
  namespace(fullPath: $fullPath) {
    workItemTypes(name: TASK) {
      nodes { id }
    }
  }
}
`;

/** The status texts GitLab (or Node) answers with when there is no message, for the statuses that carry one. */
const STATUS_TEXTS: Readonly<Record<number, string>> = {
  400: "Bad Request",
  403: "Forbidden",
  409: "Conflict",
  422: "Unprocessable Entity",
};

/** Longest GitLab message passed on to the user. */
const MAX_REJECTION_LENGTH = 300;

const ISSUE_GID = /^gid:\/\/gitlab\/Issue\/(\d+)$/;
/** A reply in a thread has a `DiscussionNote` gid; the numeric id is the REST note id either way. */
const NOTE_GID = /^gid:\/\/gitlab\/(?:Note|DiscussionNote)\/(\d+)$/;
const DISCUSSION_GID = /^gid:\/\/gitlab\/Discussion\/([0-9a-f]{40})$/;

const ISSUE_SWEEP_QUERY = `
query IssueSweep($fullPath: ID!, $after: String) {
  project(fullPath: $fullPath) {
    issues(first: 100, after: $after) {
      nodes { id iid updatedAt }
      pageInfo { hasNextPage endCursor }
    }
  }
}
`;

type JsonObject = Record<string, unknown>;

/** What the work item widgets of an issue add to its detail. */
interface WorkItemWidgets {
  development: IssueDevelopment | null;
  participants: GitLabUser[] | null;
  reactions: IssueReaction[];
}

/** A GitLab request failed. `status` is 502 for network and malformed responses. */
export class GitLabApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`GitLab API error ${status}: ${detail}`);
    this.name = "GitLabApiError";
  }
}

/**
 * GitLab refused a link or child item change and said why (a paid-tier link
 * type on Free, a cycle in the hierarchy, a GraphQL error). `detail` is meant
 * for the user.
 */
export class GitLabRejectionError extends GitLabApiError {
  constructor(detail: string) {
    super(422, detail.slice(0, MAX_REJECTION_LENGTH));
    this.name = "GitLabRejectionError";
  }
}

/** A confidential issue was requested without the user's own token. */
export class ConfidentialIssueError extends GitLabApiError {
  constructor() {
    super(403, "Confidential issue.");
    this.name = "ConfidentialIssueError";
  }
}

export const ISSUE_CHANGED_MESSAGE =
  "This issue was changed in GitLab since you opened it. Reload to see the latest version.";

/** The issue's `updated_at` is not the one the caller loaded, so a save would overwrite newer edits. */
export class IssueChangedError extends GitLabApiError {
  constructor() {
    super(409, ISSUE_CHANGED_MESSAGE);
    this.name = "IssueChangedError";
  }
}

export const ISSUE_FIELD_CHANGED_MESSAGE =
  "This field was changed in GitLab since you opened it.";

/** The field the caller expected to be unchanged differs in GitLab; `conflict` has GitLab's value. */
export class IssueFieldConflictError extends GitLabApiError {
  constructor(readonly conflict: IssueConflict) {
    super(409, ISSUE_FIELD_CHANGED_MESSAGE);
    this.name = "IssueFieldConflictError";
  }
}

export interface GitLabClientOptions {
  baseUrl: string;
  token: string;
  fetch: HttpFetcher;
  /** Waits between 429 retries; injected so tests do not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Cancels in-flight requests when aborted (see {@link GitLabClient.withSignal}). */
  signal?: AbortSignal;
  /**
   * The group id of each project looked up so far, `null` for a project in a user namespace. Pass the
   * same map to every client of one GitLab to look a project up once; a client has its own by default.
   */
  groupIds?: Map<number, number | null>;
}

export interface IssueDetailOptions {
  includeInternalNotes: boolean;
  /** When false, confidential issues raise `ConfidentialIssueError`. Default true. */
  allowConfidential?: boolean;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NO_TIMEZONE = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes a GitLab timestamp or date to a UTC ISO 8601 string. Date-only
 * values and timestamps without an offset are read as UTC (architecture rule 5).
 */
function toUtcIso(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field}: expected a date string`);
  const text = value.trim();
  const iso = DATE_ONLY.test(text)
    ? `${text}T00:00:00Z`
    : NO_TIMEZONE.test(text)
      ? `${text}Z`
      : text;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`${field}: invalid date "${value}"`);
  return new Date(ms).toISOString();
}

function optUtcIso(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : toUtcIso(value, field);
}

function requireInt(obj: JsonObject, key: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${key}: expected an integer`);
  }
  return value;
}

function optInt(obj: JsonObject, key: string): number | null {
  return obj[key] === null || obj[key] === undefined ? null : requireInt(obj, key);
}

function requireString(obj: JsonObject, key: string): string {
  const value = obj[key];
  if (typeof value !== "string") throw new Error(`${key}: expected a string`);
  return value;
}

function optString(obj: JsonObject, key: string): string | null {
  return obj[key] === null || obj[key] === undefined ? null : requireString(obj, key);
}

/**
 * Maps one REST issue to `RawIssue`, as `RestClient._issue_to_dict` plus
 * `RawIssue` validation do. Hierarchy fields get their defaults; the sync
 * engine fills them from GraphQL. Throws when the row would fail validation.
 */
export function parseRestIssue(raw: unknown): RawIssue {
  if (!isObject(raw)) throw new Error("expected an object");
  const state = raw.state;
  if (state !== "opened" && state !== "closed") throw new Error("state: expected opened or closed");
  const labels = raw.labels === undefined ? [] : raw.labels;
  if (!Array.isArray(labels) || !labels.every((l) => typeof l === "string")) {
    throw new Error("labels: expected a list of strings");
  }
  const assignee = isObject(raw.assignee) ? raw.assignee : null;
  const milestone = isObject(raw.milestone) ? raw.milestone : null;
  return {
    id: requireInt(raw, "id"),
    iid: requireInt(raw, "iid"),
    project_id: requireInt(raw, "project_id"),
    title: requireString(raw, "title"),
    state,
    created_at: toUtcIso(raw.created_at, "created_at"),
    updated_at: toUtcIso(raw.updated_at, "updated_at"),
    closed_at: optUtcIso(raw.closed_at, "closed_at"),
    labels: labels as string[],
    description: optString(raw, "description"),
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: optString(raw, "web_url"),
    assignee: assignee ? optString(assignee, "username") : null,
    milestone: milestone ? optString(milestone, "title") : null,
    milestone_id: milestone ? optInt(milestone, "id") : null,
    milestone_due_date: milestone ? optUtcIso(milestone.due_date, "milestone_due_date") : null,
    milestone_start_date: milestone ? optUtcIso(milestone.start_date, "milestone_start_date") : null,
  };
}

/** The usernames of `raw[key]`, a list of user objects; entries without a username are left out. */
function usernames(raw: JsonObject, key: string): string[] {
  const users = raw[key];
  if (!Array.isArray(users)) return [];
  return users.flatMap((user): string[] =>
    isObject(user) && typeof user.username === "string" ? [user.username] : [],
  );
}

/** Maps one REST merge request of a project list; its links to issues are read separately. */
function parseRestMergeRequest(raw: JsonObject): RawMergeRequest {
  const references = isObject(raw.references) ? raw.references : {};
  return {
    id: requireInt(raw, "id"),
    iid: requireInt(raw, "iid"),
    project_id: requireInt(raw, "project_id"),
    title: requireString(raw, "title"),
    draft: raw.draft === true,
    author: isObject(raw.author) ? optString(raw.author, "username") : null,
    assignees: usernames(raw, "assignees"),
    reviewers: usernames(raw, "reviewers"),
    reference: requireString(references, "full"),
    web_url: optString(raw, "web_url"),
    created_at: toUtcIso(raw.created_at, "created_at"),
    updated_at: toUtcIso(raw.updated_at, "updated_at"),
    issue_ids: [],
    issues_updated_at: null,
  };
}

function parseMyTodo(raw: JsonObject): MyTodo {
  const target = isObject(raw.target) ? raw.target : {};
  const project = isObject(raw.project) ? raw.project : {};
  const author = isObject(raw.author) ? raw.author : {};
  return {
    id: requireInt(raw, "id"),
    action_name: requireString(raw, "action_name"),
    target_type: requireString(raw, "target_type"),
    // A commit's target id is its SHA: only a whole number can be a dashboard id.
    target_id: typeof target.id === "number" && Number.isInteger(target.id) ? target.id : null,
    title: typeof target.title === "string" ? target.title : requireString(raw, "body"),
    web_url: optString(raw, "target_url"),
    project_path: optString(project, "path_with_namespace"),
    author_name: optString(author, "name"),
    created_at: toUtcIso(raw.created_at, "created_at"),
  };
}

function parseRestMilestone(raw: JsonObject, projectId: number): RawMilestone {
  const state = raw.state;
  if (state !== "active" && state !== "closed") throw new Error("state: expected active or closed");
  return {
    id: requireInt(raw, "id"),
    iid: requireInt(raw, "iid"),
    project_id: projectId,
    title: requireString(raw, "title"),
    description: optString(raw, "description"),
    state,
    due_date: optUtcIso(raw.due_date, "due_date"),
    start_date: optUtcIso(raw.start_date, "start_date"),
    created_at: toUtcIso(raw.created_at, "created_at"),
    updated_at: toUtcIso(raw.updated_at, "updated_at"),
    web_url: optString(raw, "web_url"),
  };
}

function parseRestLabel(raw: JsonObject, projectId: number): RawLabel {
  return {
    id: requireInt(raw, "id"),
    name: requireString(raw, "name"),
    color: requireString(raw, "color"),
    description: optString(raw, "description"),
    project_id: projectId,
    text_color: raw.text_color === undefined ? "#FFFFFF" : optString(raw, "text_color"),
  };
}

function parseValid<T>(rows: JsonObject[], kind: string, parse: (row: JsonObject) => T): T[] {
  const valid: T[] = [];
  for (const row of rows) {
    try {
      valid.push(parse(row));
    } catch (error) {
      console.warn(`Validation error for ${kind} ${String(row.id ?? row.name)}: ${errorText(error)}`);
    }
  }
  return valid;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shapeError(): GitLabApiError {
  return new GitLabApiError(NETWORK_ERROR_STATUS, "Unexpected response shape.");
}

function objectOrThrow(value: unknown): JsonObject {
  if (!isObject(value)) throw shapeError();
  return value;
}

/** Runs a response parser; a malformed field becomes the 502 shape error instead of a bare `Error`. */
function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw error instanceof GitLabApiError ? error : shapeError();
  }
}

async function errorDetail(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  if (isObject(body)) {
    const detail = body.message || body.error;
    if (typeof detail === "string") return detail;
  }
  return response.statusText;
}

async function apiError(response: Response): Promise<GitLabApiError> {
  return new GitLabApiError(response.status, await errorDetail(response));
}

async function jsonObject(response: Response): Promise<JsonObject> {
  const body: unknown = await response.json().catch(() => {
    throw new GitLabApiError(NETWORK_ERROR_STATUS, "Invalid JSON response.");
  });
  if (!isObject(body)) throw shapeError();
  return body;
}

async function jsonList(response: Response): Promise<JsonObject[]> {
  const body: unknown = await response.json().catch(() => {
    throw new GitLabApiError(NETWORK_ERROR_STATUS, "Invalid JSON response.");
  });
  if (!Array.isArray(body) || !body.every(isObject)) throw shapeError();
  return body;
}

function hasErrors(payload: JsonObject): boolean {
  const errors = payload.errors;
  return Array.isArray(errors) ? errors.length > 0 : Boolean(errors);
}

/** Every object row of a list; a row that is not an object is left out instead of failing the list. */
async function jsonObjects(response: Response): Promise<JsonObject[]> {
  const body: unknown = await response.json().catch(() => {
    throw new GitLabApiError(NETWORK_ERROR_STATUS, "Invalid JSON response.");
  });
  if (!Array.isArray(body)) throw shapeError();
  return body.filter(isObject);
}

function nextPage(response: Response): string {
  return response.headers.get("X-Next-Page")?.trim() ?? "";
}

function totalPages(response: Response): number {
  const total = Number.parseInt(response.headers.get("X-Total-Pages")?.trim() ?? "", 10);
  return Number.isInteger(total) && total > 0 ? total : 0;
}

/** `X-Total` of a list, or null when GitLab omits it (above 10,000 rows). */
function totalCount(response: Response): number | null {
  const total = Number.parseInt(response.headers.get("X-Total")?.trim() ?? "", 10);
  return Number.isInteger(total) && total >= 0 ? total : null;
}

function retryDelayMs(response: Response, attempt: number): number {
  const header = response.headers.get("Retry-After")?.trim();
  const seconds = header ? Number(header) : Number.NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1000;
  }
  return 1000 * 2 ** attempt;
}

/** Percent-encodes everything except unreserved characters, like `quote(value, safe="")`. */
function quoteSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) if (typeof value === "string" && value) return value;
  return null;
}

/** REST and GraphQL access to one GitLab instance with one token. */
export class GitLabClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetcher: HttpFetcher;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly signal: AbortSignal | undefined;
  private readonly groupIds: Map<number, number | null>;

  constructor(private readonly options: GitLabClientOptions) {
    this.groupIds = options.groupIds ?? new Map();
    this.signal = options.signal;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetcher = options.fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Returns a client with the same configuration whose requests abort with `signal`. */
  withSignal(signal: AbortSignal): GitLabClient {
    return new GitLabClient({ ...this.options, signal });
  }

  // ---- Collection (Layer 1) -------------------------------------------------

  /** Returns the project's full path and name (`RestClient.get_project_path`). */
  async getProject(projectId: number): Promise<{ path_with_namespace: string; name: string }> {
    const body = await jsonObject(await this.request("GET", `/api/v4/projects/${projectId}`));
    try {
      return {
        path_with_namespace: requireString(body, "path_with_namespace"),
        name: requireString(body, "name"),
      };
    } catch {
      throw shapeError();
    }
  }

  /**
   * Yields one validated page of issues at a time, ordered by `updated_at`
   * ascending. `updatedAfter` is sent unchanged: GitLab's filter is inclusive,
   * so the boundary issue is fetched again and upserted by id. Rows that fail
   * validation are skipped with a logged warning.
   */
  async *listIssuePages(projectId: number, updatedAfter?: string): AsyncGenerator<RawIssue[]> {
    const params: Record<string, string> = {
      state: "all",
      per_page: PER_PAGE,
      order_by: "updated_at",
      sort: "asc",
    };
    if (updatedAfter) params.updated_after = updatedAfter;
    yield* this.issuePages(projectId, params);
  }

  /** Fetches the given issues by IID (batches of 100); IIDs GitLab does not return are absent. */
  async listIssuesByIids(projectId: number, iids: readonly number[]): Promise<RawIssue[]> {
    const issues: RawIssue[] = [];
    for (const batch of chunks(iids, HIERARCHY_BATCH_SIZE)) {
      const params = { state: "all", per_page: PER_PAGE, "iids[]": batch.map(String) };
      for await (const page of this.issuePages(projectId, params)) issues.push(...page);
    }
    return issues;
  }

  private async *issuePages(
    projectId: number,
    params: Record<string, string | string[]>,
  ): AsyncGenerator<RawIssue[]> {
    let page = "1";
    while (page) {
      const response = await this.request("GET", `/api/v4/projects/${projectId}/issues`, {
        params: { ...params, page },
      });
      yield parseValid(await jsonList(response), "issue", parseRestIssue);
      page = nextPage(response);
    }
  }

  /** Fetches one issue (write-through after a drawer edit). */
  async getIssue(projectId: number, iid: number): Promise<RawIssue> {
    const response = await this.request("GET", `/api/v4/projects/${projectId}/issues/${iid}`);
    return parseRestIssue(await jsonObject(response));
  }

  /**
   * The label changes and reopenings of one issue, from its resource label and
   * state events. Reads every page (the newest events are on the last one) and
   * retries on 429. Events of a deleted label are skipped.
   */
  async listIssueHistory(projectId: number, iid: number): Promise<IssueHistoryEvent[]> {
    const path = `/api/v4/projects/${projectId}/issues/${iid}`;
    const all = async (kind: string): Promise<JsonObject[]> => {
      const result = await this.listConditional(`${path}/resource_${kind}_events`, null);
      return result.status === "ok" ? result.rows : [];
    };
    const events: IssueHistoryEvent[] = [];
    for (const raw of await all("label")) {
      if (!isObject(raw.label)) continue;
      const action = this.str(raw, "action");
      if (action !== "add" && action !== "remove") throw shapeError();
      events.push({
        kind: "label",
        action,
        label: this.str(raw.label, "name"),
        created_at: parsed(() => toUtcIso(raw.created_at, "created_at")),
      });
    }
    for (const raw of await all("state")) {
      if (this.str(raw, "state") !== "reopened") continue;
      events.push({ kind: "reopened", created_at: parsed(() => toUtcIso(raw.created_at, "created_at")) });
    }
    return events;
  }

  /**
   * Lists all milestones (active and closed in one request). The returned ETag
   * is null when the list spans several pages.
   */
  async listMilestones(
    projectId: number,
    etag?: string | null,
  ): Promise<ConditionalList<RawMilestone>> {
    const result = await this.listConditional(`/api/v4/projects/${projectId}/milestones`, etag);
    if (result.status === "not-modified") return result;
    const items = parseValid(result.rows, "milestone", (row) => parseRestMilestone(row, projectId));
    return { status: "ok", etag: result.etag, items };
  }

  /** Lists project labels. The returned ETag is null when the list spans several pages. */
  async listLabels(projectId: number, etag?: string | null): Promise<ConditionalList<RawLabel>> {
    const result = await this.listConditional(`/api/v4/projects/${projectId}/labels`, etag);
    if (result.status === "not-modified") return result;
    const items = parseValid(result.rows, "label", (row) => parseRestLabel(row, projectId));
    return { status: "ok", etag: result.etag, items };
  }

  /**
   * Yields the open merge requests of a project, newest update first, one page at a
   * time so that a caller can stop after the first. `total` is the count GitLab
   * reports with the page, null when it omits it. Rows that fail validation are skipped.
   */
  async *listMergeRequestPages(projectId: number): AsyncGenerator<{ items: RawMergeRequest[]; total: number | null }> {
    let page = "1";
    while (page) {
      const response = await this.request("GET", `/api/v4/projects/${projectId}/merge_requests`, {
        params: { state: "opened", order_by: "updated_at", sort: "desc", per_page: PER_PAGE, page },
      });
      const items = parseValid(await jsonList(response), "merge request", parseRestMergeRequest);
      yield { items, total: totalCount(response) };
      page = nextPage(response);
    }
  }

  /**
   * The global ids of the issues a merge request relates to, all pages. Older GitLab
   * versions lack `related_issues` (404) and answer `closes_issues`; a 404 there means none.
   * Entries without an integer id (external trackers) are skipped.
   */
  async listMergeRequestIssueIds(projectId: number, iid: number): Promise<number[]> {
    const path = `/api/v4/projects/${projectId}/merge_requests/${iid}`;
    for (const suffix of ["related_issues", "closes_issues"]) {
      try {
        const ids: number[] = [];
        let page = "1";
        while (page) {
          const response = await this.request("GET", `${path}/${suffix}`, { params: { per_page: PER_PAGE, page } });
          for (const row of await jsonList(response)) {
            if (typeof row.id === "number" && Number.isInteger(row.id)) ids.push(row.id);
          }
          page = nextPage(response);
        }
        return ids;
      } catch (error) {
        if (!(error instanceof GitLabApiError) || error.status !== 404) throw error;
      }
    }
    return [];
  }

  /**
   * Resolves hierarchy for issue IIDs in batches of 100. HTTP and network
   * failures throw, so the caller does not store issues with missing
   * hierarchy (`GqlClient` returns nothing instead). A GraphQL response with
   * `errors` (HTTP 200) is logged and yields no entries for the batch, as in
   * `GqlClient`; this is what GitLab versions without work items return.
   */
  async fetchHierarchy(
    fullPath: string,
    iids: readonly number[],
  ): Promise<Map<number, WorkItemHierarchy>> {
    const results = new Map<number, WorkItemHierarchy>();
    for (const batch of chunks(iids, HIERARCHY_BATCH_SIZE)) {
      const payload = await this.graphql(WORK_ITEMS_QUERY, {
        fullPath,
        iids: batch.map(String),
      });
      if (hasErrors(payload)) {
        console.warn(`GraphQL errors: ${JSON.stringify(payload.errors)}`);
        continue;
      }
      const data = isObject(payload.data) ? payload.data : {};
      for (const [iid, hierarchy] of parseHierarchy(data)) results.set(iid, hierarchy);
    }
    return results;
  }

  /**
   * Tier 0 pre-flight: the latest issue `updatedAt` for each project path in
   * one aliased query. The caller chunks `fullPaths` to at most
   * {@link PREFLIGHT_CHUNK_SIZE}. A path maps to null when the project has no
   * issues and is absent when GitLab returns no project for it.
   */
  async latestIssueUpdates(fullPaths: readonly string[]): Promise<Map<string, string | null>> {
    const latest = new Map<string, string | null>();
    const declarations = fullPaths.map((_, i) => `$p${i}: ID!`).join(", ");
    const fields = fullPaths
      .map(
        (_, i) =>
          `p${i}: project(fullPath: $p${i}) { issues(first: 1, sort: UPDATED_DESC) { nodes { updatedAt } } }`,
      )
      .join("\n  ");
    const variables = Object.fromEntries(fullPaths.map((path, i) => [`p${i}`, path]));
    const data = await this.graphqlData(`query Preflight(${declarations}) {\n  ${fields}\n}`, variables);
    fullPaths.forEach((path, i) => {
      const project = data[`p${i}`];
      if (!isObject(project)) return;
      const nodes = (isObject(project.issues) ? project.issues.nodes : null) ?? [];
      const first = Array.isArray(nodes) ? nodes[0] : undefined;
      const updatedAt = isObject(first) ? first.updatedAt : null;
      latest.set(path, updatedAt ? toUtcIso(updatedAt, "updatedAt") : null);
    });
    return latest;
  }

  /**
   * Tier 2 sweep: `id`, `iid` and `updatedAt` of every issue in a project,
   * 100 per GraphQL page. GraphQL returns only those fields, whereas the REST
   * list has no field selection and would download every issue body. Any
   * failing or malformed page throws, so the caller never sees a partial list.
   * `updated_at` has the second precision GraphQL serializes.
   */
  async listIssueSweep(fullPath: string): Promise<IssueSweepEntry[]> {
    const entries: IssueSweepEntry[] = [];
    let after: string | null = null;
    for (;;) {
      const data = await this.graphqlData(ISSUE_SWEEP_QUERY, { fullPath, after });
      if (!isObject(data.project)) throw new GitLabApiError(404, "Project not found.");
      const connection = data.project.issues;
      if (!isObject(connection) || !Array.isArray(connection.nodes)) throw shapeError();
      for (const node of connection.nodes) {
        if (!isObject(node) || typeof node.id !== "string" || typeof node.iid !== "string") {
          throw shapeError();
        }
        const match = ISSUE_GID.exec(node.id);
        if (!match?.[1] || !/^\d+$/.test(node.iid)) throw shapeError();
        entries.push({
          id: Number(match[1]),
          iid: Number(node.iid),
          updated_at: toUtcIso(node.updatedAt, "updatedAt"),
        });
      }
      const pageInfo = connection.pageInfo;
      if (!isObject(pageInfo) || typeof pageInfo.hasNextPage !== "boolean") throw shapeError();
      if (!pageInfo.hasNextPage) return entries;
      if (typeof pageInfo.endCursor !== "string") throw shapeError();
      after = pageInfo.endCursor;
    }
  }

  // ---- Live issue operations (Layer 3) ----

  async getCurrentUser(): Promise<GitLabUser> {
    return this.parseUser(await jsonObject(await this.request("GET", "/api/v4/user", LIVE)));
  }

  /**
   * The user's pending to-dos, newest first: up to {@link MAX_TODO_PAGES} pages of 100, with `more` set
   * when that limit was reached. A to-do read twice is listed once. A to-do GitLab sends without the
   * fields needed (a deleted target, for example) is left out, and so is a row that is not an object.
   */
  async fetchTodos(): Promise<MyTodoList> {
    const rows = await this.listPages("/api/v4/todos", { state: "pending", per_page: PER_PAGE }, MAX_TODO_PAGES, true);
    // The list shifts while it is read (a to-do marked done meanwhile), so a row can come on two pages.
    const items = [...new Map(parseValid(rows, "to-do", parseMyTodo).map((todo) => [todo.id, todo])).values()];
    items.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
    return { items, more: rows.length >= MAX_TODO_PAGES * Number(PER_PAGE) };
  }

  /** Marks one to-do as done (`POST /api/v4/todos/:id/mark_as_done`); needs the `api` scope. */
  async markTodoDone(id: number): Promise<void> {
    await this.request("POST", `/api/v4/todos/${id}/mark_as_done`, LIVE);
  }

  /**
   * The scopes of this token (`GET /api/v4/personal_access_tokens/self`), or
   * `null` when GitLab does not say: older versions, tokens that are not
   * personal access tokens, an unexpected answer, or a failed request.
   */
  async tokenScopes(): Promise<string[] | null> {
    let response: Response;
    try {
      response = await this.send("GET", "/api/v4/personal_access_tokens/self", LIVE);
    } catch {
      return null;
    }
    if (!response.ok) return null;
    const body: unknown = await response.json().catch(() => null);
    if (!isObject(body) || !Array.isArray(body.scopes)) return null;
    const scopes = body.scopes;
    return scopes.every((scope) => typeof scope === "string") ? scopes.map(String) : null;
  }

  /** Throws `GitLabApiError` when the token cannot read the project. */
  async checkProjectAccess(projectId: number): Promise<void> {
    await this.request("GET", `/api/v4/projects/${projectId}`, LIVE);
  }

  /** Downloads a project upload (needs GitLab 17.4 or later). */
  async downloadUpload(
    projectId: number,
    secret: string,
    filename: string,
  ): Promise<{ content: Uint8Array; contentType: string }> {
    const response = await this.request(
      "GET",
      `/api/v4/projects/${projectId}/uploads/${secret}/${quoteSegment(filename)}`,
      LIVE,
    );
    return {
      content: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get("content-type") ?? "",
    };
  }

  /**
   * Fetches one issue with description HTML, labels and the newest 100 notes
   * (sorted by creation time ascending) via GraphQL, plus its linked items via
   * the REST issue links API (not paginated). The label, milestone and state
   * resource events (up to {@link MAX_PICKER_PAGES} pages of 100 each) are
   * read in parallel and merged into `events`, and a separate GraphQL request
   * reads the development and participants widgets. Throws 404 when the issue does
   * not exist.
   */
  async fetchIssueDetail(
    projectId: number,
    iid: number,
    options: IssueDetailOptions,
  ): Promise<IssueDetail> {
    const detailRequest = this.graphql(
      ISSUE_DETAIL_QUERY,
      { ids: [`gid://gitlab/Project/${projectId}`], iid: String(iid) },
      false,
    );
    // Any links failure becomes null so it cannot fail the detail; the GraphQL outcome decides first.
    const linksRequest = this.request("GET", `/api/v4/projects/${projectId}/issues/${iid}/links`, LIVE)
      .then(async (response) => (await jsonList(response)).map((link) => this.parseIssueLink(link)))
      .catch(() => null);
    // Like links: any failure of the three event requests makes `events` null.
    const events = (kind: string) =>
      this.pickerRows(`/api/v4/projects/${projectId}/issues/${iid}/resource_${kind}_events`, { per_page: PER_PAGE });
    const eventsRequest = Promise.all([events("label"), events("milestone"), events("state")])
      .then(([labels, milestones, states]) => this.parseIssueEvents(labels, milestones, states))
      .catch(() => null);
    // Like links: a failed request or an absent widget makes `development` and `participants` null and
    // the issue's `reactions` empty.
    const developmentRequest = this.graphql(
      ISSUE_DEVELOPMENT_QUERY,
      { ids: [`gid://gitlab/Project/${projectId}`], iid: String(iid) },
      false,
    )
      .then((payload) => this.parseDevelopmentWidgets(payload))
      .catch(() => ({ development: null, participants: null, reactions: [] }));
    const payload = await detailRequest;
    if (hasErrors(payload)) {
      throw new GitLabApiError(NETWORK_ERROR_STATUS, "GraphQL request failed.");
    }
    const projects = isObject(payload.data) ? payload.data.projects : null;
    const nodes = isObject(projects) && Array.isArray(projects.nodes) ? projects.nodes : [];
    const first: unknown = nodes[0];
    const issue = isObject(first) ? first.issue : null;
    if (!isObject(issue)) throw new GitLabApiError(404, "Issue not found.");
    if (issue.confidential && options.allowConfidential === false) {
      throw new ConfidentialIssueError();
    }
    return this.parseIssueDetail(
      projectId,
      issue,
      this.currentUsername(payload),
      options.includeInternalNotes,
      await linksRequest,
      await eventsRequest,
      await developmentRequest,
    );
  }

  /**
   * The page of up to 100 notes before `cursor` (a `notes_cursor` of a detail or
   * of an earlier page), oldest first. Throws 404 when the issue does not exist.
   */
  async fetchIssueNotesBefore(
    projectId: number,
    iid: number,
    cursor: string,
    options: IssueDetailOptions,
  ): Promise<IssueNotesPage> {
    const payload = await this.graphql(
      ISSUE_NOTES_BEFORE_QUERY,
      { ids: [`gid://gitlab/Project/${projectId}`], iid: String(iid), before: cursor },
      false,
    );
    if (hasErrors(payload)) {
      throw new GitLabApiError(NETWORK_ERROR_STATUS, "GraphQL request failed.");
    }
    const projects = isObject(payload.data) ? payload.data.projects : null;
    const nodes = isObject(projects) && Array.isArray(projects.nodes) ? projects.nodes : [];
    const first: unknown = nodes[0];
    const issue = isObject(first) ? first.issue : null;
    if (!isObject(issue)) throw new GitLabApiError(404, "Issue not found.");
    if (issue.confidential && options.allowConfidential === false) {
      throw new ConfidentialIssueError();
    }
    return this.parseNotes(issue.notes, options.includeInternalNotes, this.currentUsername(payload));
  }

  /** Lists all labels available to a project, including group labels. */
  async listProjectLabels(projectId: number): Promise<IssueLabel[]> {
    const rows = await this.listPages(
      `/api/v4/projects/${projectId}/labels`,
      { per_page: PER_PAGE, include_ancestor_groups: "true" },
      Number.POSITIVE_INFINITY,
    );
    const labels = rows.map((item): IssueLabel => ({
      name: this.str(item, "name"),
      color: this.str(item, "color"),
      text_color: this.str(item, "text_color"),
    }));
    return labels;
  }

  async addNote(projectId: number, iid: number, body: string): Promise<void> {
    await this.request("POST", `/api/v4/projects/${projectId}/issues/${iid}/notes`, {
      json: { body },
      retry: false,
    });
  }

  /** Adds a reply to the thread `discussionId` (the 40-character hex id of `IssueNote.discussion_id`). */
  async replyToNote(projectId: number, iid: number, discussionId: string, body: string): Promise<void> {
    await this.request(
      "POST",
      `/api/v4/projects/${projectId}/issues/${iid}/discussions/${discussionId}/notes`,
      { json: { body }, retry: false },
    );
  }

  /** Replaces the Markdown of a note the user may edit. */
  async updateNote(projectId: number, iid: number, noteId: number, body: string): Promise<void> {
    await this.request("PUT", `/api/v4/projects/${projectId}/issues/${iid}/notes/${noteId}`, {
      json: { body },
      retry: false,
    });
  }

  async deleteNote(projectId: number, iid: number, noteId: number): Promise<void> {
    await this.request("DELETE", `/api/v4/projects/${projectId}/issues/${iid}/notes/${noteId}`, LIVE);
  }

  /**
   * Adds the emoji `name` to the issue or note as the token's user, or takes it away when the user
   * already awarded it. A note is first read through the issue's own notes endpoint, so a note of
   * another issue is a 404 (the same as an unknown one). A refusal of the mutation (an unknown
   * emoji, an awardable the user cannot see) is a {@link GitLabRejectionError}. A note is named by
   * `gid://gitlab/Note/<id>`, which GitLab also resolves for the note of a thread.
   */
  async toggleReaction(projectId: number, iid: number, target: ReactionTarget, name: string): Promise<void> {
    let awardableId: string;
    if (target.kind === "note") {
      await this.request("GET", `/api/v4/projects/${projectId}/issues/${iid}/notes/${target.note_id}`, LIVE);
      awardableId = `gid://gitlab/Note/${target.note_id}`;
    } else {
      awardableId = `gid://gitlab/Issue/${await this.issueId(projectId, iid)}`;
    }
    await this.workItemMutation(AWARD_EMOJI_TOGGLE_MUTATION, "awardEmojiToggle", { awardableId, name });
  }

  /**
   * Adds and removes labels in one update, as given. Insights does not enforce
   * one label per scope: GitLab decides (Free allows several, paid tiers keep
   * one and reject or replace the others).
   */
  async updateLabels(
    projectId: number,
    iid: number,
    add: readonly string[],
    remove: readonly string[],
  ): Promise<void> {
    const data: Record<string, string> = {};
    if (add.length > 0) data.add_labels = add.join(",");
    if (remove.length > 0) data.remove_labels = remove.join(",");
    await this.updateIssue(projectId, iid, data);
  }

  /** The raw issue fields the editors start from. Throws 404 when the issue does not exist. */
  async getIssueEditState(projectId: number, iid: number): Promise<IssueEditState> {
    const raw = await this.getRawIssue(projectId, iid);
    const milestone = isObject(raw.milestone) ? raw.milestone : null;
    return parsed(() => ({
      description: typeof raw.description === "string" ? raw.description : "",
      updated_at: toUtcIso(raw.updated_at, "updated_at"),
      assignees: this.parseAssignees(raw),
      milestone_id: milestone ? requireInt(milestone, "id") : null,
      due_date: optString(raw, "due_date"),
      weight: optInt(raw, "weight"),
      weight_available: "weight" in raw,
    }));
  }

  /**
   * Searches the project's members, inherited ones included, and keeps the
   * active users. `members/all` matches `query` against name and username.
   */
  async listProjectMembers(projectId: number, query: string): Promise<IssueMember[]> {
    const params: Record<string, string> = { per_page: PER_PAGE };
    if (query.trim() !== "") params.query = query.trim();
    const rows = await this.pickerRows(`/api/v4/projects/${projectId}/members/all`, params);
    return parsed(() => rows.filter((row) => row.state === "active").map((row) => this.parseMember(row)));
  }

  /**
   * Lists the milestones an issue of the project can be moved to: the
   * project's own and its parent groups', active ones first (by due date),
   * then closed ones. Only `include_ancestors` is sent: GitLab rejects it
   * together with the older `include_parent_milestones` ("mutually
   * exclusive"), and instances older than 16.7 ignore it and list project
   * milestones only.
   */
  async listIssueMilestones(projectId: number): Promise<IssueMilestone[]> {
    const path = `/api/v4/projects/${projectId}/milestones`;
    const common = { per_page: PER_PAGE, include_ancestors: "true" };
    const [active, closed] = await Promise.all([
      this.pickerRows(path, { ...common, state: "active" }),
      this.pickerRows(path, { ...common, state: "closed" }),
    ]);
    const rows = [...active, ...closed];
    const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
    const milestones = parsed(() =>
      unique.map((row): IssueMilestone => ({
        id: requireInt(row, "id"),
        title: requireString(row, "title"),
        state: row.state === "closed" ? "closed" : "active",
        due_date: optString(row, "due_date"),
        from_group: row.group_id !== undefined && row.group_id !== null,
      })),
    );
    const rank = (m: IssueMilestone): number => (m.state === "active" ? 0 : 1);
    return milestones.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") ||
        a.title.localeCompare(b.title),
    );
  }

  /**
   * The open merge requests of the project that match `query`, most recently updated first, at most
   * {@link SUGGESTION_LIMIT}. A query of digits also lists the merge request with that iid first.
   */
  async searchMergeRequests(projectId: number, query: string): Promise<MergeRequestSuggestion[]> {
    const text = query.trim();
    const base = { state: "opened", per_page: String(SUGGESTION_LIMIT), order_by: "updated_at" };
    const searches: Record<string, string | string[]>[] = [text === "" ? base : { ...base, search: text }];
    if (/^\d+$/.test(text)) searches.unshift({ ...base, "iids[]": [text] });
    const path = `/api/v4/projects/${projectId}/merge_requests`;
    const rows: JsonObject[] = [];
    for (const params of searches) rows.push(...(await jsonList(await this.request("GET", path, { params, retry: false }))));
    const unique = [...new Map(rows.map((row) => [row.iid, row])).values()].slice(0, SUGGESTION_LIMIT);
    return parsed(() =>
      unique.map((row) => ({ iid: requireInt(row, "iid"), title: requireString(row, "title"), draft: row.draft === true })),
    );
  }

  /**
   * The open epics of the group the project is in that match `query`, at most {@link SUGGESTION_LIMIT}.
   * Epics are a paid feature and a user namespace has none: GitLab answers 403 or 404 there, and
   * so does a project without a group, which is `available: false` rather than an error.
   */
  async searchGroupEpics(projectId: number, query: string): Promise<EpicSuggestions> {
    const unavailable: EpicSuggestions = { available: false, epics: [] };
    const groupId = await this.groupIdOf(projectId);
    if (groupId === null) return unavailable;
    const params: Record<string, string> = { state: "opened", per_page: String(SUGGESTION_LIMIT) };
    if (query.trim() !== "") params.search = query.trim();
    let rows: JsonObject[];
    try {
      rows = await jsonList(await this.request("GET", `/api/v4/groups/${groupId}/epics`, { params, retry: false }));
    } catch (error) {
      if (error instanceof GitLabApiError && (error.status === 403 || error.status === 404)) return unavailable;
      throw error;
    }
    const epics = parsed(() =>
      rows.map((row): EpicSuggestion => ({ iid: requireInt(row, "iid"), title: requireString(row, "title") })),
    );
    return { available: true, epics };
  }

  /** The id of the group the project is in; `null` in a user namespace. Looked up once per project. */
  private async groupIdOf(projectId: number): Promise<number | null> {
    const known = this.groupIds.get(projectId);
    if (known !== undefined) return known;
    const project = await jsonObject(await this.request("GET", `/api/v4/projects/${projectId}`, LIVE));
    const namespace = isObject(project.namespace) ? project.namespace : {};
    const groupId = namespace.kind === "group" ? parsed(() => requireInt(namespace, "id")) : null;
    this.groupIds.set(projectId, groupId);
    return groupId;
  }

  /**
   * Replaces the assignees; an empty list unassigns. GitLab may keep fewer than asked (Free allows one).
   * With `expected`, throws `IssueFieldConflictError` when the assignees are no longer those ids.
   */
  async updateAssignees(
    projectId: number,
    iid: number,
    assigneeIds: readonly number[],
    expected?: Expected<readonly number[]>,
  ): Promise<void> {
    await this.assertUnchanged(projectId, iid, expected, (raw, started): IssueConflict | null => {
      const current = this.parseAssignees(raw);
      const ids = new Set(current.map((member) => member.id));
      const same = ids.size === started.length && started.every((id) => ids.has(id));
      return same ? null : { field: "assignees", current };
    });
    await this.updateIssue(projectId, iid, { assignee_ids: assigneeIds });
  }

  /** Sets the milestone; null clears it (GitLab's `milestone_id: 0`). `expected` is the milestone id the editor started from. */
  async updateMilestone(
    projectId: number,
    iid: number,
    milestoneId: number | null,
    expected?: Expected<number | null>,
  ): Promise<void> {
    await this.assertUnchanged(projectId, iid, expected, (raw, started): IssueConflict | null => {
      const milestone = isObject(raw.milestone) ? raw.milestone : null;
      const current =
        milestone === null ? null : { id: requireInt(milestone, "id"), title: requireString(milestone, "title") };
      return (current?.id ?? null) === started ? null : { field: "milestone", current };
    });
    await this.updateIssue(projectId, iid, { milestone_id: milestoneId ?? 0 });
  }

  /** Closes or reopens the issue (`state_event`). */
  async updateState(projectId: number, iid: number, stateEvent: "close" | "reopen"): Promise<void> {
    await this.updateIssue(projectId, iid, { state_event: stateEvent });
  }

  /** Sets the due date (`YYYY-MM-DD`); null clears it. */
  async updateDueDate(
    projectId: number,
    iid: number,
    dueDate: string | null,
    expected?: Expected<string | null>,
  ): Promise<void> {
    await this.assertUnchanged(projectId, iid, expected, (raw, started): IssueConflict | null => {
      const current = optString(raw, "due_date");
      return current === started ? null : { field: "due_date", current };
    });
    await this.updateIssue(projectId, iid, { due_date: dueDate });
  }

  /** Sets the title. */
  async updateTitle(
    projectId: number,
    iid: number,
    title: string,
    expected?: Expected<string>,
  ): Promise<void> {
    await this.assertUnchanged(projectId, iid, expected, (raw, started): IssueConflict | null => {
      const current = requireString(raw, "title").trim();
      return current === started ? null : { field: "title", current };
    });
    await this.updateIssue(projectId, iid, { title });
  }

  /** Sets the weight (paid tiers only); null clears it. */
  async updateWeight(
    projectId: number,
    iid: number,
    weight: number | null,
    expected?: Expected<number | null>,
  ): Promise<void> {
    await this.assertUnchanged(projectId, iid, expected, (raw, started): IssueConflict | null => {
      const current = optInt(raw, "weight");
      return current === started ? null : { field: "weight", current };
    });
    await this.updateIssue(projectId, iid, { weight });
  }

  /**
   * Saves the description unless the issue changed since `expectedUpdatedAt`
   * (throws `IssueChangedError`). GitLab has no conditional update, so an edit
   * landing between the check and the write is not detected.
   */
  async updateDescription(
    projectId: number,
    iid: number,
    description: string,
    expectedUpdatedAt: string,
  ): Promise<void> {
    const current = await this.getIssueEditState(projectId, iid);
    if (Date.parse(expectedUpdatedAt) !== Date.parse(current.updated_at)) {
      throw new IssueChangedError();
    }
    await this.updateIssue(projectId, iid, { description });
  }

  /** Renders Markdown with GitLab's own renderer, so references, emoji and task lists match GitLab. */
  async renderMarkdown(projectId: number, text: string): Promise<string> {
    const project = await jsonObject(await this.request("GET", `/api/v4/projects/${projectId}`, LIVE));
    const response = await this.request("POST", "/api/v4/markdown", {
      json: { text, gfm: true, project: this.str(project, "path_with_namespace") },
      retry: false,
    });
    return this.str(await jsonObject(response), "html");
  }

  /**
   * Links the issue to another one. GitLab Free rejects `blocks` and
   * `is_blocked_by`; its message is passed on as a {@link GitLabRejectionError}.
   */
  async addIssueLink(
    projectId: number,
    iid: number,
    targetProjectId: number,
    targetIid: number,
    linkType: "relates_to" | "blocks" | "is_blocked_by",
  ): Promise<void> {
    await this.rejecting(() =>
      this.request("POST", `/api/v4/projects/${projectId}/issues/${iid}/links`, {
        json: { target_project_id: targetProjectId, target_issue_iid: targetIid, link_type: linkType },
        retry: false,
      }),
    );
  }

  /** Removes a link by its `issue_link_id`. */
  async removeIssueLink(projectId: number, iid: number, issueLinkId: number): Promise<void> {
    await this.request("DELETE", `/api/v4/projects/${projectId}/issues/${iid}/links/${issueLinkId}`, LIVE);
  }

  /** Makes `childIid` (same project) a child of the issue. */
  async addChildItem(projectId: number, iid: number, childIid: number): Promise<void> {
    const parent = await this.workItemGid(projectId, iid);
    const child = await this.workItemGid(projectId, childIid);
    await this.workItemMutation(WORK_ITEM_UPDATE_MUTATION, "workItemUpdate", {
      id: parent,
      hierarchyWidget: { childrenIds: [child] },
    });
  }

  /** Detaches `childIid` from its parent. */
  async removeChildItem(projectId: number, childIid: number): Promise<void> {
    await this.workItemMutation(WORK_ITEM_UPDATE_MUTATION, "workItemUpdate", {
      id: await this.workItemGid(projectId, childIid),
      hierarchyWidget: { parentId: null },
    });
  }

  /**
   * Creates an issue in the project. Empty text, labels and assignees and null fields are left
   * out of the request. A refusal (400, 403, 422) is a {@link GitLabRejectionError} with GitLab's message.
   */
  async createIssue(projectId: number, fields: NewIssueFields): Promise<CreatedIssue> {
    const json: JsonObject = { title: fields.title };
    if (fields.description !== "") json.description = fields.description;
    if (fields.labels.length > 0) json.labels = fields.labels.join(",");
    if (fields.assignee_ids.length > 0) json.assignee_ids = fields.assignee_ids;
    if (fields.milestone_id !== null) json.milestone_id = fields.milestone_id;
    if (fields.due_date !== null) json.due_date = fields.due_date;
    if (fields.weight !== null) json.weight = fields.weight;
    const response = await this.rejecting(() =>
      this.request("POST", `/api/v4/projects/${projectId}/issues`, { json, retry: false }),
    );
    const raw = await jsonObject(response);
    return parsed(() => ({
      id: requireInt(raw, "id"),
      iid: requireInt(raw, "iid"),
      project_id: requireInt(raw, "project_id"),
      web_url: requireString(raw, "web_url"),
    }));
  }

  /** The issue description templates of the project, from its repository's `.gitlab/issue_templates`. */
  async listIssueTemplates(projectId: number): Promise<IssueTemplateRef[]> {
    const rows = await this.pickerRows(`/api/v4/projects/${projectId}/templates/issues`, { per_page: PER_PAGE });
    return parsed(() => rows.map((row) => ({ key: requireString(row, "key"), name: requireString(row, "name") })));
  }

  /** The Markdown of one issue template, by the `key` of {@link listIssueTemplates}. */
  async getIssueTemplate(projectId: number, key: string): Promise<string> {
    const path = `/api/v4/projects/${projectId}/templates/issues/${encodeURIComponent(key)}`;
    const raw = await jsonObject(await this.request("GET", path, LIVE));
    return parsed(() => requireString(raw, "content"));
  }

  /** Creates a task under the issue, in the issue's project. */
  async createChildTask(projectId: number, iid: number, title: string): Promise<void> {
    const parent = await this.workItemGid(projectId, iid);
    const { path_with_namespace: fullPath } = await this.getProject(projectId);
    const typeId = await this.taskTypeId(fullPath);
    await this.workItemMutation(WORK_ITEM_CREATE_MUTATION, "workItemCreate", {
      namespacePath: fullPath,
      title,
      workItemTypeId: typeId,
      hierarchyWidget: { parentId: parent },
    });
  }

  /** The database id of an issue, which its GraphQL gids are built from. */
  private async issueId(projectId: number, iid: number): Promise<number> {
    const raw = await this.getRawIssue(projectId, iid);
    return parsed(() => requireInt(raw, "id"));
  }

  /** The work item gid of an issue: a work item has the id of its issue. */
  private async workItemGid(projectId: number, iid: number): Promise<string> {
    return `gid://gitlab/WorkItem/${await this.issueId(projectId, iid)}`;
  }

  private async taskTypeId(fullPath: string): Promise<string> {
    const data = await this.graphqlWrite(TASK_TYPE_QUERY, { fullPath });
    const namespace = isObject(data.namespace) ? data.namespace : {};
    const first = this.nodes(namespace.workItemTypes)[0];
    if (first === undefined) throw new GitLabRejectionError("This GitLab has no Task work item type.");
    return this.str(first, "id");
  }

  /** Runs a mutation that answers `errors`; GraphQL errors and the payload's `errors` become {@link GitLabRejectionError}. */
  private async workItemMutation(query: string, field: string, input: JsonObject): Promise<void> {
    const data = await this.graphqlWrite(query, { input });
    const result = isObject(data[field]) ? data[field] : null;
    if (result === null) throw shapeError();
    const errors = result.errors;
    if (Array.isArray(errors) && errors.length > 0) {
      throw new GitLabRejectionError(errors.filter((e) => typeof e === "string").join(" "));
    }
  }

  /** Runs a GraphQL request once and returns `data`; `errors` raise a {@link GitLabRejectionError}. */
  private async graphqlWrite(query: string, variables: JsonObject): Promise<JsonObject> {
    const payload = await this.graphql(query, variables, false);
    if (hasErrors(payload)) {
      const errors = Array.isArray(payload.errors) ? payload.errors : [];
      const messages = errors.flatMap((e) => (isObject(e) && typeof e.message === "string" ? [e.message] : []));
      throw new GitLabRejectionError(messages.join(" ") || "GitLab refused the change.");
    }
    if (!isObject(payload.data)) throw shapeError();
    return payload.data;
  }

  /** Passes GitLab's own message on for 400, 403, 409 and 422; a missing message or a bare status text ("403 Forbidden", "Forbidden") stays generic. */
  private async rejecting<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      if (
        error instanceof GitLabApiError &&
        error.status in STATUS_TEXTS &&
        error.detail.trim() !== "" &&
        error.detail !== STATUS_TEXTS[error.status] &&
        !(error.status === 403 && error.detail === "insufficient_scope") &&
        !/^\d{3}\s/.test(error.detail)
      ) {
        throw new GitLabRejectionError(error.detail);
      }
      throw error;
    }
  }

  private async updateIssue(projectId: number, iid: number, data: JsonObject): Promise<void> {
    await this.request("PUT", `/api/v4/projects/${projectId}/issues/${iid}`, { json: data, retry: false });
  }

  /**
   * Reads the issue and lets `conflictOf` compare the one field the editor
   * started from; a returned conflict is thrown. Without `expected` nothing is
   * read. The write that follows is a separate request, so a change landing in
   * between is not detected.
   */
  private async assertUnchanged<T>(
    projectId: number,
    iid: number,
    expected: Expected<T> | undefined,
    conflictOf: (raw: JsonObject, started: T) => IssueConflict | null,
  ): Promise<void> {
    if (expected === undefined) return;
    const raw = await this.getRawIssue(projectId, iid);
    const conflict = parsed(() => conflictOf(raw, expected.value));
    if (conflict !== null) throw new IssueFieldConflictError(conflict);
  }

  private async getRawIssue(projectId: number, iid: number): Promise<JsonObject> {
    return jsonObject(await this.request("GET", `/api/v4/projects/${projectId}/issues/${iid}`, LIVE));
  }

  /** Up to {@link MAX_PICKER_PAGES} pages of a list endpoint. */
  private pickerRows(path: string, params: Record<string, string>): Promise<JsonObject[]> {
    return this.listPages(path, params, MAX_PICKER_PAGES);
  }

  /**
   * Up to `maxPages` pages of a list endpoint. Page 1 reports `X-Total-Pages`,
   * so the remaining pages are requested concurrently; GitLab omits the header
   * above 10,000 rows, and then the pages are followed one by one via `X-Next-Page`.
   * With `lenient`, a row that is not an object is left out instead of failing the list.
   */
  private async listPages(
    path: string,
    params: Record<string, string>,
    maxPages: number,
    lenient = false,
  ): Promise<JsonObject[]> {
    const read = lenient ? jsonObjects : jsonList;
    const fetchPage = (page: string): Promise<Response> =>
      this.request("GET", path, { params: { ...params, page }, retry: false });
    const first = await fetchPage("1");
    const rows = await read(first);
    const total = totalPages(first);
    if (total > 0) {
      const last = Math.min(total, maxPages);
      const rest = await Promise.all(
        Array.from({ length: Math.max(last - 1, 0) }, async (_, i) => read(await fetchPage(String(i + 2)))),
      );
      for (const pageRows of rest) rows.push(...pageRows);
      return rows;
    }
    let page = nextPage(first);
    for (let fetched = 1; page && fetched < maxPages; fetched++) {
      const response = await fetchPage(page);
      rows.push(...(await read(response)));
      page = nextPage(response);
    }
    return rows;
  }

  // ---- Transport ------------------------------------------------------------

  /**
   * Sends one request, retrying on 429 (unless `retry` is false) up to
   * {@link MAX_RETRIES} times after the `Retry-After` delay (seconds, capped at 60). Network failures become
   * `GitLabApiError(502)`. Non-2xx responses are returned to the caller.
   */
  private async send(
    method: string,
    path: string,
    options: {
      json?: unknown;
      params?: Record<string, string | string[]>;
      headers?: Record<string, string>;
      retry?: boolean;
    } = {},
  ): Promise<Response> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(options.params ?? {})) {
      for (const item of Array.isArray(value) ? value : [value]) search.append(key, item);
    }
    const query = search.size > 0 ? `?${search.toString()}` : "";
    const url = `${this.baseUrl}${path}${query}`;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        ...options.headers,
      };
      if (options.json !== undefined) headers["Content-Type"] = "application/json";
      let response: Response;
      try {
        response = await this.fetcher(url, {
          method,
          headers,
          body: options.json === undefined ? undefined : JSON.stringify(options.json),
          signal: this.signal
            ? AbortSignal.any([this.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
            : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "Error";
        throw new GitLabApiError(NETWORK_ERROR_STATUS, `Request failed: ${name}`);
      }
      if (response.status !== 429 || options.retry === false || attempt >= MAX_RETRIES) {
        return response;
      }
      await this.sleep(retryDelayMs(response, attempt));
    }
  }

  private async request(
    method: string,
    path: string,
    options: { json?: unknown; params?: Record<string, string | string[]>; retry?: boolean } = {},
  ): Promise<Response> {
    const response = await this.send(method, path, options);
    if (!response.ok) throw await apiError(response);
    return response;
  }

  /** Pages through a list endpoint, sending `If-None-Match` on the first page. */
  private async listConditional(
    path: string,
    etag: string | null | undefined,
  ): Promise<{ status: "not-modified" } | { status: "ok"; etag: string | null; rows: JsonObject[] }> {
    const rows: JsonObject[] = [];
    let responseEtag: string | null = null;
    let page = "1";
    while (page) {
      const first = page === "1";
      const response = await this.send("GET", path, {
        params: { per_page: PER_PAGE, page },
        headers: first && etag ? { "If-None-Match": etag } : undefined,
      });
      if (first && response.status === 304) return { status: "not-modified" };
      if (!response.ok) throw await apiError(response);
      rows.push(...(await jsonList(response)));
      page = nextPage(response);
      // The ETag validates the first page only, so it is only usable for a one-page list.
      if (first && !page) responseEtag = response.headers.get("ETag");
    }
    return { status: "ok", etag: responseEtag, rows };
  }

  private async graphql(query: string, variables: JsonObject, retry = true): Promise<JsonObject> {
    return jsonObject(
      await this.request("POST", "/api/graphql", { json: { query, variables }, retry }),
    );
  }

  /** Runs a query and returns `data`; GraphQL errors raise `GitLabApiError(502)`. */
  private async graphqlData(query: string, variables: JsonObject): Promise<JsonObject> {
    const payload = await this.graphql(query, variables);
    if (hasErrors(payload) || !isObject(payload.data)) {
      throw new GitLabApiError(NETWORK_ERROR_STATUS, "GraphQL request failed.");
    }
    return payload.data;
  }

  // ---- Issue detail parsing ---------------------------------------------------

  private str(obj: JsonObject, key: string): string {
    const value = obj[key];
    if (typeof value !== "string") throw shapeError();
    return value;
  }

  private absolute(url: string | null): string | null {
    return url?.startsWith("/") ? `${this.baseUrl}${url}` : url;
  }

  private parseUser(raw: JsonObject): GitLabUser {
    const username = this.str(raw, "username");
    return {
      name: firstString(raw.name) ?? username,
      username,
      avatar_url: this.absolute(firstString(raw.avatar_url, raw.avatarUrl)),
      web_url: firstString(raw.web_url, raw.webUrl),
    };
  }

  private parseIssueLink(raw: JsonObject): IssueLink {
    const references = isObject(raw.references) ? raw.references : {};
    return {
      project_id: requireInt(raw, "project_id"),
      iid: requireInt(raw, "iid"),
      title: this.str(raw, "title"),
      state: this.str(raw, "state"),
      web_url: firstString(raw.web_url),
      reference: firstString(references.full) ?? `#${requireInt(raw, "iid")}`,
      link_type: this.str(raw, "link_type"),
      issue_link_id: requireInt(raw, "issue_link_id"),
      assignee: this.parseLinkAssignee(raw),
    };
  }

  private parseLinkAssignee(raw: JsonObject): { name: string; username: string } | null {
    const first = Array.isArray(raw.assignees) ? raw.assignees[0] : raw.assignee;
    if (!isObject(first)) return null;
    const username = firstString(first.username);
    return username ? { name: firstString(first.name) ?? username, username } : null;
  }

  private parseIssueEvents(
    labels: readonly JsonObject[],
    milestones: readonly JsonObject[],
    states: readonly JsonObject[],
  ): IssueEvent[] {
    const base = (raw: JsonObject) => ({
      id: requireInt(raw, "id"),
      created_at: toUtcIso(raw.created_at, "created_at"),
      user: this.parseOptionalUser(raw.user),
    });
    const action = (raw: JsonObject): "add" | "remove" => {
      const value = this.str(raw, "action");
      if (value !== "add" && value !== "remove") throw shapeError();
      return value;
    };
    const events: IssueEvent[] = [];
    for (const raw of labels) {
      const label = isObject(raw.label) ? raw.label : null;
      events.push({
        kind: "label",
        ...base(raw),
        action: action(raw),
        label: label
          ? { name: this.str(label, "name"), color: this.str(label, "color"), text_color: this.str(label, "text_color") }
          : null,
      });
    }
    for (const raw of milestones) {
      const milestone = isObject(raw.milestone) ? raw.milestone : null;
      events.push({
        kind: "milestone",
        ...base(raw),
        action: action(raw),
        milestone: milestone ? { title: this.str(milestone, "title") } : null,
      });
    }
    for (const raw of states) {
      const state = this.str(raw, "state");
      if (state !== "closed" && state !== "reopened") continue;
      const merge = isObject(raw.source_merge_request) ? raw.source_merge_request : null;
      events.push({
        kind: "state",
        ...base(raw),
        state,
        source: merge ? (firstString(merge.reference) ?? `!${requireInt(merge, "iid")}`) : null,
      });
    }
    return events.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  }

  /** A merge request node; `null` when it lacks a usable iid, title or state. */
  private parseMergeRequest(raw: unknown): IssueMergeRequest | null {
    if (!isObject(raw)) return null;
    const iid = typeof raw.iid === "string" && /^\d+$/.test(raw.iid) ? Number(raw.iid) : null;
    const { state } = raw;
    if (iid === null || typeof raw.title !== "string") return null;
    if (state !== "opened" && state !== "closed" && state !== "merged" && state !== "locked") return null;
    const pipeline = isObject(raw.headPipeline) ? firstString(raw.headPipeline.status) : null;
    return {
      iid,
      title: raw.title,
      state,
      draft: raw.draft === true,
      web_url: firstString(raw.webUrl),
      reference: firstString(raw.reference) ?? `!${iid}`,
      full_reference: firstString(raw.fullReference, raw.webUrl) ?? `!${iid}`,
      source_branch: firstString(raw.sourceBranch),
      target_branch: firstString(raw.targetBranch),
      pipeline_status: pipeline === null ? null : pipeline.toLowerCase(),
    };
  }

  /** The nodes of a connection that are objects; a malformed connection is an empty list. */
  private lenientNodes(connection: unknown): unknown[] {
    return isObject(connection) && Array.isArray(connection.nodes) ? connection.nodes : [];
  }

  /**
   * The development, participants and award emoji widgets of the work item, node by node: a
   * malformed node is skipped. Development and participants are `null` when GitLab sent no such
   * widget; the reactions are then empty.
   */
  private parseDevelopmentWidgets(payload: JsonObject): WorkItemWidgets {
    if (hasErrors(payload)) throw shapeError();
    const projects = isObject(payload.data) ? payload.data.projects : null;
    const project: unknown = this.lenientNodes(projects)[0];
    const item: unknown = isObject(project) ? this.lenientNodes(project.workItems)[0] : null;
    const widgets = (isObject(item) && Array.isArray(item.widgets) ? item.widgets : []).filter(isObject);
    const developmentWidget = widgets.find((w) => "closingMergeRequests" in w || "relatedBranches" in w);
    const participantsWidget = widgets.find((w) => "participants" in w);
    const awardsWidget = widgets.find((w) => "awardEmoji" in w);
    let development: IssueDevelopment | null = null;
    if (developmentWidget) {
      const closing = this.lenientNodes(developmentWidget.closingMergeRequests)
        .map((node) => (isObject(node) ? this.parseMergeRequest(node.mergeRequest) : null))
        .filter((mr) => mr !== null);
      const closingIdentities = new Set(closing.map((mr) => mr.full_reference));
      development = {
        closing_merge_requests: closing,
        related_merge_requests: this.lenientNodes(developmentWidget.relatedMergeRequests)
          .map((node) => this.parseMergeRequest(node))
          .filter((mr) => mr !== null)
          .filter((mr) => !closingIdentities.has(mr.full_reference)),
        related_branches: this.lenientNodes(developmentWidget.relatedBranches).flatMap((node) =>
          isObject(node) && typeof node.name === "string"
            ? [{ name: node.name, compare_url: this.absolute(firstString(node.comparePath)) }]
            : [],
        ),
      };
    }
    const participants = participantsWidget
      ? this.lenientNodes(isObject(participantsWidget.participants) ? participantsWidget.participants : null).flatMap((node) => {
          try {
            return isObject(node) ? [this.parseUser(node)] : [];
          } catch {
            return [];
          }
        })
      : null;
    const reactions = awardsWidget ? this.parseReactions(awardsWidget.awardEmoji, this.currentUsername(payload)) : [];
    return { development, participants, reactions };
  }

  private parseAssignees(raw: JsonObject): IssueMember[] {
    return (Array.isArray(raw.assignees) ? raw.assignees : []).map((user: unknown) =>
      this.parseMember(objectOrThrow(user)),
    );
  }

  private parseMember(raw: JsonObject): IssueMember {
    return { ...this.parseUser(raw), id: requireInt(raw, "id") };
  }

  private parseOptionalUser(raw: unknown): GitLabUser | null {
    return isObject(raw) ? this.parseUser(raw) : null;
  }

  private nodes(connection: unknown): JsonObject[] {
    const nodes = isObject(connection) ? connection.nodes : null;
    if (nodes === null || nodes === undefined) return [];
    if (!Array.isArray(nodes) || !nodes.every(isObject)) throw shapeError();
    return nodes;
  }

  /** The username of the token's user from a GraphQL response; `null` when GitLab sent none. */
  private currentUsername(payload: JsonObject): string | null {
    const user = isObject(payload.data) ? payload.data.currentUser : null;
    return isObject(user) ? firstString(user.username) : null;
  }

  /**
   * The awards of a GraphQL `awardEmoji` connection grouped by emoji name, in the order each name was
   * first awarded. A node without a name or a user is skipped.
   */
  private parseReactions(connection: unknown, currentUsername: string | null): IssueReaction[] {
    const groups = new Map<string, IssueReaction>();
    for (const node of this.lenientNodes(connection)) {
      if (!isObject(node)) continue;
      const name = firstString(node.name);
      const username = isObject(node.user) ? firstString(node.user.username) : null;
      if (name === null || username === null) continue;
      let group = groups.get(name);
      if (group === undefined) {
        group = { name, emoji: firstString(node.emoji) ?? `:${name}:`, count: 0, users: [], mine: false };
        groups.set(name, group);
      }
      group.count += 1;
      group.users.push(username);
      if (username === currentUsername) group.mine = true;
    }
    return [...groups.values()];
  }

  /** The notes of a GraphQL `notes` connection, oldest first, with the paging fields. */
  private parseNotes(connection: unknown, includeInternalNotes: boolean, currentUsername: string | null): IssueNotesPage {
    const notes = this.nodes(connection)
      .filter((note) => includeInternalNotes || !note.internal)
      .sort((a, b) => {
        const left = this.str(a, "createdAt");
        const right = this.str(b, "createdAt");
        return left < right ? -1 : left > right ? 1 : 0;
      })
      .map((note) => this.parseNote(note, currentUsername));
    const pageInfo = isObject(connection) && isObject(connection.pageInfo) ? connection.pageInfo : {};
    return {
      notes,
      notes_truncated: Boolean(pageInfo.hasPreviousPage),
      notes_cursor: firstString(pageInfo.startCursor),
    };
  }

  /**
   * One note. Only `id` and `createdAt` are required: a note with an id or a thread this
   * client does not recognise (`LabelNote`, a future subclass) is still shown, but cannot be
   * replied to (`discussion_id` null) or changed (`note_id` null, `can_edit` false).
   */
  private parseNote(note: JsonObject, currentUsername: string | null): IssueNote {
    const id = this.str(note, "id");
    const noteId = NOTE_GID.exec(id)?.[1];
    const discussion = isObject(note.discussion) ? note.discussion : {};
    const discussionId = typeof discussion.id === "string" ? DISCUSSION_GID.exec(discussion.id)?.[1] : undefined;
    const permissions = isObject(note.userPermissions) ? note.userPermissions : {};
    const body = typeof note.body === "string" ? note.body : null;
    return {
      id,
      note_id: noteId === undefined ? null : Number(noteId),
      discussion_id: discussionId ?? null,
      author: this.parseOptionalUser(note.author),
      body: body ?? "",
      body_html: firstString(note.bodyHtml) ?? "",
      system: Boolean(note.system),
      created_at: this.str(note, "createdAt"),
      can_edit: noteId !== undefined && body !== null && permissions.adminNote === true,
      reactions: this.parseReactions(note.awardEmoji, currentUsername),
    };
  }

  private parseIssueDetail(
    projectId: number,
    issue: JsonObject,
    currentUsername: string | null,
    includeInternalNotes: boolean,
    linkedItems: IssueLink[] | null,
    events: IssueEvent[] | null,
    { development, participants, reactions }: WorkItemWidgets,
  ): IssueDetail {
    const { notes, notes_truncated, notes_cursor } = this.parseNotes(issue.notes, includeInternalNotes, currentUsername);
    const milestone = isObject(issue.milestone) ? issue.milestone : {};
    return {
      project_id: projectId,
      iid: Number(issue.iid),
      title: this.str(issue, "title"),
      state: this.str(issue, "state"),
      web_url: firstString(issue.webUrl),
      description_html: firstString(issue.descriptionHtml) ?? "",
      author: this.parseOptionalUser(issue.author),
      assignees: this.nodes(issue.assignees).map((user) => this.parseUser(user)),
      labels: this.nodes(issue.labels).map((label) => ({
        name: this.str(label, "title"),
        color: this.str(label, "color"),
        text_color: this.str(label, "textColor"),
      })),
      milestone: firstString(milestone.title),
      milestone_due_date: firstString(milestone.dueDate),
      created_at: this.str(issue, "createdAt"),
      updated_at: this.str(issue, "updatedAt"),
      closed_at: firstString(issue.closedAt),
      reactions,
      current_username: currentUsername,
      linked_items: linkedItems,
      events,
      development,
      participants,
      notes,
      notes_truncated,
      notes_cursor,
    };
  }
}

/** Port of `GqlClient._parse_response`. */
function parseHierarchy(data: JsonObject): Map<number, WorkItemHierarchy> {
  const results = new Map<number, WorkItemHierarchy>();
  const project = data.project;
  if (!isObject(project)) return results;
  const workItems = isObject(project.workItems) ? project.workItems : {};
  const nodes = Array.isArray(workItems.nodes) ? workItems.nodes : [];
  for (const item of nodes) {
    if (!isObject(item)) continue;
    const type = isObject(item.workItemType) ? item.workItemType.name : undefined;
    let parentId: number | null = null;
    let childIds: number[] = [];
    for (const widget of Array.isArray(item.widgets) ? item.widgets : []) {
      if (!isObject(widget)) continue;
      if ("parent" in widget && isObject(widget.parent)) {
        parentId = Number(widget.parent.iid ?? 0);
      }
      if ("children" in widget) {
        const children = isObject(widget.children) ? widget.children : {};
        childIds = (Array.isArray(children.nodes) ? children.nodes : []).map((child) =>
          Number(isObject(child) ? (child.iid ?? 0) : 0),
        );
      }
    }
    results.set(Number(item.iid ?? 0), {
      work_item_type: typeof type === "string" ? type : "ISSUE",
      parent_id: parentId,
      child_ids: childIds,
    });
  }
  return results;
}
