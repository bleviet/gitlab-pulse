import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ApiError,
  fetchProjectMembers,
  fetchProjectMilestones,
  previewIssueMarkdown,
} from "../lib/api";
import { clearDraft, loadDescriptionDraft, saveDescriptionDraft } from "../lib/drafts";
import type { IssueEditState, IssueItem, IssueMember, IssueMilestone, LinkType } from "../lib/types";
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

interface TitleEditorProps {
  current: string;
  onApply: (title: string) => Promise<void>;
  onCancel: () => void;
}

/** The issue title in an input: Enter saves, Escape cancels. GitLab titles run 1 to 255 characters. */
export function TitleEditor({ current, onApply, onCancel }: TitleEditorProps) {
  const [text, setText] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const title = text.trim();
  const unchanged = title === "" || title === current;

  // The input is disabled while saving and loses focus; give it back when the save failed.
  useEffect(() => {
    if (error && !busy) inputRef.current?.focus();
  }, [error, busy]);

  const submit = async () => {
    if (busy || unchanged) return;
    setBusy(true);
    setError(null);
    try {
      await onApply(title);
    } catch (err) {
      setError(errorMessage(err, "Could not update the title"));
      setBusy(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape" && !busy) {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit title">
      <input
        ref={inputRef}
        className="issue-drawer-input"
        aria-label="Title"
        value={text}
        maxLength={255}
        disabled={busy}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      <FormError message={error} />
      <EditorButtons busy={busy} unchanged={unchanged} onCancel={onCancel} onApply={() => void submit()} />
    </div>
  );
}

const MAX_PICKER_RESULTS = 8;

/** Issues whose `#iid` starts with the typed number (a leading `#` is ignored) or whose title contains the text. */
export function matchIssues(issues: readonly IssueItem[], query: string): IssueItem[] {
  const text = query.trim().replace(/^#/, "").toLowerCase();
  return issues
    .filter((i) => text === "" || String(i.iid).startsWith(text) || i.title.toLowerCase().includes(text))
    .slice(0, MAX_PICKER_RESULTS);
}

interface IssuePickerProps {
  label: string;
  candidates: readonly IssueItem[];
  /** The drawer's project; issues of other projects are tagged with their project id. */
  projectId: number;
  selected: IssueItem | null;
  onSelect: (issue: IssueItem | null) => void;
  disabled: boolean;
}

/** A search box over the dashboard's issues with a keyboard-navigable list of at most eight matches. */
function IssuePicker({ label, candidates, projectId, selected, onSelect, disabled }: IssuePickerProps) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const shown = useMemo(
    () => (open && selected === null ? matchIssues(candidates, query) : []),
    [open, selected, candidates, query],
  );
  const showList = open && selected === null;
  const activeIndex = Math.min(active, Math.max(shown.length - 1, 0));
  const optionId = (index: number) => `${listId}-option-${index}`;

  const choose = (issue: IssueItem) => {
    onSelect(issue);
    setOpen(false);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!showList) {
        setOpen(true);
        return;
      }
      if (shown.length > 0) setActive((activeIndex + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
    } else if (e.key === "Enter" && showList && shown[activeIndex]) {
      e.preventDefault();
      choose(shown[activeIndex]);
    } else if (e.key === "Escape" && showList) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="reference-suggest-wrap">
      <input
        type="text"
        role="combobox"
        className="issue-drawer-input"
        placeholder="Search by #number or title"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList && shown.length > 0 ? optionId(activeIndex) : undefined}
        value={selected ? `#${selected.iid} ${selected.title}` : query}
        disabled={disabled}
        onChange={(e) => {
          onSelect(null);
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKeyDown}
      />
      {showList && (
        <ul
          className="reference-suggest"
          id={listId}
          role="listbox"
          aria-label={`${label} results`}
          onMouseDown={(e) => e.preventDefault()}
        >
          {shown.map((issue, index) => (
            <li
              key={issue.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === activeIndex}
              className="reference-suggest-option"
              onMouseDown={(e) => {
                e.preventDefault();
                choose(issue);
              }}
            >
              <span className="reference-suggest-primary">#{issue.iid}</span>
              <span className="reference-suggest-secondary">
                {issue.title}
                {issue.project_id !== projectId && ` (project ${issue.project_id})`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {showList && shown.length === 0 && <p className="issue-drawer-dim">No matching issues.</p>}
    </div>
  );
}

const LINK_TYPE_OPTIONS: { value: LinkType; label: string }[] = [
  { value: "relates_to", label: "Relates to" },
  { value: "blocks", label: "Blocks" },
  { value: "is_blocked_by", label: "Is blocked by" },
];

/** Runs an add action, keeping the form open with the message when GitLab refuses it. */
function useFormAction(fallback: string, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (err) {
      setError(errorMessage(err, fallback));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function FormError({ message }: { message: string | null }) {
  return message === null ? null : (
    <span className="issue-drawer-error" role="alert">
      {message}
    </span>
  );
}

const FREE_TIER_LINK_MESSAGE = "link_type does not have a valid value";
const PREMIUM_LINK_MESSAGE = "Blocks and Is blocked by links need GitLab Premium or Ultimate.";

interface AddLinkFormProps {
  projectId: number;
  candidates: readonly IssueItem[];
  onAdd: (target: IssueItem, linkType: LinkType) => Promise<void>;
  onClose: () => void;
}

/** Link type and target issue; GitLab Free refuses blocking links and its message is shown here. */
export function AddLinkForm({ projectId, candidates, onAdd, onClose }: AddLinkFormProps) {
  const [linkType, setLinkType] = useState<LinkType>("relates_to");
  const [target, setTarget] = useState<IssueItem | null>(null);
  const { busy, error, run } = useFormAction("Could not add the link", onClose);

  const add = async (issue: IssueItem) => {
    try {
      await onAdd(issue, linkType);
    } catch (err) {
      // GitLab Free answers a blocking link with this wording instead of naming the license.
      if (linkType !== "relates_to" && errorMessage(err, "") === FREE_TIER_LINK_MESSAGE) {
        throw new Error(PREMIUM_LINK_MESSAGE);
      }
      throw err;
    }
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Add linked item">
      <select
        className="issue-drawer-input"
        aria-label="Link type"
        value={linkType}
        disabled={busy}
        onChange={(e) => setLinkType(e.target.value as LinkType)}
      >
        {LINK_TYPE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <IssuePicker
        label="Issue to link"
        candidates={candidates}
        projectId={projectId}
        selected={target}
        onSelect={setTarget}
        disabled={busy}
      />
      <FormError message={error} />
      <div className="issue-drawer-row">
        <button type="button" className="pulse-btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="pulse-btn-primary"
          disabled={busy || target === null}
          onClick={() => target && void run(() => add(target))}
        >
          {busy ? "Adding..." : "Add link"}
        </button>
      </div>
    </div>
  );
}

interface AddChildFormProps {
  projectId: number;
  candidates: readonly IssueItem[];
  onAdd: (child: IssueItem) => Promise<void>;
  onCreate: (title: string) => Promise<void>;
  onClose: () => void;
}

const MAX_TITLE_LENGTH = 255;

/** Creates a task under the issue or attaches an existing issue of the same project. */
export function AddChildForm({ projectId, candidates, onAdd, onCreate, onClose }: AddChildFormProps) {
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [title, setTitle] = useState("");
  const [child, setChild] = useState<IssueItem | null>(null);
  const { busy, error, run } = useFormAction("Could not add the child item", onClose);
  const trimmed = title.trim();

  return (
    <div className="issue-edit-panel" role="group" aria-label="Add child item">
      <div className="pulse-segmented compact" role="group" aria-label="Child item source">
        {(["new", "existing"] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={mode === choice}
            disabled={busy}
            onClick={() => setMode(choice)}
          >
            {choice === "new" ? "New task" : "Existing"}
          </button>
        ))}
      </div>
      {mode === "new" ? (
        <input
          type="text"
          className="issue-drawer-input"
          placeholder="Task title"
          aria-label="Task title"
          maxLength={MAX_TITLE_LENGTH}
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmed !== "" && !busy && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void run(() => onCreate(trimmed));
            }
          }}
        />
      ) : (
        <IssuePicker
          label="Task to add"
          candidates={candidates}
          projectId={projectId}
          selected={child}
          onSelect={setChild}
          disabled={busy}
        />
      )}
      <FormError message={error} />
      <div className="issue-drawer-row">
        <button type="button" className="pulse-btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {mode === "new" ? (
          <button
            type="button"
            className="pulse-btn-primary"
            disabled={busy || trimmed === ""}
            onClick={() => void run(() => onCreate(trimmed))}
          >
            {busy ? "Creating..." : "Create"}
          </button>
        ) : (
          <button
            type="button"
            className="pulse-btn-primary"
            disabled={busy || child === null}
            onClick={() => child && void run(() => onAdd(child))}
          >
            {busy ? "Adding..." : "Add"}
          </button>
        )}
      </div>
    </div>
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

interface NoteFormProps {
  /** Names the textarea for assistive technology. */
  label: string;
  placeholder: string;
  submitLabel: string;
  busyLabel: string;
  failure: string;
  /** The text the form starts with; saving it unchanged is not offered. */
  initial: string;
  projectId: number;
  issues: IssueItem[];
  renderPreview: (html: string) => ReactNode;
  /** A refusal from GitLab throws and keeps the form open with the message. */
  onSubmit: (body: string) => Promise<void>;
  onClose: () => void;
}

/** The inline form of a reply or an edited comment: a Markdown field with a submit and a Cancel button. */
export function NoteForm({
  label,
  placeholder,
  submitLabel,
  busyLabel,
  failure,
  initial,
  projectId,
  issues,
  renderPreview,
  onSubmit,
  onClose,
}: NoteFormProps) {
  const [value, setValue] = useState(initial);
  const { busy, error, run } = useFormAction(failure, onClose);
  const ready = value.trim() !== "" && value !== initial;
  const submit = () => {
    if (!busy && ready) void run(() => onSubmit(value));
  };

  return (
    <div className="issue-edit-panel issue-note-form">
      <MarkdownField
        label={label}
        placeholder={placeholder}
        rows={3}
        className="issue-drawer-input"
        value={value}
        onChange={setValue}
        projectId={projectId}
        issues={issues}
        renderPreview={renderPreview}
        onSubmitShortcut={submit}
      />
      <FormError message={error} />
      <div className="issue-drawer-row">
        <button type="button" className="pulse-btn-secondary" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="pulse-btn-primary" disabled={busy || !ready} onClick={submit}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </div>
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
