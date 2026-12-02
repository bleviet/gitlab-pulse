import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DiscoveredProject, Profile, InsightsHost } from "../lib/host";
import { clearGitLabCache } from "../lib/api";
import type { GitLabAccount } from "../lib/types";

const DEFAULT_SYNC_INTERVAL_MINUTES = 5;
const DEFAULT_GITLAB_URL = "https://gitlab.com";

interface OnboardingModalProps {
  host: InsightsHost;
  /** Profile being edited; absent when adding a new one. */
  initial?: Profile;
  /** First run: there is nothing to go back to, so the dialog cannot be dismissed. */
  required?: boolean;
  /** Switch to the saved profile after saving. */
  activate: boolean;
  onSaved: (profile: Profile) => void;
  onClose?: () => void;
}

function newProfileId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const READ_TOKEN_WARNING = "This token can change GitLab. For a read-only setup, use a read_api token here and enter this one as write token.";
const WRITE_SCOPE_ERROR = "The write token needs the api scope.";
const UNKNOWN_SCOPES_NOTE = "GitLab did not report this token's scopes.";

function ScopeInfo({ account }: { account: GitLabAccount }) {
  return (
    <p className="settings-hint">
      {account.scopes === null
        ? UNKNOWN_SCOPES_NOTE
        : `Scopes: ${account.scopes.length > 0 ? account.scopes.join(", ") : "none"}`}
    </p>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.trim();
  }
}

export function OnboardingModal({
  host,
  initial,
  required = false,
  activate,
  onSaved,
  onClose,
}: OnboardingModalProps) {
  const [kind, setKind] = useState<Profile["kind"]>(initial?.kind ?? "local");
  const [name, setName] = useState(initial?.name ?? "");
  const [gitlabUrl, setGitlabUrl] = useState(initial?.gitlabUrl ?? DEFAULT_GITLAB_URL);
  const [token, setToken] = useState("");
  const [user, setUser] = useState<GitLabAccount | null>(null);
  const [validating, setValidating] = useState(false);
  const [writeToken, setWriteToken] = useState("");
  const [writeUser, setWriteUser] = useState<GitLabAccount | null>(null);
  const [validatingWrite, setValidatingWrite] = useState(false);
  /** What happens to the saved write token: kept, replaced by the typed one, or removed. */
  const [savedWrite, setSavedWrite] = useState<"keep" | "replace" | "remove">("keep");
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<DiscoveredProject[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<number[]>(initial?.projectIds ?? []);
  const [interval, setIntervalMinutes] = useState(
    String(initial?.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES),
  );
  const [serverUrl, setServerUrl] = useState(initial?.serverUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const editing = initial !== undefined;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => opener?.focus();
  }, []);

  /** The inputs as of the latest render, so a slow validation can tell it was overtaken. */
  const current = useRef({ gitlabUrl, token, writeToken });
  current.current = { gitlabUrl, token, writeToken };

  const validate = async () => {
    const [url, secret] = [gitlabUrl.trim(), token];
    const stale = () => current.current.gitlabUrl.trim() !== url || current.current.token !== secret;
    setValidating(true);
    setError(null);
    try {
      const account = await host.validateGitLab(url, secret);
      if (!stale()) setUser(account);
    } catch (err) {
      if (!stale()) {
        setUser(null);
        setError(err instanceof Error ? err.message : "Could not validate the token");
      }
    } finally {
      setValidating(false);
    }
  };

  const validateWrite = async () => {
    const [url, secret] = [gitlabUrl.trim(), writeToken];
    const stale = () => current.current.gitlabUrl.trim() !== url || current.current.writeToken !== secret;
    setValidatingWrite(true);
    setError(null);
    try {
      const account = await host.validateGitLab(url, secret);
      if (!stale()) setWriteUser(account);
    } catch (err) {
      if (!stale()) {
        setWriteUser(null);
        setError(err instanceof Error ? err.message : "Could not validate the write token");
      }
    } finally {
      setValidatingWrite(false);
    }
  };

  const discover = async () => {
    setSearching(true);
    setError(null);
    try {
      setFound(await host.discoverProjects(gitlabUrl.trim(), token, search.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not search projects");
    } finally {
      setSearching(false);
    }
  };

  const toggleProject = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const intervalValue = Number(interval);
  const intervalValid = Number.isInteger(intervalValue) && intervalValue >= 1;
  const hasSavedWrite = initial?.hasWriteToken === true;
  const readHasApi = user?.scopes?.includes("api") === true;
  const writeLacksApi = writeUser !== null && writeUser.scopes !== null && !writeUser.scopes.includes("api");
  const writeReady = writeToken === "" || (writeUser !== null && !writeLacksApi);
  const canSave =
    !saving &&
    (kind === "remote"
      ? serverUrl.trim() !== ""
      : gitlabUrl.trim() !== "" &&
        selected.length > 0 &&
        intervalValid &&
        (token === "" ? editing : user !== null) &&
        writeReady);

  const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");
  const urlChanged =
    editing &&
    kind === "local" &&
    initial?.kind === "local" &&
    !sameUrl(gitlabUrl, initial.gitlabUrl ?? "");
  const urlChangeNotice =
    "Changing the GitLab URL removes this profile's stored issues and rules, because " +
    "they belong to the previous GitLab instance. The next sync downloads everything again.";

  const save = async () => {
    if (urlChanged && !window.confirm(`${urlChangeNotice}\n\nContinue?`)) return;
    const profile: Profile =
      kind === "remote"
        ? {
            id: initial?.id ?? newProfileId(),
            name: name.trim() || hostOf(serverUrl),
            kind,
            serverUrl: serverUrl.trim(),
          }
        : {
            id: initial?.id ?? newProfileId(),
            name: name.trim() || hostOf(gitlabUrl),
            kind,
            gitlabUrl: gitlabUrl.trim(),
            projectIds: selected,
            syncIntervalMinutes: intervalValue,
          };
    setSaving(true);
    setError(null);
    try {
      const readArg = kind === "local" && token ? token : undefined;
      const writeArg =
        kind !== "local"
          ? undefined
          : writeToken !== ""
            ? writeToken
            : savedWrite === "remove"
              ? null
              : undefined;
      if (writeArg === undefined) await host.saveProfile(profile, readArg);
      else await host.saveProfile(profile, readArg, writeArg);
      clearGitLabCache();
      if (activate) await host.switchProfile(profile.id);
      onSaved(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Saving the profile failed");
      setSaving(false);
    }
  };

  const title = required ? "Connect Insights for GitLab" : editing ? "Edit profile" : "Add profile";

  // Portalled: the top bar's backdrop-filter would otherwise become the containing block of the fixed backdrop.
  return createPortal(
    <div className="settings-modal-backdrop">
      <div
        ref={dialogRef}
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !required && !saving && onClose) {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <h3 id="onboarding-title" className="settings-section-title">
          {title}
        </h3>
        {required && (
          <p className="settings-hint">
            Choose where Insights for GitLab reads its data. Each profile keeps its own data and rules.
          </p>
        )}

        {!editing && (
          <div className="insights-segmented" role="group" aria-label="Connection type">
            <button
              type="button"
              aria-pressed={kind === "local"}
              onClick={() => setKind("local")}
            >
              Connect directly to GitLab
            </button>
            <button
              type="button"
              aria-pressed={kind === "remote"}
              onClick={() => setKind("remote")}
            >
              Connect to an Insights server
            </button>
          </div>
        )}

        <div className="settings-field">
          <label htmlFor="onboarding-name">Profile name</label>
          <input
            id="onboarding-name"
            type="text"
            className="settings-input"
            value={name}
            placeholder={kind === "remote" ? "Defaults to the server host" : "Defaults to the GitLab host"}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        {kind === "remote" ? (
          <div className="settings-field">
            <label htmlFor="onboarding-server-url">Server URL</label>
            <input
              id="onboarding-server-url"
              type="url"
              className="settings-input"
              value={serverUrl}
              placeholder="https://insights.example.com"
              onChange={(e) => setServerUrl(e.target.value)}
            />
          </div>
        ) : (
          <>
            <div className="settings-field">
              <label htmlFor="onboarding-gitlab-url">GitLab URL</label>
              <input
                id="onboarding-gitlab-url"
                type="url"
                className="settings-input"
                value={gitlabUrl}
                onChange={(e) => {
                  setGitlabUrl(e.target.value);
                  setUser(null);
                  setWriteUser(null);
                }}
              />
              {urlChanged && <p className="settings-hint">{urlChangeNotice}</p>}
            </div>
            <div className="settings-field">
              <label htmlFor="onboarding-token">Read token</label>
              <div className="onboarding-row">
                <input
                  id="onboarding-token"
                  type="password"
                  className="settings-input"
                  autoComplete="off"
                  value={token}
                  placeholder={editing ? "Leave empty to keep the saved token" : "glpat-..."}
                  onChange={(e) => {
                    setToken(e.target.value);
                    setUser(null);
                  }}
                />
                <button
                  type="button"
                  className="insights-btn-secondary"
                  disabled={validating || token === "" || gitlabUrl.trim() === ""}
                  onClick={() => void validate()}
                >
                  {validating ? "Checking…" : "Validate"}
                </button>
              </div>
              <p className="settings-hint">read_api scope: sync and reading</p>
              {user && (
                <>
                  <p className="settings-hint" role="status">
                    Signed in as {user.name} (@{user.username})
                  </p>
                  <ScopeInfo account={user} />
                  {readHasApi && <p className="settings-hint">{READ_TOKEN_WARNING}</p>}
                </>
              )}
            </div>

            <div className="settings-field">
              <label htmlFor="onboarding-write-token">Write token (optional)</label>
              {hasSavedWrite && savedWrite !== "replace" ? (
                <div className="onboarding-row">
                  {savedWrite === "keep" ? (
                    <>
                      <span className="settings-hint">A write token is saved.</span>
                      <button
                        type="button"
                        className="insights-btn-secondary"
                        onClick={() => setSavedWrite("replace")}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        className="insights-btn-secondary"
                        onClick={() => setSavedWrite("remove")}
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="settings-hint">
                        The saved write token is removed when you save.
                      </span>
                      <button
                        type="button"
                        className="insights-btn-secondary"
                        onClick={() => setSavedWrite("keep")}
                      >
                        Keep it
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="onboarding-row">
                  <input
                    id="onboarding-write-token"
                    type="password"
                    className="settings-input"
                    autoComplete="off"
                    value={writeToken}
                    placeholder="glpat-..."
                    onChange={(e) => {
                      setWriteToken(e.target.value);
                      setWriteUser(null);
                    }}
                  />
                  <button
                    type="button"
                    className="insights-btn-secondary"
                    disabled={validatingWrite || writeToken === "" || gitlabUrl.trim() === ""}
                    onClick={() => void validateWrite()}
                  >
                    {validatingWrite ? "Checking…" : "Validate write token"}
                  </button>
                  {hasSavedWrite && (
                    <button
                      type="button"
                      className="insights-btn-secondary"
                      onClick={() => {
                        setSavedWrite("keep");
                        setWriteToken("");
                        setWriteUser(null);
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              )}
              <p className="settings-hint">
                api scope: creating and editing issues. Without it, the read token is used for changes too.
              </p>
              {writeUser && (
                <>
                  <p className="settings-hint" role="status">
                    Signed in as {writeUser.name} (@{writeUser.username})
                  </p>
                  <ScopeInfo account={writeUser} />
                  {writeLacksApi && (
                    <p className="settings-error-text" role="alert">
                      {WRITE_SCOPE_ERROR}
                    </p>
                  )}
                </>
              )}
            </div>

            <div className="settings-field">
              <label htmlFor="onboarding-search">Projects</label>
              <div className="onboarding-row">
                <input
                  id="onboarding-search"
                  type="text"
                  className="settings-input"
                  value={search}
                  placeholder="Search projects"
                  disabled={user === null}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void discover();
                    }
                  }}
                />
                <button
                  type="button"
                  className="insights-btn-secondary"
                  disabled={user === null || searching}
                  onClick={() => void discover()}
                >
                  {searching ? "Searching…" : "Search"}
                </button>
              </div>
              {found.length > 0 && (
                <ul className="onboarding-projects" aria-label="Matching projects">
                  {found.map((project) => (
                    <li key={project.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.includes(project.id)}
                          onChange={() => toggleProject(project.id)}
                        />
                        <span>{project.path_with_namespace}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <p className="settings-hint">
                {selected.length === 0
                  ? "Select at least one project."
                  : `${selected.length} ${selected.length === 1 ? "project" : "projects"} selected.`}
              </p>
            </div>

            <div className="settings-field">
              <label htmlFor="onboarding-interval">Sync every (minutes)</label>
              <input
                id="onboarding-interval"
                type="number"
                min={1}
                className={`settings-input${intervalValid ? "" : " error"}`}
                value={interval}
                onChange={(e) => setIntervalMinutes(e.target.value)}
              />
            </div>
          </>
        )}

        {error && (
          <p className="settings-error-text" role="alert">
            {error}
          </p>
        )}

        <div className="settings-modal-actions">
          {!required && onClose && (
            <button
              type="button"
              className="insights-btn-secondary"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            className="insights-btn-primary"
            disabled={!canSave}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
