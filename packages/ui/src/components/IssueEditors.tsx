import { useEffect, useMemo, useState, type InputHTMLAttributes, type ReactNode } from "react";
import {
  ApiError,
  fetchProjectMembers,
  fetchProjectMilestones,
  previewIssueMarkdown,
} from "../lib/api";
import { clearDraft, loadDescriptionDraft, saveDescriptionDraft } from "../lib/drafts";
import type { IssueEditState, IssueItem, IssueMember, IssueMilestone } from "../lib/types";
import { ReferenceTextarea } from "./ReferenceTextarea";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

const SEARCH_DELAY_MS = 250;

interface EditorButtonsProps {
  busy: boolean;
  unchanged: boolean;
  onCancel: () => void;
  onApply: () => void;
}

function EditorButtons({ busy, unchanged, onCancel, onApply }: EditorButtonsProps) {
  return (
    <div className="issue-drawer-row">
      <button type="button" className="pulse-btn-secondary" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
      <button
        type="button"
        className="pulse-btn-primary"
        disabled={busy || unchanged}
        onClick={onApply}
      >
        {busy ? "Saving..." : "Save"}
      </button>
    </div>
  );
}

interface AssigneePickerProps {
  projectId: number;
  current: IssueMember[];
  onApply: (assigneeIds: number[]) => Promise<void>;
  onCancel: () => void;
}

/** Multi-select over the project's members. GitLab decides how many assignees an issue keeps. */
export function AssigneePicker({ projectId, current, onApply, onCancel }: AssigneePickerProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IssueMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<number, IssueMember>>(
    () => new Map(current.map((member) => [member.id, member])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(
      () => {
        fetchProjectMembers(projectId, query.trim())
          .then((members) => {
            if (cancelled) return;
            setResults(members);
            setLoadError(null);
          })
          .catch((err: unknown) => {
            if (!cancelled) setLoadError(errorMessage(err, "Could not load project members"));
          });
      },
      query === "" ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, query]);

  const options = useMemo(() => {
    const found = results ?? [];
    if (query.trim() !== "") return found;
    const foundIds = new Set(found.map((member) => member.id));
    return [...Array.from(selected.values()).filter((m) => !foundIds.has(m.id)), ...found];
  }, [results, selected, query]);

  const currentIds = current.map((member) => member.id);
  const unchanged =
    selected.size === currentIds.length && currentIds.every((id) => selected.has(id));

  const toggle = (member: IssueMember) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(member.id)) next.delete(member.id);
      else next.set(member.id, member);
      return next;
    });
  };

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      // GitLab Free keeps only the first id, so newly ticked members go first and a reassign keeps the new person.
      const added = Array.from(selected.keys()).filter((id) => !currentIds.includes(id));
      await onApply([...added, ...currentIds.filter((id) => selected.has(id))]);
    } catch (err) {
      setError(errorMessage(err, "Could not update assignees"));
      setBusy(false);
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit assignees">
      <input
        type="text"
        className="issue-drawer-input"
        placeholder="Search project members"
        aria-label="Search project members"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {loadError && (
        <span className="issue-drawer-error" role="alert">
          {loadError}
        </span>
      )}
      {results === null && !loadError && <span className="issue-drawer-dim">Loading members...</span>}
      {results !== null && options.length === 0 && (
        <span className="issue-drawer-dim">No active members found.</span>
      )}
      <ul className="issue-label-options">
        {options.map((member) => (
          <li key={member.id}>
            <label className="settings-check">
              <input
                type="checkbox"
                checked={selected.has(member.id)}
                onChange={() => toggle(member)}
              />
              <span>
                {member.name} <span className="issue-drawer-dim">@{member.username}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
      <EditorButtons
        busy={busy}
        unchanged={unchanged}
        onCancel={onCancel}
        onApply={() => void handleApply()}
      />
    </div>
  );
}

interface MilestonePickerProps {
  projectId: number;
  currentId: number | null;
  /** Shown when the current milestone is not among the listed ones. */
  currentTitle: string | null;
  onApply: (milestoneId: number | null) => Promise<void>;
  onCancel: () => void;
}

const lineFeeds = (text: string): string => text.replace(/\r\n?/g, "\n");

function milestoneLabel(milestone: IssueMilestone): string {
  const notes = [
    ...(milestone.from_group ? ["group"] : []),
    ...(milestone.due_date ? [`due ${milestone.due_date}`] : []),
  ];
  return notes.length === 0 ? milestone.title : `${milestone.title} (${notes.join(", ")})`;
}

export function MilestonePicker({
  projectId,
  currentId,
  currentTitle,
  onApply,
  onCancel,
}: MilestonePickerProps) {
  const [milestones, setMilestones] = useState<IssueMilestone[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(currentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjectMilestones(projectId)
      .then((list) => {
        if (!cancelled) setMilestones(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err, "Could not load milestones"));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const active = (milestones ?? []).filter((m) => m.state === "active");
  const closed = (milestones ?? []).filter((m) => m.state === "closed");
  const unlisted =
    currentId !== null && milestones !== null && !milestones.some((m) => m.id === currentId);

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApply(selected);
    } catch (err) {
      setError(errorMessage(err, "Could not update the milestone"));
      setBusy(false);
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit milestone">
      {loadError && (
        <span className="issue-drawer-error" role="alert">
          {loadError}
        </span>
      )}
      {milestones === null && !loadError && (
        <span className="issue-drawer-dim">Loading milestones...</span>
      )}
      <select
        className="issue-drawer-input"
        aria-label="Milestone"
        value={selected === null ? "" : String(selected)}
        disabled={milestones === null && !loadError}
        onChange={(e) => setSelected(e.target.value === "" ? null : Number(e.target.value))}
      >
        <option value="">No milestone</option>
        {unlisted && currentId !== null && (
          <option value={String(currentId)}>{currentTitle ?? `Milestone ${currentId}`}</option>
        )}
        {active.length > 0 && (
          <optgroup label="Active">
            {active.map((m) => (
              <option key={m.id} value={String(m.id)}>
                {milestoneLabel(m)}
              </option>
            ))}
          </optgroup>
        )}
        {closed.length > 0 && (
          <optgroup label="Closed">
            {closed.map((m) => (
              <option key={m.id} value={String(m.id)}>
                {milestoneLabel(m)}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
      <EditorButtons
        busy={busy}
        unchanged={selected === currentId}
        onCancel={onCancel}
        onApply={() => void handleApply()}
      />
    </div>
  );
}

interface ValueEditorProps {
  label: string;
  inputProps: InputHTMLAttributes<HTMLInputElement>;
  /** The saved value as the input shows it; "" when none. */
  current: string;
  /** The value to send for the typed text, or null when it is not valid. */
  parse: (text: string) => string | number | null;
  onApply: (value: string | number | null) => Promise<void>;
  onCancel: () => void;
  failure: string;
}

/** One input with Apply, Clear (sends null) and Cancel, for a single optional field. */
function ValueEditor({ label, inputProps, current, parse, onApply, onCancel, failure }: ValueEditorProps) {
  const [text, setText] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = parse(text);

  const submit = async (value: string | number | null) => {
    setBusy(true);
    setError(null);
    try {
      await onApply(value);
    } catch (err) {
      setError(errorMessage(err, failure));
      setBusy(false);
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label={`Edit ${label.toLowerCase()}`}>
      <input
        {...inputProps}
        className="issue-drawer-input"
        aria-label={label}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
      />
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
      <div className="issue-drawer-row">
        <button type="button" className="pulse-btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="pulse-btn-secondary"
          disabled={busy || current === ""}
          onClick={() => void submit(null)}
        >
          Clear
        </button>
        <button
          type="button"
          className="pulse-btn-primary"
          disabled={busy || parsed === null || text === current}
          onClick={() => void submit(parsed)}
        >
          {busy ? "Saving..." : "Apply"}
        </button>
      </div>
    </div>
  );
}

interface DueDateEditorProps {
  current: string | null;
  onApply: (dueDate: string | null) => Promise<void>;
  onCancel: () => void;
}

export function DueDateEditor({ current, onApply, onCancel }: DueDateEditorProps) {
  return (
    <ValueEditor
      label="Due date"
      inputProps={{ type: "date" }}
      current={current ?? ""}
      parse={(text) => (text === "" ? null : text)}
      onApply={(value) => onApply(value === null ? null : String(value))}
      onCancel={onCancel}
      failure="Could not update the due date"
    />
  );
}

interface WeightEditorProps {
  current: number | null;
  onApply: (weight: number | null) => Promise<void>;
  onCancel: () => void;
}

export function WeightEditor({ current, onApply, onCancel }: WeightEditorProps) {
  return (
    <ValueEditor
      label="Weight"
      inputProps={{ type: "number", min: 0, step: 1 }}
      current={current === null ? "" : String(current)}
      parse={(text) => (/^\d+$/.test(text) ? Number(text) : null)}
      onApply={(value) => onApply(value === null ? null : Number(value))}
      onCancel={onCancel}
      failure="Could not update the weight"
    />
  );
}

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; html: string }
  | { status: "error"; message: string };

interface MarkdownFieldProps {
  /** Names the field for assistive technology: "Description" gives "Description view" and "Description preview". */
  label: string;
  placeholder: string;
  rows: number;
  className: string;
  value: string;
  onChange: (value: string) => void;
  projectId: number;
  issues: IssueItem[];
  /** Renders GitLab's HTML for the preview tab, so it goes through the same sanitizing as the description. */
  renderPreview: (html: string) => ReactNode;
  onSubmitShortcut?: () => void;
}

/** A Markdown textarea with GitLab reference suggestions and an Edit/Preview switch rendered by GitLab. */
export function MarkdownField({
  label,
  placeholder,
  rows,
  className,
  value,
  onChange,
  projectId,
  issues,
  renderPreview,
  onSubmitShortcut,
}: MarkdownFieldProps) {
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });

  useEffect(() => {
    if (mode !== "preview") return;
    if (value.trim() === "") {
      setPreview({ status: "idle" });
      return;
    }
    let cancelled = false;
    setPreview({ status: "loading" });
    previewIssueMarkdown(projectId, value)
      .then(({ html }) => {
        if (!cancelled) setPreview({ status: "ready", html });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreview({ status: "error", message: errorMessage(err, "Could not render the preview") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode, value, projectId]);

  return (
    <>
      <div className="pulse-segmented compact" role="group" aria-label={`${label} view`}>
        <button type="button" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>
          Edit
        </button>
        <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
          Preview
        </button>
      </div>
      {mode === "edit" ? (
        <ReferenceTextarea
          className={className}
          rows={rows}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          projectId={projectId}
          issues={issues}
          onSubmitShortcut={onSubmitShortcut}
        />
      ) : (
        <div className="issue-description-preview" aria-label={`${label} preview`}>
          {preview.status === "idle" && <p className="issue-drawer-dim">Nothing to preview.</p>}
          {preview.status === "loading" && <p className="issue-drawer-dim">Rendering preview...</p>}
          {preview.status === "error" && (
            <span className="issue-drawer-error" role="alert">
              {preview.message}
            </span>
          )}
          {preview.status === "ready" && renderPreview(preview.html)}
        </div>
      )}
    </>
  );
}

interface DescriptionEditorProps {
  projectId: number;
  iid: number;
  /** The dashboard's issues, offered when typing `#`. */
  issues: IssueItem[];
  /** The latest raw description and `updated_at`; the save is checked against the one loaded when editing began. */
  state: IssueEditState;
  /** Renders GitLab's HTML for the preview tab, so it goes through the same sanitizing as the description. */
  renderPreview: (html: string) => ReactNode;
  onApply: (description: string, updatedAt: string) => Promise<void>;
  /** Drops the draft and loads the issue again; offered after a conflict. */
  onReload: () => void;
  onCancel: () => void;
}

export function DescriptionEditor({
  projectId,
  iid,
  issues,
  state,
  renderPreview,
  onApply,
  onReload,
  onCancel,
}: DescriptionEditorProps) {
  const [restored] = useState(() => loadDescriptionDraft(projectId, iid));
  // A restored draft is saved against the `updated_at` it was written for, so a change made in GitLab since
  // then ends in a conflict instead of being overwritten.
  const [pinned, setPinned] = useState(restored !== null && restored.updatedAt !== state.updated_at);
  const [base, setBase] = useState({
    description: state.description,
    updatedAt: restored?.updatedAt ?? state.updated_at,
  });
  const [draft, setDraft] = useState(restored?.text ?? state.description);
  const [showRestored, setShowRestored] = useState(
    restored !== null && lineFeeds(restored.text) !== lineFeeds(state.description),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);

  // A save elsewhere in Pulse (a comment, a label) moves `updated_at`; the draft is still based on the
  // same text, so the check follows it. A changed text keeps the loaded `updated_at` and ends in a conflict.
  useEffect(() => {
    if (!pinned && lineFeeds(state.description) === lineFeeds(base.description)) {
      setBase((prev) => ({ ...prev, updatedAt: state.updated_at }));
    }
  }, [state, base.description, pinned]);

  useEffect(() => {
    if (lineFeeds(draft) === lineFeeds(base.description)) clearDraft("description", projectId, iid);
    else saveDescriptionDraft(projectId, iid, draft, base.updatedAt);
  }, [draft, base, projectId, iid]);

  const discardDraft = () => {
    clearDraft("description", projectId, iid);
    setBase({ description: state.description, updatedAt: state.updated_at });
    setPinned(false);
    setDraft(state.description);
    setShowRestored(false);
  };

  const handleCancel = () => {
    clearDraft("description", projectId, iid);
    onCancel();
  };

  const handleReload = () => {
    clearDraft("description", projectId, iid);
    onReload();
  };

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApply(draft, base.updatedAt);
      clearDraft("description", projectId, iid);
    } catch (err) {
      setError({
        message: errorMessage(err, "Could not save the description"),
        conflict: err instanceof ApiError && err.status === 409,
      });
      setBusy(false);
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit description">
      {showRestored && (
        <span className="issue-drawer-dim">
          Restored unsaved draft.{" "}
          <button type="button" className="issue-drawer-link" onClick={discardDraft}>
            Discard
          </button>
        </span>
      )}
      <MarkdownField
        label="Description"
        placeholder="Write in Markdown"
        rows={10}
        className="issue-drawer-input issue-description-input"
        value={draft}
        onChange={setDraft}
        projectId={projectId}
        issues={issues}
        renderPreview={renderPreview}
      />
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error.message}
          {error.conflict && (
            <>
              {" "}
              <button type="button" className="issue-drawer-link" onClick={handleReload}>
                Reload
              </button>
            </>
          )}
        </span>
      )}
      <EditorButtons
        busy={busy}
        unchanged={lineFeeds(draft) === lineFeeds(base.description)}
        onCancel={handleCancel}
        onApply={() => void handleApply()}
      />
    </div>
  );
}
