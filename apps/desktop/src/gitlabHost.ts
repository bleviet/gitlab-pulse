/** GitLab calls the host makes for onboarding, before any profile exists. */

import { ApiError } from "./shared";
import type { DiscoveredProject, GitLabUser } from "./shared";

export type GitLabFetch = (url: string, init?: RequestInit) => Promise<Response>;

async function getJson<T>(
  fetcher: GitLabFetch,
  baseUrl: string,
  path: string,
  token: string,
): Promise<T> {
  const base = baseUrl.trim().replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetcher(`${base}${path}`, {
      headers: { "PRIVATE-TOKEN": token, Accept: "application/json" },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ApiError(`Cannot reach GitLab at ${base}: ${reason}`, 502);
  }
  if (response.status === 401) throw new ApiError("GitLab rejected the access token.", 401);
  if (response.status === 403) throw new ApiError("GitLab denied this action for your account.", 403);
  if (!response.ok) throw new ApiError(`GitLab request failed (${response.status}).`, 502);
  return (await response.json()) as T;
}

/** `GET /api/v4/user`: checks the URL and the token together. */
export async function validateGitLab(
  fetcher: GitLabFetch,
  baseUrl: string,
  token: string,
): Promise<GitLabUser> {
  const user = await getJson<{
    name: string;
    username: string;
    avatar_url?: string | null;
    web_url?: string | null;
  }>(fetcher, baseUrl, "/api/v4/user", token);
  return {
    name: user.name,
    username: user.username,
    avatar_url: user.avatar_url ?? null,
    web_url: user.web_url ?? null,
  };
}

/** `GET /api/v4/projects?membership=true&search=`: the projects the user can pick from. */
export async function discoverProjects(
  fetcher: GitLabFetch,
  baseUrl: string,
  token: string,
  search: string,
): Promise<DiscoveredProject[]> {
  const query = new URLSearchParams({
    membership: "true",
    simple: "true",
    per_page: "50",
    order_by: "last_activity_at",
  });
  if (search.trim()) query.set("search", search.trim());
  const projects = await getJson<DiscoveredProject[]>(
    fetcher,
    baseUrl,
    `/api/v4/projects?${query.toString()}`,
    token,
  );
  return projects.map((p) => ({
    id: p.id,
    path_with_namespace: p.path_with_namespace,
    name: p.name,
  }));
}
