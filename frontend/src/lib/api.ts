import type {
  AdminJobResponse,
  AdminStatusResponse,
  DashboardPayload,
  GitLabUser,
  IssueDetail,
  IssueLabel,
  ProjectSyncResponse,
  RuleDeleteResponse,
  RuleProblem,
  RulePreviewResponse,
  RuleSaveResponse,
  RuleSetBody,
  RuleSetsResponse,
  RuleTextResponse,
  RuleVersionResponse,
  RuleVersionsResponse,
} from "./types";
import { getGitLabToken } from "./gitlabToken";

export class ApiError extends Error {
  readonly status: number;
  readonly problems: RuleProblem[];

  constructor(message: string, status: number, problems: RuleProblem[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.problems = problems;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let problems: RuleProblem[] = [];
    try {
      const body = (await response.json()) as {
        detail?: string | { message?: string; problems?: RuleProblem[] };
      };
      if (typeof body.detail === "string" && body.detail) {
        message = body.detail;
      } else if (body.detail && typeof body.detail === "object") {
        if (body.detail.message) message = body.detail.message;
        if (Array.isArray(body.detail.problems)) problems = body.detail.problems;
      }
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, response.status, problems);
  }
  return (await response.json()) as T;
}

export const IS_DEMO = import.meta.env.MODE === "demo";

export function fetchDashboard(): Promise<DashboardPayload> {
  if (IS_DEMO) {
    return requestJson<DashboardPayload>(`${import.meta.env.BASE_URL}demo-data/dashboard.json`);
  }
  return requestJson<DashboardPayload>("/api/dashboard");
}

export function fetchAdminStatus(): Promise<AdminStatusResponse> {
  return requestJson<AdminStatusResponse>("/api/admin/status");
}

export function adminLogin(password: string): Promise<AdminStatusResponse> {
  return requestJson<AdminStatusResponse>("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
}

export function adminLogout(): Promise<AdminStatusResponse> {
  return requestJson<AdminStatusResponse>("/api/admin/logout", {
    method: "POST",
  });
}

export function runCollector(): Promise<AdminJobResponse> {
  return requestJson<AdminJobResponse>("/api/admin/run/collector", {
    method: "POST",
  });
}

export function runProcessor(): Promise<AdminJobResponse> {
  return requestJson<AdminJobResponse>("/api/admin/run/processor", {
    method: "POST",
  });
}

export function clearDashboardCache(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/api/admin/clear-cache", {
    method: "POST",
  });
}

export function fetchRules(): Promise<RuleSetsResponse> {
  return requestJson<RuleSetsResponse>("/api/rules");
}

export function saveRuleSet(
  name: string,
  revision: string,
  rule: RuleSetBody,
): Promise<RuleSaveResponse> {
  return requestJson<RuleSaveResponse>(`/api/admin/rules/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: JSON.stringify({ revision, rule }),
  });
}

export function previewRuleSet(
  name: string,
  rule: RuleSetBody,
  signal?: AbortSignal,
): Promise<RulePreviewResponse> {
  return requestJson<RulePreviewResponse>(
    `/api/admin/rules/${encodeURIComponent(name)}/preview`,
    { method: "POST", body: JSON.stringify({ rule }), signal },
  );
}

export function createRuleSet(rule: RuleSetBody): Promise<RuleSaveResponse> {
  return requestJson<RuleSaveResponse>("/api/admin/rules", {
    method: "POST",
    body: JSON.stringify({ rule }),
  });
}

export function deleteRuleSet(name: string, revision: string): Promise<RuleDeleteResponse> {
  return requestJson<RuleDeleteResponse>(
    `/api/admin/rules/${encodeURIComponent(name)}?revision=${encodeURIComponent(revision)}`,
    { method: "DELETE" },
  );
}

export function fetchRuleVersions(name: string): Promise<RuleVersionsResponse> {
  return requestJson<RuleVersionsResponse>(
    `/api/admin/rules/${encodeURIComponent(name)}/versions`,
  );
}

export function fetchRuleVersion(name: string, id: string): Promise<RuleVersionResponse> {
  return requestJson<RuleVersionResponse>(
    `/api/admin/rules/${encodeURIComponent(name)}/versions/${encodeURIComponent(id)}`,
  );
}

export function fetchRuleText(name: string): Promise<RuleTextResponse> {
  return requestJson<RuleTextResponse>(`/api/rules/${encodeURIComponent(name)}/text`);
}

export function saveRuleText(
  name: string,
  revision: string,
  text: string,
): Promise<RuleSaveResponse> {
  return requestJson<RuleSaveResponse>(`/api/admin/rules/${encodeURIComponent(name)}/text`, {
    method: "PUT",
    body: JSON.stringify({ revision, text }),
  });
}

function gitLabHeaders(token: string | null = getGitLabToken()): Record<string, string> {
  return token ? { "X-GitLab-Token": token } : {};
}

function issuePath(projectId: number, iid: number): string {
  return `/api/gitlab/projects/${projectId}/issues/${iid}`;
}

export function fetchGitLabUser(token?: string | null): Promise<GitLabUser> {
  return requestJson<GitLabUser>("/api/gitlab/user", {
    headers: token ? gitLabHeaders(token) : {},
  });
}

export function fetchIssueDetail(
  projectId: number,
  iid: number,
  signal?: AbortSignal,
): Promise<IssueDetail> {
  return requestJson<IssueDetail>(issuePath(projectId, iid), {
    headers: gitLabHeaders(),
    signal,
  });
}

export async function fetchIssueUpload(
  projectId: number,
  secret: string,
  filename: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetch(
    `/api/gitlab/projects/${projectId}/uploads/${secret}/${encodeURIComponent(filename)}`,
    { headers: gitLabHeaders(), signal },
  );
  if (!response.ok) {
    throw new ApiError(`Request failed (${response.status})`, response.status);
  }
  return response.blob();
}

export function fetchProjectLabels(projectId: number): Promise<IssueLabel[]> {
  return requestJson<IssueLabel[]>(`/api/gitlab/projects/${projectId}/labels`, {
    headers: gitLabHeaders(),
  });
}

export function postIssueNote(
  projectId: number,
  iid: number,
  body: string,
): Promise<IssueDetail> {
  return requestJson<IssueDetail>(`${issuePath(projectId, iid)}/notes`, {
    method: "POST",
    headers: gitLabHeaders(),
    body: JSON.stringify({ body }),
  });
}

export function updateIssueLabels(
  projectId: number,
  iid: number,
  add: string[],
  remove: string[],
): Promise<IssueDetail> {
  return requestJson<IssueDetail>(`${issuePath(projectId, iid)}/labels`, {
    method: "PUT",
    headers: gitLabHeaders(),
    body: JSON.stringify({ add, remove }),
  });
}

export function syncProject(projectId: number): Promise<ProjectSyncResponse> {
  return requestJson<ProjectSyncResponse>(`/api/gitlab/projects/${projectId}/sync`, {
    method: "POST",
    headers: gitLabHeaders(),
  });
}
