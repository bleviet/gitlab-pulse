import {
  createContext,
  useContext,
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
import type {
  GitLabUser,
  IssueConflict,
  IssueEditState,
  IssueItem,
  IssueMember,
  IssueMilestone,
  LinkType,
} from "../lib/types";
import { MarkdownToolbar } from "./MarkdownToolbar";
import { ReferenceTextarea } from "./ReferenceTextarea";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

const SEARCH_DELAY_MS = 250;
const DEFAULT_MARKDOWN_DOCS = "https://docs.gitlab.com/ee/user/markdown.html";

/**
 * The Markdown help of the GitLab instance the drawer shows, which `MarkdownField` links to. A user's web
 * URL is the instance's base URL (relative root included) plus `/<username>`, so the first user that has
 * one gives the base; without one it is GitLab's public documentation.
 */
export function markdownHelpUrl(users: readonly (GitLabUser | null)[]): string {
  for (const user of users) {
    if (!user?.web_url || !/^https?:\/\//.test(user.web_url)) continue;
    const suffix = `/${user.username}`;
    if (user.web_url.endsWith(suffix)) return `${user.web_url.slice(0, -suffix.length)}/help/user/markdown`;
  }
  return DEFAULT_MARKDOWN_DOCS;
}

export const MarkdownHelpContext = createContext(DEFAULT_MARKDOWN_DOCS);

/** What GitLab has now, for "Changed in GitLab to ... since you opened this." */
function describeConflict(conflict: IssueConflict): string {
  switch (conflict.field) {
    case "assignees":
      return conflict.current.length === 0
        ? "no assignee"
        : conflict.current.map((member) => `@${member.username}`).join(", ");
    case "milestone":
      return conflict.current === null ? "no milestone" : conflict.current.title;
    case "due_date":
      return conflict.current ?? "no due date";
    case "weight":
      return conflict.current === null ? "no weight" : String(conflict.current);
    case "title":
      return `"${conflict.current}"`;
  }
}

interface ConflictSaveOptions<V, E> {
  /** The value the editor started from; sent as `expected` with every first save. */
  started: E;
  apply: (value: V, expected: E) => Promise<void>;
  failure: string;
  /** The `expected` a conflict's current value stands for; undefined when the conflict is another field's. */
  expectedOf: (conflict: IssueConflict) => E | undefined;
}

/**
 * Saves one field with its conflict check. A refusal because someone else changed the field
 * keeps the editor open with `conflict`; `applyAnyway` sends the same value again against what
 * GitLab has now. Any other refusal is `error`.
 */
function useConflictSave<V, E>({ started, apply, failure, expectedOf }: ConflictSaveOptions<V, E>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<IssueConflict | null>(null);
  const attempt = useRef<{ value: V } | null>(null);

  const run = async (value: V, expected: E) => {
    attempt.current = { value };
    setBusy(true);
    setError(null);
    setConflict(null);
    try {
      await apply(value, expected);
    } catch (err) {
      const changed = err instanceof ApiError && err.status === 409 ? err.conflict : undefined;
      if (changed !== undefined && expectedOf(changed) !== undefined) setConflict(changed);
      else setError(errorMessage(err, failure));
      setBusy(false);
    }
  };

  const applyAnyway = () => {
    const expected = conflict === null ? undefined : expectedOf(conflict);
    if (expected !== undefined && attempt.current !== null) void run(attempt.current.value, expected);
  };

  return { busy, error, conflict, save: (value: V) => run(value, started), applyAnyway };
}

interface ConflictNoticeProps {
  conflict: IssueConflict;
  busy: boolean;
  /** Drops the edit and shows what GitLab has. */
  onUseTheirs: () => void;
  onApplyAnyway: () => void;
}

function ConflictNotice({ conflict, busy, onUseTheirs, onApplyAnyway }: ConflictNoticeProps) {
  return (
    <div className="issue-drawer-row">
      <span className="issue-drawer-error" role="alert">
        Changed in GitLab to {describeConflict(conflict)} since you opened this.
      </span>
      <button type="button" className="issue-drawer-link" disabled={busy} onClick={onUseTheirs}>
        Use theirs
      </button>
      <button type="button" className="issue-drawer-link" disabled={busy} onClick={onApplyAnyway}>
        Apply mine anyway
      </button>
    </div>
  );
}

interface EditorButtonsProps {
  busy: boolean;
  unchanged: boolean;
  onCancel: () => void;
  onApply: () => void;
}

function EditorButtons({ busy, unchanged, onCancel, onApply }: EditorButtonsProps) {
  return (
    <div className="issue-drawer-row">
      <button type="button" className="insights-btn-secondary" data-cancel onClick={onCancel} disabled={busy}>
        Cancel
      </button>
      <button
        type="button"
        className="insights-btn-primary"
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
  /** `expected` is the assignee ids the picker opened with. */
  onApply: (assigneeIds: number[], expected: number[]) => Promise<void>;
  onUseTheirs: () => void;
  onCancel: () => void;
}

/** Multi-select over the project's members. GitLab decides how many assignees an issue keeps. */
export function AssigneePicker({ projectId, current, onApply, onUseTheirs, onCancel }: AssigneePickerProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IssueMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<number, IssueMember>>(
    () => new Map(current.map((member) => [member.id, member])),
  );
  const [started] = useState(() => current.map((member) => member.id));
  const { busy, error, conflict, save, applyAnyway } = useConflictSave({
    started,
    apply: onApply,
    failure: "Could not update assignees",
    expectedOf: (changed) =>
      changed.field === "assignees" ? changed.current.map((member) => member.id) : undefined,
  });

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

  const handleApply = () => {
    // GitLab Free keeps only the first id, so newly ticked members go first and a reassign keeps the new person.
    const added = Array.from(selected.keys()).filter((id) => !currentIds.includes(id));
    return save([...added, ...currentIds.filter((id) => selected.has(id))]);
  };

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit assignees" data-editor="assignees">
      <input
        type="text"
        className="issue-drawer-input"
        placeholder="Search project members"
        aria-label="Search project members"
        autoFocus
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
      <FormError message={error} />
      {conflict && (
        <ConflictNotice conflict={conflict} busy={busy} onUseTheirs={onUseTheirs} onApplyAnyway={applyAnyway} />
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
  /** `expected` is the milestone id the picker opened with. */
  onApply: (milestoneId: number | null, expected: number | null) => Promise<void>;
  onUseTheirs: () => void;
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
  onUseTheirs,
  onCancel,
}: MilestonePickerProps) {
  const [milestones, setMilestones] = useState<IssueMilestone[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(currentId);
  const [started] = useState(currentId);
  const selectRef = useRef<HTMLSelectElement>(null);
  const loading = milestones === null && !loadError;

  // The select is disabled while the milestones load, so it takes the focus once they are there.
  useEffect(() => {
    if (!loading) selectRef.current?.focus();
  }, [loading]);
  const { busy, error, conflict, save, applyAnyway } = useConflictSave({
    started,
    apply: onApply,
    failure: "Could not update the milestone",
    expectedOf: (changed) => (changed.field === "milestone" ? (changed.current?.id ?? null) : undefined),
  });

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

  return (
    <div className="issue-edit-panel" role="group" aria-label="Edit milestone" data-editor="milestone">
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
        ref={selectRef}
        aria-label="Milestone"
        value={selected === null ? "" : String(selected)}
        disabled={loading}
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
      <FormError message={error} />
      {conflict && (
        <ConflictNotice conflict={conflict} busy={busy} onUseTheirs={onUseTheirs} onApplyAnyway={applyAnyway} />
      )}
      <EditorButtons
        busy={busy}
        unchanged={selected === currentId}
        onCancel={onCancel}
        onApply={() => void save(selected)}
      />
    </div>
  );
}

interface ValueEditorProps<E> {
  /** The `data-edit` key of the Edit button that opens this editor. */
  editor: string;
  label: string;
  inputProps: InputHTMLAttributes<HTMLInputElement>;
  /** The saved value as the input shows it; "" when none. */
  current: string;
  /** The value to send for the typed text, or null when it is not valid. */
  parse: (text: string) => string | number | null;
  /** `expected` is the value the editor opened with. */
  onApply: (value: string | number | null, expected: E) => Promise<void>;
  onUseTheirs: () => void;
  onCancel: () => void;
  failure: string;
  started: E;
  expectedOf: (conflict: IssueConflict) => E | undefined;
}

/** One input with Apply, Clear (sends null) and Cancel, for a single optional field. */
function ValueEditor<E>({
  editor,
  label,
  inputProps,
  current,
  parse,
  onApply,
  onUseTheirs,
  onCancel,
  failure,
  started,
  expectedOf,
}: ValueEditorProps<E>) {
  const [text, setText] = useState(current);
  const { busy, error, conflict, save, applyAnyway } = useConflictSave({
    started,
    apply: onApply,
    failure,
    expectedOf,
  });
  const parsed = parse(text);

  return (
    <div className="issue-edit-panel" role="group" aria-label={`Edit ${label.toLowerCase()}`} data-editor={editor} data-dirty={text !== current || undefined}>
      <input
        {...inputProps}
        className="issue-drawer-input"
        aria-label={label}
        autoFocus
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
      />
      <FormError message={error} />
      {conflict && (
        <ConflictNotice conflict={conflict} busy={busy} onUseTheirs={onUseTheirs} onApplyAnyway={applyAnyway} />
      )}
      <div className="issue-drawer-row">
        <button type="button" className="insights-btn-secondary" data-cancel onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="insights-btn-secondary"
          disabled={busy || current === ""}
          onClick={() => void save(null)}
        >
          Clear
        </button>
        <button
          type="button"
          className="insights-btn-primary"
          disabled={busy || parsed === null || text === current}
          onClick={() => void save(parsed)}
        >
          {busy ? "Saving..." : "Apply"}
        </button>
      </div>
    </div>
  );
}

interface DueDateEditorProps {
  current: string | null;
  /** `expected` is the due date the editor opened with. */
  onApply: (dueDate: string | null, expected: string | null) => Promise<void>;
  onUseTheirs: () => void;
  onCancel: () => void;
}

export function DueDateEditor({ current, onApply, onUseTheirs, onCancel }: DueDateEditorProps) {
  const [started] = useState(current);
  return (
    <ValueEditor
      editor="dueDate"
      label="Due date"
      inputProps={{ type: "date" }}
      current={current ?? ""}
      parse={(text) => (text === "" ? null : text)}
      started={started}
      expectedOf={(changed) => (changed.field === "due_date" ? changed.current : undefined)}
      onApply={(value, expected) => onApply(value === null ? null : String(value), expected)}
      onUseTheirs={onUseTheirs}
      onCancel={onCancel}
      failure="Could not update the due date"
    />
  );
}

interface WeightEditorProps {
  current: number | null;
  /** `expected` is the weight the editor opened with. */
  onApply: (weight: number | null, expected: number | null) => Promise<void>;
  onUseTheirs: () => void;
  onCancel: () => void;
}

export function WeightEditor({ current, onApply, onUseTheirs, onCancel }: WeightEditorProps) {
  const [started] = useState(current);
  return (
    <ValueEditor
      editor="weight"
      label="Weight"
      inputProps={{ type: "number", min: 0, step: 1 }}
      current={current === null ? "" : String(current)}
      parse={(text) => (/^\d+$/.test(text) ? Number(text) : null)}
      started={started}
      expectedOf={(changed) => (changed.field === "weight" ? changed.current : undefined)}
      onApply={(value, expected) => onApply(value === null ? null : Number(value), expected)}
      onUseTheirs={onUseTheirs}
      onCancel={onCancel}
      failure="Could not update the weight"
    />
  );
}

interface TitleEditorProps {
  current: string;
  /** `expected` is the title the editor opened with. */
  onApply: (title: string, expected: string) => Promise<void>;
  onUseTheirs: () => void;
  onCancel: () => void;
}

/** The issue title in an input: Enter saves; the drawer cancels it on Escape. GitLab titles run 1 to 255 characters. */
export function TitleEditor({ current, onApply, onUseTheirs, onCancel }: TitleEditorProps) {
  const [text, setText] = useState(current);
  const [started] = useState(current);
  const { busy, error, conflict, save, applyAnyway } = useConflictSave({
    started,
    apply: onApply,
    failure: "Could not update the title",
    expectedOf: (changed) => (changed.field === "title" ? changed.current : undefined),
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const title = text.trim();
  const unchanged = title === "" || title === current;

  // The input is disabled while saving and loses focus; give it back when the save failed.
  useEffect(() => {
    if (error && !busy) inputRef.current?.focus();
  }, [error, busy]);

  const submit = async () => {
    if (busy || unchanged) return;
    await save(title);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div
      className="issue-edit-panel"
      role="group"
      aria-label="Edit title"
      data-editor="title"
      data-dirty={text.trim() !== current || undefined}
    >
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
      {conflict && (
        <ConflictNotice conflict={conflict} busy={busy} onUseTheirs={onUseTheirs} onApplyAnyway={applyAnyway} />
      )}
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
  /** Called with the text typed in the box, for a form that asks before it drops it. */
  onTyped?: (text: string) => void;
  disabled: boolean;
}

/** A search box over the dashboard's issues with a keyboard-navigable list of at most eight matches. */
function IssuePicker({ label, candidates, projectId, selected, onSelect, onTyped, disabled }: IssuePickerProps) {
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
        autoFocus
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList && shown.length > 0 ? optionId(activeIndex) : undefined}
        value={selected ? `#${selected.iid} ${selected.title}` : query}
        disabled={disabled}
        onChange={(e) => {
          onSelect(null);
          onTyped?.(e.target.value);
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
  const [typed, setTyped] = useState("");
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
    <div className="issue-edit-panel" role="group" aria-label="Add linked item" data-editor="addLink" data-dirty={typed.trim() !== "" || undefined}>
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
        onTyped={setTyped}
        disabled={busy}
      />
      <FormError message={error} />
      <div className="issue-drawer-row">
        <button type="button" className="insights-btn-secondary" data-cancel onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="insights-btn-primary"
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
    <div
      className="issue-edit-panel"
      role="group"
      aria-label="Add child item"
      data-editor="addChild"
      data-dirty={(mode === "new" && trimmed !== "") || undefined}
    >
      <div className="insights-segmented compact" role="group" aria-label="Child item source">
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
          autoFocus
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
        <button type="button" className="insights-btn-secondary" data-cancel onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {mode === "new" ? (
          <button
            type="button"
            className="insights-btn-primary"
            disabled={busy || trimmed === ""}
            onClick={() => void run(() => onCreate(trimmed))}
          >
            {busy ? "Creating..." : "Create"}
          </button>
        ) : (
          <button
            type="button"
            className="insights-btn-primary"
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
  /** Puts the cursor in the textarea when the field appears. */
  autoFocus?: boolean;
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
  autoFocus,
}: MarkdownFieldProps) {
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const docsUrl = useContext(MarkdownHelpContext);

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
      <div className="markdown-field-head">
        <div className="insights-segmented compact" role="group" aria-label={`${label} view`}>
          <button type="button" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>
            Edit
          </button>
          <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
            Preview
          </button>
        </div>
        <MarkdownToolbar textareaRef={textareaRef} disabled={mode === "preview"} label={label} />
      </div>
      {mode === "edit" ? (
        <ReferenceTextarea
          textareaRef={textareaRef}
          className={className}
          rows={rows}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          projectId={projectId}
          issues={issues}
          onSubmitShortcut={onSubmitShortcut}
          autoFocus={autoFocus}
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
      {mode === "edit" && (
        <p className="issue-drawer-dim markdown-field-foot">
          <a href={docsUrl} target="_blank" rel="noopener noreferrer" className="issue-drawer-link">
            Markdown supported
          </a>
        </p>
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
    <div className="issue-edit-panel issue-note-form" data-editor="note" data-dirty={value !== initial || undefined}>
      <MarkdownField
        autoFocus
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
        <button type="button" className="insights-btn-secondary" data-cancel disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="insights-btn-primary" disabled={busy || !ready} onClick={submit}>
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

  // A save elsewhere in Insights (a comment, a label) moves `updated_at`; the draft is still based on the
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
    <div
      className="issue-edit-panel"
      role="group"
      aria-label="Edit description"
      data-editor="description"
      data-dirty={lineFeeds(draft) !== lineFeeds(base.description) || undefined}
    >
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
        autoFocus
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
