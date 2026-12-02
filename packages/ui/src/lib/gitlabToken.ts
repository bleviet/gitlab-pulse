const GITLAB_TOKEN_STORAGE_KEY = "insights_gitlab_token";

export function getGitLabToken(): string | null {
  try {
    return localStorage.getItem(GITLAB_TOKEN_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function setGitLabToken(token: string): void {
  try {
    localStorage.setItem(GITLAB_TOKEN_STORAGE_KEY, token);
  } catch {
    // ignore storage restriction
  }
}

export function clearGitLabToken(): void {
  try {
    localStorage.removeItem(GITLAB_TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
}
