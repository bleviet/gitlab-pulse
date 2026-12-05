import type { HttpFetcher } from "../../src/adapters.js";

export const BASE_URL = "https://gitlab.example.com";

export type RestIssueFixture = {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: string[];
  web_url: string;
  assignee: { username: string } | null;
  milestone: { id: number; title: string; due_date: string | null; start_date: string | null } | null;
};

/** `iid` differs from `id` on purpose: hierarchy is keyed by IID. */
export function restIssue(
  projectId: number,
  iid: number,
  updatedAt: string,
  overrides: Partial<RestIssueFixture> = {},
): RestIssueFixture {
  return {
    id: projectId * 1000 + iid,
    iid,
    project_id: projectId,
    title: `Issue ${iid}`,
    description: null,
    state: "opened",
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: updatedAt,
    closed_at: null,
    labels: [],
    web_url: `${BASE_URL}/g/p${projectId}/-/issues/${iid}`,
    assignee: null,
    milestone: null,
    ...overrides,
  };
}

/** A REST merge request of a project list; `id` and `iid` differ on purpose, as for issues. */
export function restMergeRequest(
  projectId: number,
  iid: number,
  updatedAt: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: projectId * 10_000 + iid,
    iid,
    project_id: projectId,
    title: `MR ${iid}`,
    draft: false,
    author: { username: "ann" },
    assignees: [],
    reviewers: [],
    references: { short: `!${iid}`, full: `g/p${projectId}!${iid}` },
    web_url: `${BASE_URL}/g/p${projectId}/-/merge_requests/${iid}`,
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: updatedAt,
    ...overrides,
  };
}

export interface MockHierarchy {
  type: string;
  parentIid: number | null;
  childIids: number[];
}

export interface MockProject {
  id: number;
  path: string;
  name: string;
  issues: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  milestones: Record<string, unknown>[];
  labelsEtag: string | null;
  milestonesEtag: string | null;
  hierarchy: Map<number, MockHierarchy>;
  pageSize: number;
  /** Resource label and state events by issue IID; an existing issue without an entry has none. */
  labelEvents: Map<number, Record<string, unknown>[]>;
  stateEvents: Map<number, Record<string, unknown>[]>;
  eventsPageSize: number;
  /** When set, every REST request for the project fails with this status. */
  failStatus: number | null;
  /** Open merge requests, in any order; the list answers newest update first, with `X-Total`. */
  mergeRequests: Record<string, unknown>[];
  mergeRequestsPageSize: number;
  /** When set, only the merge request list fails with this status (other routes of the project work). */
  mergeRequestsStatus: number | null;
  /** Issues a merge request relates to, by merge request IID. */
  mergeRequestIssues: Map<number, Record<string, unknown>[]>;
  /** An older GitLab: `related_issues` is 404 and `closes_issues` answers. */
  legacyMergeRequestLinks: boolean;
}

export interface LoggedRequest {
  method: string;
  path: string;
  params: URLSearchParams;
  headers: Record<string, string>;
  body: { query?: string; variables?: Record<string, unknown> } | null;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** Second-precision timestamp, as GraphQL `Time` serializes it. */
function gqlTime(iso: string): string {
  return iso.replace(/\.\d{3}Z$/, "Z");
}

/** In-memory stand-in for the GitLab REST and GraphQL endpoints used by the client. */
export class MockGitLab {
  readonly projects = new Map<number, MockProject>();
  readonly requests: LoggedRequest[] = [];
  /** Responds 429 with `Retry-After` to the next `count` requests. */
  rateLimit: { count: number; retryAfter: string | null } | null = null;
  /** Overrides any route; return undefined to fall through. */
  override: ((request: LoggedRequest) => Response | undefined) | null = null;

  addProject(id: number, issues: Record<string, unknown>[], overrides: Partial<MockProject> = {}): MockProject {
    const project: MockProject = {
      id,
      path: `g/p${id}`,
      name: `Project ${id}`,
      issues,
      labels: [],
      milestones: [],
      labelsEtag: null,
      milestonesEtag: null,
      hierarchy: new Map(),
      pageSize: 100,
      labelEvents: new Map(),
      stateEvents: new Map(),
      eventsPageSize: 100,
      failStatus: null,
      mergeRequests: [],
      mergeRequestsPageSize: 100,
      mergeRequestsStatus: null,
      mergeRequestIssues: new Map(),
      legacyMergeRequestLinks: false,
      ...overrides,
    };
    this.projects.set(id, project);
    return project;
  }

  readonly fetch: HttpFetcher = async (url, init) => {
    const parsed = new URL(url);
    const request: LoggedRequest = {
      method: init?.method ?? "GET",
      path: parsed.pathname,
      params: parsed.searchParams,
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    };
    this.requests.push(request);
    if (this.rateLimit && this.rateLimit.count > 0) {
      this.rateLimit.count -= 1;
      const headers: Record<string, string> = {};
      if (this.rateLimit.retryAfter !== null) headers["Retry-After"] = this.rateLimit.retryAfter;
      return json({ message: "Retry later" }, 429, headers);
    }
    return this.override?.(request) ?? this.route(request);
  };

  requestsTo(pattern: RegExp): LoggedRequest[] {
    return this.requests.filter((r) => pattern.test(r.path));
  }

  graphqlRequests(marker: string): LoggedRequest[] {
    return this.requests.filter((r) => r.path === "/api/graphql" && r.body?.query?.includes(marker));
  }

  mergeRequestListRequests(projectId?: number): LoggedRequest[] {
    const pattern = projectId === undefined ? /\/merge_requests$/ : new RegExp(`/projects/${projectId}/merge_requests$`);
    return this.requestsTo(pattern).filter((r) => r.method === "GET");
  }

  issueListRequests(projectId?: number): LoggedRequest[] {
    const pattern = projectId === undefined ? /\/issues$/ : new RegExp(`/projects/${projectId}/issues$`);
    return this.requestsTo(pattern).filter((r) => r.method === "GET");
  }

  private route(request: LoggedRequest): Response {
    if (request.path === "/api/graphql") return this.graphql(request);
    const match = /^\/api\/v4\/projects\/(\d+)(?:\/(.*))?$/.exec(request.path);
    const project = match?.[1] ? this.projects.get(Number(match[1])) : undefined;
    if (!project) return json({ message: "404 Project Not Found" }, 404);
    if (project.failStatus !== null) return json({ message: `${project.failStatus} Forbidden` }, project.failStatus);
    const rest = match?.[2] ?? "";
    if (rest === "") return json({ path_with_namespace: project.path, name: project.name });
    if (rest === "issues") return this.listIssues(project, request);
    const single = /^issues\/(\d+)$/.exec(rest);
    if (single?.[1]) {
      const found = project.issues.find((i) => i.iid === Number(single[1]));
      return found ? json(found) : json({ message: "404 Not found" }, 404);
    }
    const events = /^issues\/(\d+)\/resource_(label|state)_events$/.exec(rest);
    if (events?.[1] && events[2]) {
      const iid = Number(events[1]);
      if (!project.issues.some((i) => i.iid === iid)) return json({ message: "404 Not found" }, 404);
      const rows = (events[2] === "label" ? project.labelEvents : project.stateEvents).get(iid) ?? [];
      return this.page(rows, project.eventsPageSize, request, {});
    }
    if (rest === "merge_requests") return this.listMergeRequests(project, request);
    const links = /^merge_requests\/(\d+)\/(related|closes)_issues$/.exec(rest);
    if (links?.[1] && links[2]) {
      const iid = Number(links[1]);
      const missing = !project.mergeRequests.some((m) => m.iid === iid);
      if (missing || (links[2] === "related" && project.legacyMergeRequestLinks)) {
        return json({ message: "404 Not found" }, 404);
      }
      return this.page(project.mergeRequestIssues.get(iid) ?? [], 100, request, {});
    }
    if (rest === "labels") return this.listConditional(project.labels, project.labelsEtag, request);
    if (rest === "milestones") {
      return this.listConditional(project.milestones, project.milestonesEtag, request);
    }
    return json({ message: "404 Not Found" }, 404);
  }

  private listIssues(project: MockProject, request: LoggedRequest): Response {
    const after = request.params.get("updated_after");
    const iids = request.params.getAll("iids[]").map(Number);
    const rows = project.issues
      .filter((i) => iids.length === 0 || iids.includes(i.iid as number))
      .filter((i) => after === null || Date.parse(i.updated_at as string) >= Date.parse(after))
      .sort((a, b) => Date.parse(a.updated_at as string) - Date.parse(b.updated_at as string));
    return this.page(rows, project.pageSize, request, {});
  }

  private listMergeRequests(project: MockProject, request: LoggedRequest): Response {
    if (project.mergeRequestsStatus !== null) {
      return json({ message: `${project.mergeRequestsStatus} Error` }, project.mergeRequestsStatus);
    }
    const rows = [...project.mergeRequests].sort(
      (a, b) => Date.parse(b.updated_at as string) - Date.parse(a.updated_at as string),
    );
    return this.page(rows, project.mergeRequestsPageSize, request, { "X-Total": String(rows.length) });
  }

  private listConditional(rows: Record<string, unknown>[], etag: string | null, request: LoggedRequest): Response {
    const first = (request.params.get("page") ?? "1") === "1";
    if (first && etag && request.headers["If-None-Match"] === etag) {
      return new Response(null, { status: 304 });
    }
    return this.page(rows, 100, request, etag ? { ETag: etag } : {});
  }

  private page(
    rows: Record<string, unknown>[],
    pageSize: number,
    request: LoggedRequest,
    headers: Record<string, string>,
  ): Response {
    const page = Number(request.params.get("page") ?? "1");
    const slice = rows.slice((page - 1) * pageSize, page * pageSize);
    const hasNext = page * pageSize < rows.length;
    return json(slice, 200, { ...headers, "X-Next-Page": hasNext ? String(page + 1) : "" });
  }

  private byPath(path: string): MockProject | undefined {
    return [...this.projects.values()].find((p) => p.path === path);
  }

  private graphql(request: LoggedRequest): Response {
    const query = request.body?.query ?? "";
    const variables = request.body?.variables ?? {};
    if (query.includes("Preflight")) {
      const data: Record<string, unknown> = {};
      for (const [alias, path] of Object.entries(variables)) {
        const project = this.byPath(path as string);
        if (!project) {
          data[alias] = null;
          continue;
        }
        const newest = project.issues
          .map((i) => i.updated_at as string)
          .sort()
          .at(-1);
        data[alias] = { issues: { nodes: newest ? [{ updatedAt: gqlTime(newest) }] : [] } };
      }
      return json({ data });
    }
    if (query.includes("GetWorkItems")) {
      const project = this.byPath(variables.fullPath as string);
      const iids = (variables.iids as string[]).map(Number);
      const nodes = iids.flatMap((iid) => {
        const h = project?.hierarchy.get(iid);
        if (!h) return [];
        return [
          {
            iid: String(iid),
            workItemType: { name: h.type },
            widgets: [
              { parent: h.parentIid === null ? null : { iid: String(h.parentIid) }, children: { nodes: h.childIids.map((c) => ({ iid: String(c) })) } },
            ],
          },
        ];
      });
      return json({ data: { project: { workItems: { nodes } } } });
    }
    if (query.includes("IssueSweep")) {
      const project = this.byPath(variables.fullPath as string);
      if (!project) return json({ data: { project: null } });
      const start = variables.after ? Number(variables.after) : 0;
      const size = 2;
      const slice = project.issues.slice(start, start + size);
      const end = start + size;
      return json({
        data: {
          project: {
            issues: {
              nodes: slice.map((i) => ({
                id: `gid://gitlab/Issue/${i.id as number}`,
                iid: String(i.iid),
                updatedAt: gqlTime(i.updated_at as string),
              })),
              pageInfo: { hasNextPage: end < project.issues.length, endCursor: String(end) },
            },
          },
        },
      });
    }
    return json({ errors: [{ message: "unknown query" }] });
  }
}
