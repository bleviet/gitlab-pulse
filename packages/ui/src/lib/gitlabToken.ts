export const GITLAB_TOKEN_STORAGE_KEY = "insights_gitlab_token";

const listeners = new Set<() => void>();

/** Calls `listener` after this tab stored or removed the token; returns the unsubscriber. */
export function subscribeGitLabToken(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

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
  notify();
}

export function clearGitLabToken(): void {
  try {
    localStorage.removeItem(GITLAB_TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
  notify();
}
