import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, clearGitLabCache, fetchGitLabUser } from "../lib/api";
import { clearGitLabToken, getGitLabToken, setGitLabToken } from "../lib/gitlabToken";
import type { GitLabUser } from "../lib/types";

export interface GitLabAccount {
  token: string | null;
  user: GitLabUser | null;
  /** The scopes GitLab reports for the token in use; null when unknown. */
  scopes: string[] | null;
  canWrite: boolean;
  usingDefault: boolean;
  connect: (token: string) => Promise<void>;
  disconnect: () => void;
}

export function useGitLabAccount(serverWriteEnabled: boolean): GitLabAccount {
  const [token, setToken] = useState<string | null>(getGitLabToken);
  const [user, setUser] = useState<GitLabUser | null>(null);
  const [scopes, setScopes] = useState<string[] | null>(null);
  const usingDefault = !token && serverWriteEnabled;

  useEffect(() => {
    const stored = getGitLabToken();
    if (!stored && !serverWriteEnabled) return;
    let cancelled = false;
    fetchGitLabUser(stored)
      .then((profile) => {
        if (!cancelled && getGitLabToken() === stored) {
          setUser(profile);
          setScopes(profile.scopes ?? null);
        }
      })
      .catch((err: unknown) => {
        if (
          !cancelled &&
          stored &&
          err instanceof ApiError &&
          err.status === 401 &&
          getGitLabToken() === stored
        ) {
          clearGitLabToken();
          setToken(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, serverWriteEnabled]);

  const connect = useCallback(async (nextToken: string) => {
    clearGitLabCache();
    const profile = await fetchGitLabUser(nextToken);
    setGitLabToken(nextToken);
    setToken(nextToken);
    setUser(profile);
    setScopes(profile.scopes ?? null);
  }, []);

  const disconnect = useCallback(() => {
    clearGitLabCache();
    clearGitLabToken();
    setToken(null);
    setUser(null);
    setScopes(null);
  }, []);

  return { token, user, scopes, canWrite: Boolean(token || serverWriteEnabled), usingDefault, connect, disconnect };
}

const DRAWER_HINT = (
  <>
    Comment and change labels as yourself with a personal access token that has the <code>api</code>{" "}
    scope. It stays in this browser.
  </>
);

/** `hint` says what the token is for; it defaults to the issue drawer's wording. */
export function ConnectForm({
  account,
  onCancel,
  hint = DRAWER_HINT,
  title = "Connect GitLab account",
  submitLabel = "Connect",
}: {
  account: GitLabAccount;
  onCancel?: () => void;
  hint?: ReactNode;
  title?: string;
  submitLabel?: string;
}) {
  const inputId = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await account.connect(trimmed);
      setValue("");
      onCancel?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect to GitLab");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="issue-drawer-connect" onSubmit={(e) => void handleSubmit(e)}>
      <label htmlFor={inputId}>{title}</label>
      <p className="issue-drawer-dim">{hint}</p>
      <div className="issue-drawer-row">
        <input
          id={inputId}
          type="password"
          className="issue-drawer-input"
          autoComplete="off"
          placeholder="Personal access token"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="insights-btn-secondary" disabled={busy || !value.trim()}>
          {busy ? "Connecting..." : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="issue-drawer-link" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}
