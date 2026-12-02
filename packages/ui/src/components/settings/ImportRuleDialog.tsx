import { useEffect, useRef, useState } from "react";
import { ApiError, previewRuleImport } from "../../lib/api";
import { isValidRuleName, ruleNameFromFile } from "../../lib/ruleFile";
import { changedGroups, formatDelta } from "../../lib/ruleImpact";
import type { ImpactSummary, RuleProblem } from "../../lib/types";
import { TextField } from "./TextField";

const PREVIEW_DELAY_MS = 400;

interface ImportRuleDialogProps {
  /** Rule set names in use, including files that fail to load (they are replaced too). */
  existingNames: string[];
  busy: boolean;
  problems: RuleProblem[];
  error: string | null;
  onImport: (name: string, text: string) => void;
  onSessionExpired: () => void;
  onClose: () => void;
}

interface PreviewState {
  status: "idle" | "loading" | "ready" | "error";
  impact: ImpactSummary | null;
  problems: RuleProblem[];
  error: string | null;
  blocking: boolean;
}

const IDLE: PreviewState = { status: "idle", impact: null, problems: [], error: null, blocking: false };

export function ImportRuleDialog({
  existingNames,
  busy,
  problems,
  error,
  onImport,
  onSessionExpired,
  onClose,
}: ImportRuleDialogProps) {
  const [name, setName] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>(IDLE);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const sessionExpiredRef = useRef(onSessionExpired);
  sessionExpiredRef.current = onSessionExpired;

  const trimmed = name.trim();
  const nameValid = isValidRuleName(trimmed);
  const replaces = existingNames.includes(trimmed);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => opener?.focus();
  }, []);

  useEffect(() => {
    if (text === null || !nameValid) {
      setPreview(IDLE);
      return;
    }
    const controller = new AbortController();
    setPreview({ ...IDLE, status: "loading" });
    const timer = setTimeout(() => {
      previewRuleImport(trimmed, text, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setPreview({
            status: "ready",
            impact: res.impact,
            problems: res.problems,
            error: null,
            blocking: res.problems.length > 0,
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof ApiError && err.status === 401) sessionExpiredRef.current();
          setPreview({
            status: "error",
            impact: null,
            problems: err instanceof ApiError ? err.problems : [],
            error: err instanceof Error ? err.message : "Could not calculate the effect",
            blocking: err instanceof ApiError && err.status === 422,
          });
        });
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, trimmed, nameValid]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setReadError(null);
    try {
      setText(await file.text());
      setFileName(file.name);
      setName(ruleNameFromFile(file.name));
    } catch {
      setText(null);
      setFileName(null);
      setReadError("The file could not be read.");
    }
  };

  const shownError = error ?? preview.error;
  const shownProblems = error ? problems : preview.problems;
  const groups = preview.impact ? changedGroups(preview.impact) : [];

  return (
    <div className="settings-modal-backdrop">
      <div
        ref={dialogRef}
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-import-title"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <h3 id="settings-import-title" className="settings-section-title">
          Import rules (YAML)
        </h3>
        <p className="settings-hint">
          The file is checked like a saved rule set. It becomes a copy: later changes to the
          source file do not reach this instance.
        </p>
        <div className="settings-field">
          <label htmlFor="settings-import-file">YAML file</label>
          <input
            id="settings-import-file"
            type="file"
            accept=".yaml,.yml,text/yaml"
            disabled={busy}
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          {fileName && <p className="settings-hint">{fileName}</p>}
        </div>
        <TextField
          id="settings-import-name"
          label="Rule set name"
          value={name}
          problem={
            trimmed !== "" && !nameValid
              ? "Use lowercase letters, digits, '-' and '_'."
              : undefined
          }
          hint={
            replaces
              ? `This replaces the rule set "${trimmed}". The current file stays available under Earlier versions.`
              : undefined
          }
          onChange={setName}
        />

        {preview.status === "loading" && (
          <p className="settings-hint" role="status">
            Calculating the effect…
          </p>
        )}
        {preview.status === "ready" && preview.impact && (
          <div className="import-impact" role="status" aria-label="Effect of the import">
            <p className="settings-hint">
              Affects {preview.impact.total_issues}{" "}
              {preview.impact.total_issues === 1 ? "issue" : "issues"} in{" "}
              {preview.impact.project_ids.length}{" "}
              {preview.impact.project_ids.length === 1 ? "project" : "projects"}.
              {groups.length === 0 && " No counts change."}
            </p>
            {groups.map((group) => (
              <div key={group.title}>
                <span className="settings-field-label">{group.title}</span>
                <ul className="import-impact-rows">
                  {group.rows
                    .filter((row) => row.delta !== 0)
                    .map((row) => (
                      <li key={row.key}>
                        {row.label}: {row.before} → {row.after} ({formatDelta(row.delta)})
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        {readError && (
          <p className="settings-error-text" role="alert">
            {readError}
          </p>
        )}
        {shownError && (
          <div role="alert">
            <p className="settings-error-text">{shownError}</p>
            {shownProblems.length > 0 && (
              <ul className="settings-problem-list settings-error-text">
                {shownProblems.map((p, i) => (
                  <li key={i}>
                    <code>{p.path}</code>: {p.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="settings-modal-actions">
          <button type="button" className="insights-btn-secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="insights-btn-primary"
            disabled={
              busy || text === null || !nameValid || preview.status === "loading" || preview.blocking
            }
            onClick={() => text !== null && onImport(trimmed, text)}
          >
            {busy ? "Importing…" : replaces ? "Replace" : "Import"}
          </button>
        </div>
      </div>
    </div>
  );
}
