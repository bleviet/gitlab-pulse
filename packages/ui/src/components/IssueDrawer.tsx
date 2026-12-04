import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleDot,
  CircleMinus,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Reply,
  SquareCheckBig,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  addChildItem,
  addIssueLink,
  ApiError,
  clearGitLabCache,
  createChildTask,
  deleteIssueNote,
  fetchGitLabUser,
  fetchIssueDetail,
  fetchIssueEditState,
  fetchIssueNotesBefore,
  fetchIssueUpload,
  fetchProjectLabels,
  fetchProjectMembers,
  fetchProjectMilestones,
  IS_DEMO,
  peekProjectMembers,
  postIssueNote,
  removeChildItem,
  removeIssueLink,
  replyToIssueNote,
  syncProject,
  toggleReaction,
  updateIssueAssignees,
  updateIssueDescription,
  updateIssueDueDate,
  updateIssueLabels,
  updateIssueMilestone,
  updateIssueNote,
  updateIssueState,
  updateIssueTitle,
  updateIssueWeight,
} from "../lib/api";
import {
  buildActivity,
  formatRelative,
  initials,
  keepOlderNotes,
  labelNoun,
  loadActivityView,
  noteKey,
  prependNotes,
  saveActivityView,
  type ActivityEntry,
  type ActivityFilter,
  type ActivityOrder,
  type ActivityView,
} from "../lib/activity";
import { assigneeBadge, type AssigneeBadge } from "../lib/assigneeBadge";
import { isPlainLeftClick, openExternal } from "../lib/clicks";
import {
  clearHighlights,
  currentHighlights,
  highlightMatches,
  markCurrent,
} from "../lib/drawerSearch";
import { issueReference } from "../lib/projectInventory";
import { formatLongDate, formatShortDate, type Reminder } from "../lib/reminders";
import {
  DRAWER_SECTION_NUMBER,
  useDrawerZone,
  type DrawerSection,
} from "../lib/useDrawerZone";
import { resolveIssueLink } from "../lib/issueLinks";
import { toggledReactions } from "../lib/reactions";
import { hexWithAlpha } from "../lib/colors";
import { clearDraft, loadDraft, saveDraft } from "../lib/drafts";
import { getHost } from "../lib/host";
import type { CommandId, KeyPane } from "../lib/keymap";
import { useCommandHandler } from "../lib/vimKeys";
import { clearGitLabToken, getGitLabToken, setGitLabToken } from "../lib/gitlabToken";
import { sanitizeGitLabHtml, sanitizeSvg } from "../lib/gitlabHtml";
import { buildMermaidPreviewSvg, findMermaidBlocks, renderMermaidSvg } from "../lib/mermaidRender";
import type {
  GitLabUser,
  IssueDetail,
  IssueDevelopment,
  IssueEditState,
  IssueItem,
  IssueLabel,
  IssueLink,
  IssueMergeRequest,
  IssueNote,
  IssueReaction,
  LabelStyle,
  LinkType,
} from "../lib/types";
import {
  AddChildForm,
  AddLinkForm,
  AssigneePicker,
  DescriptionEditor,
  DueDateEditor,
  MarkdownField,
  MarkdownHelpContext,
  markdownHelpUrl,
  MilestonePicker,
  NoteForm,
  TitleEditor,
  WeightEditor,
} from "./IssueEditors";
import { PanelBadge } from "./charts/PanelBadge";
import { IssueHostActions } from "./IssueHostActions";
import { LabelPill } from "./LabelPill";
import { ReactionBar } from "./ReactionBar";

interface IssueDrawerProps {
  issue: IssueItem;
  issues: IssueItem[];
  labelStyles: Record<string, LabelStyle>;
  palette: Record<string, string>;
  onClose: () => void;
  onShowIssue: (issueId: number) => void;
  onDataChanged: () => void;
  /** The issue the drawer showed before this one, when it was opened from inside the drawer. */
  previous?: IssueItem | null;
  onBack?: () => void;
  /** The issue Back came from, until another issue is opened from the drawer. */
  next?: IssueItem | null;
  onForward?: () => void;
  /** Whether the single-key shortcuts are on: the section number badges are shown only then. */
  shortcutsEnabled?: boolean;
  /** Reports whether the keyboard works inside a section of the drawer (see `useDrawerZone`). */
  onZoneChange?: (active: boolean) => void;
  /**
   * Where the keyboard works. Escape leaves a section and clears search highlights only in the
   * drawer pane; in the list pane it closes the drawer, in the charts pane it is left to the panel.
   */
  pane?: KeyPane;
  /** A short status message (a toast). */
  onNotify?: (text: string, tone?: "error") => void;
  /** The reminder on this issue and the opener of the reminder dialog. */
  reminder?: Reminder | null;
  onEditReminder?: () => void;
}

const TEXT_ENTRY_SELECTOR = 'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
// Other popovers, dialogs and menus close on Escape themselves without calling preventDefault.
// The issue search keeps its suggestion list in the page, hidden, while it is closed.
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"]:not([hidden])';
/** The drawer search: whether its field is open, the text, and the hits it highlighted. */
interface FindState {
  open: boolean;
  query: string;
  /** Highlights are on screen (the field may be closed). */
  active: boolean;
  count: number;
  /** The current hit, or -1 before the first jump. */
  index: number;
}
/** Typing waits this long for a pause before it highlights. */
const SEARCH_DEBOUNCE_MS = 120;
const NO_FIND: FindState = { open: false, query: "", active: false, count: 0, index: -1 };
/** The Activity controls the zone keys press, by their group label and the label of the button each key picks. */
const ACTIVITY_FILTER_GROUP = '[role="group"][aria-label="Activity filter"]';
const ACTIVITY_ORDER_GROUP = '[role="group"][aria-label="Activity order"]';
/** The editor each keyboard command opens, by the `data-edit` of its Edit button. */
const EDITOR_COMMANDS: Partial<Record<CommandId, string>> = {
  "edit.assignees": "assignees",
  "edit.labels": "labels",
  "edit.milestone": "milestone",
  "edit.dueDate": "dueDate",
  "edit.description": "description",
};
// The description editor, the reply and edit forms and the comment form, with their previews.
const UNSAVED_TEXT_SELECTOR = ".issue-edit-panel, .issue-drawer-comment";
// The editors and forms; the comment form is always present and is judged by its text instead.
const OPEN_FORM_SELECTOR = ".issue-edit-panel";
// The dashboard's `updated_at` has milliseconds (REST), the detail's has seconds (GraphQL).
const secondsOf = (iso: string): number => Math.floor(Date.parse(iso) / 1000);
// A tab that becomes visible refetches the detail when the last fetch is at least this old.
const VISIBLE_REFETCH_MS = 60_000;
const DRAWER_WIDTH_KEY = "insights_issue_drawer_width";
const DEFAULT_DRAWER_WIDTH = 560;
/** What `<` and `>` add to or take off the drawer width. */
const DRAWER_WIDTH_STEP = 80;
/** Pixels a j or k press scrolls the issue in the drawer, about three lines. */
const DRAWER_LINE_SCROLL = 60;
const MIN_DRAWER_WIDTH = 360;
const MAX_DRAWER_WIDTH_CAP = 1280;
const DRAWER_MAXIMIZED_KEY = "insights_issue_drawer_maximized";

function maxDrawerWidth(): number {
  const viewport = typeof window === "undefined" ? 1440 : window.innerWidth || 1440;
  return Math.max(MIN_DRAWER_WIDTH, Math.min(MAX_DRAWER_WIDTH_CAP, Math.floor(viewport * 0.85)));
}

function clampDrawerWidth(width: number): number {
  return Math.min(maxDrawerWidth(), Math.max(MIN_DRAWER_WIDTH, Math.round(width)));
}

function readStoredDrawerWidth(): number {
  try {
    const raw = localStorage.getItem(DRAWER_WIDTH_KEY);
    if (!raw) return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampDrawerWidth(parsed) : clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
  } catch {
    return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
  }
}

/** The width while maximized: the full viewport, not limited by MAX_DRAWER_WIDTH_CAP. */
function maximizedDrawerWidth(viewport: number): number {
  return Math.max(MIN_DRAWER_WIDTH, viewport);
}

function readStoredMaximized(): boolean {
  try {
    return localStorage.getItem(DRAWER_MAXIMIZED_KEY) === "true";
  } catch {
    return false;
  }
}

function saveMaximized(maximized: boolean): void {
  try {
    localStorage.setItem(DRAWER_MAXIMIZED_KEY, String(maximized));
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

function saveDrawerWidth(width: number): void {
  try {
    localStorage.setItem(DRAWER_WIDTH_KEY, String(width));
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

interface GitLabAccount {
  token: string | null;
  user: GitLabUser | null;
  /** The scopes GitLab reports for the token in use; null when unknown. */
  scopes: string[] | null;
  canWrite: boolean;
  usingDefault: boolean;
  connect: (token: string) => Promise<void>;
  disconnect: () => void;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function formatDate(iso: string, withTime = false): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    // Date-only values (milestone due dates) are UTC midnight; keep the calendar day.
    ...(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? { timeZone: "UTC" } : {}),
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

function useGitLabAccount(serverWriteEnabled: boolean): GitLabAccount {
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

function InsightsSection({
  issue,
  issues,
  labelStyles,
  palette,
  compact,
  onShowIssue,
}: Pick<IssueDrawerProps, "issue" | "issues" | "labelStyles" | "palette" | "onShowIssue"> & {
  compact: boolean;
}) {
  const parent =
    issue.parent_id === null
      ? null
      : issues.find((i) => i.project_id === issue.project_id && i.iid === issue.parent_id);
  const priorityColor = palette[issue.priority.trim().toLowerCase()];

  if (compact) {
    return (
      <section className="issue-drawer-strip" aria-label="Insights summary">
        <p className="issue-drawer-strip-line">
          <strong>{issue.stage}</strong>
          <span>{issue.days_in_stage}d in stage</span>
          <span>{issue.age_days}d old</span>
          {issue.is_stale && <span className="issue-drawer-stale">stale</span>}
        </p>
        {issue.quality_hints.length > 0 && (
          <p className="issue-drawer-strip-hints">
            {issue.quality_hints.map((hint) => (
              <span key={hint}>{hint}</span>
            ))}
          </p>
        )}
        {issue.parent_id !== null && (
          <p className="issue-drawer-strip-links">
            <span className="issue-drawer-dim">Parent</span>
            {parent ? (
              <button type="button" className="issue-drawer-link" onClick={() => onShowIssue(parent.id)}>
                #{parent.iid} {parent.title}
              </button>
            ) : (
              <span>#{issue.parent_id}</span>
            )}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="issue-drawer-section" aria-label="Insights">
      <h3 className="issue-drawer-label">Insights</h3>
      <dl className="issue-drawer-facts">
        <dt>Stage</dt>
        <dd>
          {issue.stage}
          <span className="issue-drawer-dim"> · {issue.days_in_stage}d in stage</span>
        </dd>
        <dt>Age</dt>
        <dd>
          {issue.age_days}d{issue.is_stale && <span className="issue-drawer-stale"> · stale</span>}
        </dd>
        <dt>Priority</dt>
        <dd>
          {priorityColor ? (
            <span
              className="prio-badge"
              style={{ backgroundColor: hexWithAlpha(priorityColor, 0.16), color: priorityColor }}
            >
              {issue.priority}
            </span>
          ) : (
            issue.priority
          )}
        </dd>
        <dt>Assignee</dt>
        <dd>{issue.assignee}</dd>
        {issue.labels.length > 0 && (
          <>
            <dt>Labels</dt>
            <dd>
              {issue.labels.map((name) => (
                <LabelPill
                  key={name}
                  name={name}
                  color={labelStyles[name]?.color}
                  textColor={labelStyles[name]?.text_color}
                />
              ))}
            </dd>
          </>
        )}
        <dt>Milestone</dt>
        <dd>{issue.milestone ?? "None"}</dd>
        <dt>Team</dt>
        <dd>{issue.team ?? "None"}</dd>
        {issue.quality_hints.length > 0 && (
          <>
            <dt>Quality</dt>
            <dd className="issue-drawer-hints">
              {issue.quality_hints.map((hint) => (
                <span key={hint}>{hint}</span>
              ))}
            </dd>
          </>
        )}
        {issue.parent_id !== null && (
          <>
            <dt>Parent</dt>
            <dd>
              {parent ? (
                <button type="button" className="issue-drawer-link" onClick={() => onShowIssue(parent.id)}>
                  #{parent.iid} {parent.title}
                </button>
              ) : (
                `#${issue.parent_id}`
              )}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** Whether the section number badges are shown (the shortcuts are on). */
const SectionBadgesContext = createContext(false);

/** Username to display name, from what the drawer already loaded; empty before the detail. */
const AssigneeNamesContext = createContext<ReadonlyMap<string, string>>(new Map());

function SectionBadge({ section }: { section: DrawerSection }) {
  return useContext(SectionBadgesContext) ? <PanelBadge number={DRAWER_SECTION_NUMBER[section]} /> : null;
}

/** The description has no visible heading; where there is no Edit row its number badge stands alone. */
function DescriptionBadge() {
  const shown = useContext(SectionBadgesContext);
  return shown ? (
    <div className="issue-drawer-section-badge">
      <SectionBadge section="description" />
    </div>
  ) : null;
}

function ItemsCard({
  title,
  section,
  count,
  action,
  form,
  children,
}: {
  title: string;
  /** The section the number key of this card enters; absent for a card without one. */
  section?: DrawerSection;
  count: number | null;
  /** The header's Add button, shown when the items can be edited. */
  action?: ReactNode;
  /** The add form, shown under the header whether or not the list is collapsed. */
  form?: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <section className="issue-drawer-section" aria-label={title} data-drawer-section={section}>
      <div className="issue-card">
        <div className="issue-card-head">
          <h3 className="issue-card-title" tabIndex={section ? -1 : undefined}>
            {section && <SectionBadge section={section} />}
            {title}
          </h3>
          {count !== null && <span className="issue-card-count">{count}</span>}
          {action && <span className="issue-card-action">{action}</span>}
          <button
            type="button"
            className="issue-card-toggle"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`}
            onClick={() => setExpanded((open) => !open)}
          >
            <Chevron size={16} aria-hidden="true" />
          </button>
        </div>
        {form}
        {expanded && <div className="issue-card-body">{children}</div>}
      </div>
    </section>
  );
}

/** What the keyboard zone reads off a row: how it is announced and what the keys do with it. */
interface RowZone {
  /** Keeps the cursor on the row when the list re-renders. */
  key: string;
  label: string;
  /** What `yy` copies: an issue reference or a branch name. */
  copy?: string;
  /** What `yu` copies and `gx` opens. */
  url?: string | null;
  /** The issue Enter opens in the drawer; absent when the item is not in the dataset. */
  issueId?: number;
}

function ItemRow({
  zone,
  icon,
  title,
  reference,
  labels,
  state,
  status,
  assignee,
  action,
}: {
  zone?: RowZone;
  icon: ReactNode;
  title: ReactNode;
  reference: string;
  labels?: ReactNode;
  /** Shown as an initials badge, like GitLab's assignee avatar; omitted when unassigned. */
  assignee?: AssigneeBadge | null;
  /** The issue state shown as Open or Closed; omit it for a row with no state or its own `status`. */
  state?: string;
  /** Replaces the Open/Closed pill. */
  status?: ReactNode;
  action?: ReactNode;
}) {
  const closed = state === "closed";
  return (
    <li
      className="issue-card-row"
      {...(zone && {
        "data-zone-item": "",
        "data-zone-key": zone.key,
        "data-zone-label": zone.label,
        "data-zone-copy": zone.copy,
        "data-zone-url": zone.url ?? undefined,
        "data-zone-issue": zone.issueId,
      })}
    >
      <span className="issue-card-icon">{icon}</span>
      <div className="issue-card-main">
        <span className="issue-card-item-title">{title}</span>
        <span className="issue-card-ref">{reference}</span>
        {labels}
      </div>
      {assignee && (
        <span className="issue-card-assignee" title={assignee.label} aria-label={assignee.label}>
          {assignee.initials}
        </span>
      )}
      {status ??
        (state !== undefined && (
          <span className={`issue-card-state${closed ? "" : " is-open"}`}>{closed ? "Closed" : "Open"}</span>
        ))}
      {action}
    </li>
  );
}

/** Writes to the child items of the open issue; null when the issue cannot be edited. */
interface ChildEditing {
  add: (childIid: number) => Promise<void>;
  create: (title: string) => Promise<void>;
  remove: (childIid: number) => Promise<void>;
}

/** Writes to the linked items of the open issue; null when the issue cannot be edited. */
interface LinkEditing {
  add: (target: IssueItem, linkType: LinkType) => Promise<void>;
  remove: (issueLinkId: number) => Promise<void>;
}

function AddItemButton({ label, edit, onClick }: { label: string; edit: string; onClick: () => void }) {
  return (
    <button type="button" className="issue-drawer-link" aria-label={label} data-edit={edit} onClick={onClick}>
      <Plus size={12} aria-hidden="true" /> Add
    </button>
  );
}

/** A remove (x) button for one row; a refusal from GitLab is shown below the list. */
function useRemoval(fallback: string) {
  const [removing, setRemoving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = async (key: number, task: () => Promise<void>) => {
    setRemoving(key);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err, fallback));
    } finally {
      setRemoving(null);
    }
  };
  const button = (key: number, label: string, task: () => Promise<void>) => (
    <button
      type="button"
      className="issue-card-remove"
      aria-label={label}
      title={label}
      disabled={removing !== null}
      onClick={() => void remove(key, task)}
    >
      <X size={14} aria-hidden="true" />
    </button>
  );
  const notice = error && (
    <p className="issue-card-note issue-drawer-error" role="alert">
      {error}
    </p>
  );
  return { button, notice };
}

function isTask(issue: IssueItem): boolean {
  return [issue.work_item_type, issue.issue_type].some((type) => type?.toLowerCase() === "task");
}

function ChildItemsSection({
  issue,
  issues,
  labelStyles,
  onShowIssue,
  editing,
}: Pick<IssueDrawerProps, "issue" | "issues" | "labelStyles" | "onShowIssue"> & {
  editing: ChildEditing | null;
}) {
  const [adding, setAdding] = useState(false);
  const names = useContext(AssigneeNamesContext);
  const removal = useRemoval("Could not remove the child item");
  const childIds = issue.child_ids;
  const children = issues.filter(
    (i) => i.project_id === issue.project_id && childIds.includes(i.iid),
  );
  // GitLab only takes tasks as children, and a task that already has a parent would have to be moved.
  const candidates = useMemo(
    () =>
      issues.filter(
        (i) => i.project_id === issue.project_id && i.iid !== issue.iid && isTask(i) && i.parent_id === null,
      ),
    [issue, issues],
  );
  return (
    <ItemsCard
      title="Child items"
      section="children"
      count={childIds.length}
      action={editing && !adding && <AddItemButton label="Add child item" edit="addChild" onClick={() => setAdding(true)} />}
      form={
        editing &&
        adding && (
          <AddChildForm
            projectId={issue.project_id}
            candidates={candidates}
            onAdd={(child) => editing.add(child.iid)}
            onCreate={editing.create}
            onClose={() => setAdding(false)}
          />
        )
      }
    >
      {childIds.length === 0 && <p className="issue-card-note">No child items.</p>}
      {children.length > 0 && (
        <ul className="issue-card-list">
          {children.map((child) => (
            <ItemRow
              key={child.id}
              zone={{
                key: `child:${child.id}`,
                label: `Child item #${child.iid} ${child.title}, ${child.state === "closed" ? "closed" : "open"}`,
                copy: issueReference(child),
                url: child.web_url,
                issueId: child.id,
              }}
              icon={
                isTask(child) ? (
                  <SquareCheckBig size={16} aria-hidden="true" />
                ) : (
                  <CircleDot size={16} aria-hidden="true" />
                )
              }
              title={
                <button type="button" className="issue-drawer-link" onClick={() => onShowIssue(child.id)}>
                  {child.title}
                </button>
              }
              reference={`#${child.iid}`}
              assignee={assigneeBadge(child.assignee, names)}
              labels={
                child.labels.length > 0 && (
                  <span className="issue-drawer-chips">
                    {child.labels.map((name) => (
                      <LabelPill
                        key={name}
                        name={name}
                        color={labelStyles[name]?.color}
                        textColor={labelStyles[name]?.text_color}
                      />
                    ))}
                  </span>
                )
              }
              state={child.state}
              action={
                editing &&
                removal.button(child.iid, `Remove #${child.iid} from child items`, () =>
                  editing.remove(child.iid),
                )
              }
            />
          ))}
        </ul>
      )}
      {removal.notice}
      {childIds.length > children.length && (
        <p className="issue-card-note">
          {children.length > 0 ? "+ " : ""}
          {childIds.length - children.length} not in the current dataset
        </p>
      )}
    </ItemsCard>
  );
}

const LINK_GROUPS: { type: string; title: string }[] = [
  { type: "blocks", title: "Blocks" },
  { type: "is_blocked_by", title: "Is blocked by" },
  { type: "relates_to", title: "Relates to" },
];

function LinkedItemsSection({
  issue,
  links,
  issues,
  onShowIssue,
  editing,
}: { issue: IssueItem; links: IssueLink[] | null; editing: LinkEditing | null } & Pick<
  IssueDrawerProps,
  "issues" | "onShowIssue"
>) {
  const [adding, setAdding] = useState(false);
  const names = useContext(AssigneeNamesContext);
  const removal = useRemoval("Could not remove the link");
  const candidates = useMemo(
    () =>
      issues.filter(
        (i) =>
          i.id !== issue.id &&
          !(links ?? []).some((link) => link.project_id === i.project_id && link.iid === i.iid),
      ),
    [issue.id, issues, links],
  );
  if (links === null) {
    return (
      <ItemsCard title="Linked items" section="linked" count={null}>
        <p className="issue-card-note">Linked items could not be loaded.</p>
      </ItemsCard>
    );
  }
  const groups = LINK_GROUPS.map(({ type, title }) => ({
    title,
    links: links.filter((link) => link.link_type === type),
  })).filter((group) => group.links.length > 0);
  const listed = groups.reduce((total, group) => total + group.links.length, 0);

  const renderLink = (link: IssueLink) => {
    const local = issues.find((i) => i.project_id === link.project_id && i.iid === link.iid);
    return (
      <ItemRow
        key={`${link.link_type}:${link.project_id}:${link.iid}`}
        zone={{
          key: `link:${link.issue_link_id}`,
          label: `Linked item #${link.iid} ${link.title}, ${link.state === "closed" ? "closed" : "open"}`,
          copy: link.reference,
          url: link.web_url,
          issueId: local?.id,
        }}
        icon={<CircleDot size={16} aria-hidden="true" />}
        title={
          local ? (
            <button type="button" className="issue-drawer-link" onClick={() => onShowIssue(local.id)}>
              {link.title}
            </button>
          ) : link.web_url ? (
            <a href={link.web_url} target="_blank" rel="noopener noreferrer" className="issue-drawer-link">
              {link.title}
            </a>
          ) : (
            link.title
          )
        }
        reference={link.reference}
        assignee={
          link.assignee
            ? assigneeBadge(link.assignee.username, new Map([[link.assignee.username, link.assignee.name], ...names]))
            : assigneeBadge(local?.assignee, names)
        }
        state={link.state}
        action={
          editing &&
          removal.button(link.issue_link_id, `Remove link to #${link.iid}`, () =>
            editing.remove(link.issue_link_id),
          )
        }
      />
    );
  };

  return (
    <ItemsCard
      title="Linked items"
      section="linked"
      count={listed}
      action={editing && !adding && <AddItemButton label="Add linked item" edit="addLink" onClick={() => setAdding(true)} />}
      form={
        editing &&
        adding && (
          <AddLinkForm
            projectId={issue.project_id}
            candidates={candidates}
            onAdd={editing.add}
            onClose={() => setAdding(false)}
          />
        )
      }
    >
      {listed === 0 && <p className="issue-card-note">No linked items.</p>}
      {groups.map((group) => (
        <div key={group.title}>
          <h4 className="issue-card-group">{group.title}</h4>
          <ul className="issue-card-list">{group.links.map(renderLink)}</ul>
        </div>
      ))}
      {removal.notice}
    </ItemsCard>
  );
}

const MERGE_REQUEST_STATUS: Record<IssueMergeRequest["state"], string> = {
  opened: "Open",
  merged: "Merged",
  closed: "Closed",
  locked: "Locked",
};

function MergeRequestRow({ mr, closes }: { mr: IssueMergeRequest; closes: boolean }) {
  const draft = mr.draft && mr.state === "opened";
  const kind = draft ? "draft" : mr.state;
  const Icon = draft
    ? GitPullRequestDraft
    : mr.state === "merged"
      ? GitMerge
      : mr.state === "closed"
        ? GitPullRequestClosed
        : GitPullRequest;
  return (
    <ItemRow
      zone={{
        key: `mr:${mr.full_reference}`,
        label: `Merge request ${mr.reference} ${mr.title}, ${draft ? "draft" : mr.state === "opened" ? "open" : mr.state}`,
        copy: mr.source_branch ?? mr.reference,
        url: mr.web_url,
      }}
      icon={<Icon size={16} className={`issue-dev-mr is-${kind}`} aria-hidden="true" />}
      title={
        mr.web_url ? (
          <a href={mr.web_url} target="_blank" rel="noopener noreferrer" className="issue-drawer-link">
            {mr.title}
          </a>
        ) : (
          mr.title
        )
      }
      reference={mr.reference}
      labels={
        (closes || mr.source_branch || mr.pipeline_status) && (
          <span className="issue-dev-meta">
            {closes && <span className="issue-dev-tag">closes</span>}
            {mr.source_branch && (
              <span className="issue-dev-branch">
                {mr.source_branch}
                {mr.target_branch && ` \u2192 ${mr.target_branch}`}
              </span>
            )}
            {mr.pipeline_status && (
              <span className={`issue-dev-pipeline is-${mr.pipeline_status}`}>{mr.pipeline_status}</span>
            )}
          </span>
        )
      }
      status={
        <span className={`issue-card-state is-${kind}`}>{draft ? "Draft" : MERGE_REQUEST_STATUS[mr.state]}</span>
      }
    />
  );
}

/** GitLab's Development section: the merge requests that close or mention the issue, and its branches. Hidden when empty. */
function DevelopmentSection({ development }: { development: IssueDevelopment | null }) {
  if (development === null) return null;
  const { closing_merge_requests: closing, related_merge_requests: related, related_branches: branches } = development;
  const count = closing.length + related.length + branches.length;
  if (count === 0) return null;
  return (
    <ItemsCard title="Development" section="development" count={count}>
      <ul className="issue-card-list">
        {closing.map((mr) => (
          <MergeRequestRow key={`closing:${mr.full_reference}`} mr={mr} closes />
        ))}
        {related.map((mr) => (
          <MergeRequestRow key={`related:${mr.full_reference}`} mr={mr} closes={false} />
        ))}
        {branches.map((branch) => (
          <ItemRow
            key={`branch:${branch.name}`}
            zone={{ key: `branch:${branch.name}`, label: `Branch ${branch.name}`, copy: branch.name, url: branch.compare_url }}
            icon={<GitBranch size={16} aria-hidden="true" />}
            title={
              branch.compare_url ? (
                <a href={branch.compare_url} target="_blank" rel="noopener noreferrer" className="issue-drawer-link">
                  {branch.name}
                </a>
              ) : (
                branch.name
              )
            }
            reference="Branch"
          />
        ))}
      </ul>
    </ItemsCard>
  );
}

const MAX_PARTICIPANTS = 12;

function Participants({ participants }: { participants: GitLabUser[] }) {
  const shown = participants.slice(0, MAX_PARTICIPANTS);
  const hidden = participants.length - shown.length;
  return (
    <span className="issue-participants">
      {shown.map((user) => {
        const title = `${user.name} @${user.username}`;
        return user.web_url ? (
          <a
            key={user.username}
            className="issue-participant"
            href={user.web_url}
            target="_blank"
            rel="noopener noreferrer"
            title={title}
            aria-label={title}
          >
            {initials(user.name)}
          </a>
        ) : (
          <span key={user.username} className="issue-participant" title={title} role="img" aria-label={title}>
            {initials(user.name)}
          </span>
        );
      })}
      {hidden > 0 && (
        <span className="issue-participants-more" title={`${hidden} more participant${hidden === 1 ? "" : "s"}`} aria-label={`${hidden} more participant${hidden === 1 ? "" : "s"}`}>
          +{hidden}
        </span>
      )}
    </span>
  );
}

type ImagePreviewState =
  | {
      kind: "img";
      src: string;
      alt: string;
      href: string | null;
      opener: HTMLElement;
    }
  | {
      kind: "svg";
      svg: string;
      alt: string;
      href: string | null;
      opener: HTMLElement;
    };

function ImagePreview({ preview, onClose }: { preview: ImagePreviewState; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      className="modal-backdrop image-preview-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Image preview"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="image-preview-bar">
        {preview.href && (
          <a
            href={preview.href}
            target="_blank"
            rel="noopener noreferrer"
            className="issue-drawer-link"
          >
            Open original in GitLab <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
        <button
          ref={closeRef}
          type="button"
          className="insights-icon-btn"
          aria-label="Close image preview"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      {preview.kind === "svg" ? (
        <div
          className="image-preview-svg"
          role="img"
          aria-label={preview.alt}
          dangerouslySetInnerHTML={{ __html: preview.svg }}
        />
      ) : (
        <img className="image-preview-img" src={preview.src} alt={preview.alt} />
      )}
    </div>,
    document.body,
  );
}

function useDocumentTheme(): "default" | "dark" {
  const read = (): "default" | "dark" =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "default";
  const [theme, setTheme] = useState<"default" | "dark">(read);

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

interface GitLabHtmlProps {
  html: string;
  baseUrl: string;
  projectId: number;
  token: string | null;
  as?: "div" | "span";
  className?: string;
  ariaLabel?: string;
}

export function GitLabHtml({
  html,
  baseUrl,
  projectId,
  token,
  as: Tag = "div",
  className,
  ariaLabel,
}: GitLabHtmlProps) {
  const ref = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const sanitized = useMemo(() => sanitizeGitLabHtml(html, baseUrl), [html, baseUrl]);
  const [preview, setPreview] = useState<ImagePreviewState | null>(null);
  const mermaidTheme = useDocumentTheme();

  const openMermaidPreview = useCallback((figure: HTMLElement) => {
    const svg = buildMermaidPreviewSvg(figure);
    if (!svg) return;
    setPreview({
      kind: "svg",
      svg,
      alt: "Mermaid diagram",
      href: null,
      opener: figure,
    });
  }, []);

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    if (!isPlainLeftClick(e)) return;
    const target = e.target;
    if (target instanceof Element) {
      const mermaidFigure = target.closest<HTMLElement>(".gitlab-mermaid");
      if (mermaidFigure) {
        e.preventDefault();
        openMermaidPreview(mermaidFigure);
        return;
      }
    }
    let img: HTMLImageElement | null = null;
    if (target instanceof HTMLImageElement) {
      img = target;
    } else if (
      target instanceof HTMLAnchorElement &&
      target.children.length === 1 &&
      target.children[0] instanceof HTMLImageElement
    ) {
      img = target.children[0];
    }
    if (!img?.getAttribute("src")) return;
    e.preventDefault();
    const link = img.closest("a");
    setPreview({
      kind: "img",
      src: img.src,
      alt: img.alt,
      href: link?.getAttribute("href") ?? null,
      opener: link ?? img,
    });
  };

  const previewRef = useRef<ImagePreviewState | null>(null);
  previewRef.current = preview;

  const closePreview = useCallback(() => {
    const opener = previewRef.current?.opener;
    setPreview(null);
    if (opener?.isConnected) opener.focus();
  }, []);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const controller = new AbortController();
    const objectUrls: string[] = [];
    root.querySelectorAll<HTMLImageElement>("img[data-upload-secret]").forEach((img) => {
      const { uploadSecret, uploadFilename, fallbackSrc } = img.dataset;
      if (!uploadSecret || !uploadFilename) return;
      fetchIssueUpload(projectId, uploadSecret, uploadFilename, controller.signal)
        .then(async (blob) => {
          if (controller.signal.aborted) return;
          const isSvg =
            blob.type.toLowerCase().startsWith("image/svg+xml") ||
            uploadFilename.toLowerCase().endsWith(".svg");
          let safeBlob = blob;
          if (isSvg) {
            const cleanSvg = sanitizeSvg(await blob.text());
            if (controller.signal.aborted) return;
            safeBlob = new Blob([cleanSvg], { type: "image/svg+xml" });
          }
          const objectUrl = URL.createObjectURL(safeBlob);
          objectUrls.push(objectUrl);
          img.src = objectUrl;
        })
        .catch(() => {
          if (!controller.signal.aborted && fallbackSrc) img.src = fallbackSrc;
        });
    });
    return () => {
      controller.abort();
      objectUrls.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
      setPreview(null);
    };
  }, [sanitized, projectId, token]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const blocks = findMermaidBlocks(root);
    if (blocks.length === 0) return;

    let cancelled = false;
    const inserted: HTMLElement[] = [];
    const hiddenContainers: HTMLElement[] = [];

    void (async () => {
      for (const { container, source } of blocks) {
        if (cancelled) return;
        try {
          const svg = await renderMermaidSvg(source, mermaidTheme);
          if (cancelled || !container.parentNode) return;
          const figure = document.createElement("figure");
          figure.className = "gitlab-mermaid";
          figure.setAttribute("role", "button");
          figure.setAttribute("tabindex", "0");
          figure.setAttribute("aria-label", "Enlarge Mermaid diagram");
          figure.innerHTML = svg;
          figure.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openMermaidPreview(figure);
            }
          });
          container.parentNode.insertBefore(figure, container);
          container.hidden = true;
          inserted.push(figure);
          hiddenContainers.push(container);
        } catch {
          // Leave the original Mermaid source block visible when rendering fails.
        }
      }
    })();

    return () => {
      cancelled = true;
      inserted.forEach((el) => el.remove());
      hiddenContainers.forEach((el) => {
        el.hidden = false;
      });
    };
  }, [sanitized, mermaidTheme, openMermaidPreview]);

  return (
    <>
      <Tag
        ref={ref}
        className={className}
        aria-label={ariaLabel}
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: sanitized }}
      />
      {preview && <ImagePreview preview={preview} onClose={closePreview} />}
    </>
  );
}

/** What the comment threads can do; null when no GitLab account is connected. */
interface NoteActions {
  reply: (discussionId: string, body: string) => Promise<void>;
  edit: (note: IssueNote, noteId: number, body: string) => Promise<void>;
  remove: (note: IssueNote, noteId: number) => Promise<void>;
  react: (note: IssueNote, noteId: number, choice: { name: string; emoji: string }) => Promise<void>;
}

interface ActivityItemProps {
  entry: ActivityEntry;
  /** Username of the issue author, for the Author badge on their comments. */
  issueAuthor: string | null;
  baseUrl: string;
  projectId: number;
  token: string | null;
  issues: IssueItem[];
  renderPreview: (html: string) => ReactNode;
  noteActions: NoteActions | null;
}

function ActivityTime({ iso }: { iso: string }) {
  return (
    <time className="issue-drawer-dim" dateTime={iso} title={formatDate(iso, true)}>
      {formatRelative(iso, Date.now())}
    </time>
  );
}

function LabelList({ labels }: { labels: IssueLabel[] }) {
  return (
    <>
      {labels.map((label, index) => (
        <LabelPill key={`${label.name}:${index}`} name={label.name} color={label.color} textColor={label.text_color} />
      ))}{" "}
      {labelNoun(labels.length)}
    </>
  );
}

interface NoteViewProps extends Omit<ActivityItemProps, "entry"> {
  note: IssueNote;
}

/** One comment of a thread: its head, its text or its editor, and for the user's own comments the edit and delete buttons. */
function NoteView({ note, issueAuthor, baseUrl, projectId, token, issues, renderPreview, noteActions }: NoteViewProps) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const name = note.author?.name ?? "Unknown";
  const editable =
    noteActions && note.can_edit && note.note_id !== null ? { actions: noteActions, noteId: note.note_id } : null;
  const reactable = noteActions && note.note_id !== null && !note.system ? { actions: noteActions, noteId: note.note_id } : null;
  const entryRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const previousMode = useRef(mode);

  // Entering a mode moves focus into it; leaving it returns focus to the button that opened it.
  useEffect(() => {
    const was = previousMode.current;
    previousMode.current = mode;
    if (mode === "edit") entryRef.current?.querySelector("textarea")?.focus();
    else if (mode === "delete") cancelRef.current?.focus();
    else if (was === "edit") editRef.current?.focus();
    else if (was === "delete") deleteRef.current?.focus();
  }, [mode]);

  const handleRemove = async () => {
    if (!editable) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await editable.actions.remove(note, editable.noteId);
    } catch (err) {
      setRemoveError(errorMessage(err, "Could not delete the comment"));
      setRemoving(false);
    }
  };

  return (
    <div className="issue-note-entry" ref={entryRef}>
      <div className="issue-note-head">
        <span>
          <span className="issue-note-author">{name}</span>
          {note.author && <span className="issue-drawer-dim"> @{note.author.username}</span>}
          {note.author && note.author.username === issueAuthor && (
            <span className="issue-activity-badge">Author</span>
          )}
        </span>
        <span className="issue-note-meta">
          <ActivityTime iso={note.created_at} />
          {editable && mode === "view" && (
            <>
              <button
                ref={editRef}
                type="button"
                className="issue-note-action"
                aria-label="Edit comment"
                title="Edit comment"
                onClick={() => setMode("edit")}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>
              <button
                ref={deleteRef}
                type="button"
                className="issue-note-action"
                aria-label="Delete comment"
                title="Delete comment"
                onClick={() => setMode("delete")}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </>
          )}
        </span>
      </div>
      {editable && mode === "edit" ? (
        <NoteForm
          label="Edit comment"
          placeholder="Edit the comment"
          submitLabel="Save"
          busyLabel="Saving..."
          failure="Could not save the comment"
          initial={note.body}
          projectId={projectId}
          issues={issues}
          renderPreview={renderPreview}
          onSubmit={(body) => editable.actions.edit(note, editable.noteId, body)}
          onClose={() => setMode("view")}
        />
      ) : (
        <GitLabHtml
          className="gitlab-html"
          html={note.body_html}
          baseUrl={baseUrl}
          projectId={projectId}
          token={token}
        />
      )}
      {mode !== "edit" && !note.system && (
        <ReactionBar
          reactions={note.reactions ?? []}
          onToggle={reactable && ((choice) => reactable.actions.react(note, reactable.noteId, choice))}
        />
      )}
      {editable && mode === "delete" && (
        <div className="issue-note-confirm" role="group" aria-label="Confirm delete">
          <span>Delete this comment?</span>
          <button
            type="button"
            className="insights-btn-secondary issue-note-danger"
            disabled={removing}
            onClick={() => void handleRemove()}
          >
            {removing ? "Deleting..." : "Delete"}
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="insights-btn-secondary"
            disabled={removing}
            onClick={() => setMode("view")}
          >
            Cancel
          </button>
          {removeError && (
            <span className="issue-drawer-error" role="alert">
              {removeError}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** The reply button of a thread, which turns into the reply form. */
function ThreadReply({
  discussionId,
  projectId,
  issues,
  renderPreview,
  noteActions,
}: Pick<ActivityItemProps, "projectId" | "issues" | "renderPreview"> & {
  discussionId: string;
  noteActions: NoteActions;
}) {
  const [open, setOpen] = useState(false);
  const replyRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  // Leaving the form returns focus to the button that opened it.
  useEffect(() => {
    if (wasOpen.current && !open) replyRef.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return open ? (
    <NoteForm
      label="Reply"
      placeholder="Reply to the thread"
      submitLabel="Reply"
      busyLabel="Replying..."
      failure="Could not post the reply"
      initial=""
      projectId={projectId}
      issues={issues}
      renderPreview={renderPreview}
      onSubmit={(body) => noteActions.reply(discussionId, body)}
      onClose={() => setOpen(false)}
    />
  ) : (
    <button
      ref={replyRef}
      type="button"
      className="issue-drawer-link issue-thread-reply-button"
      aria-label="Reply to thread"
      onClick={() => setOpen(true)}
    >
      <Reply size={13} aria-hidden="true" /> Reply
    </button>
  );
}

function ActivityItem({ entry, ...shared }: ActivityItemProps) {
  const { baseUrl, projectId, token, noteActions } = shared;
  // Hidden, not removed: the drawer search still finds text in the replies and shows them when it jumps there.
  const [collapsed, setCollapsed] = useState(false);
  if (entry.kind === "comment") {
    const { note, replies } = entry;
    const author = note.author?.name ?? "Unknown";
    return (
      <li
        className="issue-activity-item issue-activity-comment"
        data-zone-item=""
        data-zone-key={noteKey(note)}
        data-zone-note={note.note_id ?? undefined}
        data-zone-label={`Comment by ${author}${replies.length > 0 ? `, ${replies.length} ${replies.length === 1 ? "reply" : "replies"}` : ""}`}
      >
        <span className="issue-activity-avatar" aria-hidden="true">
          {initials(note.author?.name ?? "Unknown")}
        </span>
        <div className="issue-note">
          <NoteView note={note} {...shared} />
          {replies.length > 0 && (
            <button
              type="button"
              className="issue-drawer-link issue-thread-toggle"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((hidden) => !hidden)}
            >
              {collapsed ? `Show ${replies.length} ${replies.length === 1 ? "reply" : "replies"}` : "Hide replies"}
            </button>
          )}
          {replies.length > 0 && (
            <ol className="issue-thread-replies" hidden={collapsed}>
              {replies.map((reply) => (
                <li
                  key={reply.id}
                  className="issue-thread-reply"
                  data-zone-reply=""
                  data-zone-key={noteKey(reply)}
                  data-zone-note={reply.note_id ?? undefined}
                  data-zone-label={`Reply by ${reply.author?.name ?? "Unknown"}`}
                >
                  <NoteView note={reply} {...shared} />
                </li>
              ))}
            </ol>
          )}
          {noteActions && note.discussion_id !== null && (
            <ThreadReply
              discussionId={note.discussion_id}
              projectId={projectId}
              issues={shared.issues}
              renderPreview={shared.renderPreview}
              noteActions={noteActions}
            />
          )}
        </div>
      </li>
    );
  }
  const user = entry.kind === "system" ? entry.note.author : entry.user;
  let marker: ReactNode = <span className="issue-activity-dot" />;
  let body: ReactNode;
  if (entry.kind === "system") {
    body = (
      <GitLabHtml
        as="span"
        className="issue-note-system-body"
        html={entry.note.body_html}
        baseUrl={baseUrl}
        projectId={projectId}
        token={token}
      />
    );
  } else if (entry.kind === "labels") {
    body = (
      <>
        {entry.added.length > 0 && (
          <>
            added <LabelList labels={entry.added} />
          </>
        )}
        {entry.added.length > 0 && entry.removed.length > 0 && " and "}
        {entry.removed.length > 0 && (
          <>
            removed <LabelList labels={entry.removed} />
          </>
        )}
      </>
    );
  } else if (entry.kind === "milestone") {
    const title = <span className="issue-activity-ref">%{entry.title ?? "deleted milestone"}</span>;
    body = entry.action === "add" ? <>changed milestone to {title}</> : <>removed milestone {title}</>;
  } else {
    const closed = entry.state === "closed";
    marker = closed ? (
      <CircleMinus size={14} className="issue-activity-icon closed" aria-hidden="true" />
    ) : (
      <Circle size={14} className="issue-activity-icon opened" aria-hidden="true" />
    );
    body = (
      <>
        {entry.state}
        {entry.source && (
          <>
            {" "}
            via <span className="issue-activity-ref">{entry.source}</span>
          </>
        )}
      </>
    );
  }
  return (
    <li className="issue-activity-item issue-activity-event">
      <span className="issue-activity-marker">{marker}</span>
      <div className="issue-activity-line">
        <span className="issue-note-author">{user?.name ?? "Unknown"}</span> {body}{" "}
        <ActivityTime iso={entry.created_at} />
      </div>
    </li>
  );
}

const ACTIVITY_FILTERS: readonly { value: ActivityFilter; label: string }[] = [
  { value: "all", label: "All activity" },
  { value: "comments", label: "Comments only" },
  { value: "history", label: "History only" },
];
const ACTIVITY_ORDERS: readonly { value: ActivityOrder; label: string }[] = [
  { value: "oldest", label: "Oldest first" },
  { value: "newest", label: "Newest first" },
];

function ActivityControls({ view, onChange }: { view: ActivityView; onChange: (view: ActivityView) => void }) {
  return (
    <div className="issue-activity-controls">
      <div className="insights-segmented compact" role="group" aria-label="Activity filter">
        {ACTIVITY_FILTERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={view.filter === value}
            onClick={() => onChange({ ...view, filter: value })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="insights-segmented compact" role="group" aria-label="Activity order">
        {ACTIVITY_ORDERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={view.order === value}
            onClick={() => onChange({ ...view, order: value })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ConnectForm({ account, onCancel }: { account: GitLabAccount; onCancel?: () => void }) {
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
      setError(errorMessage(err, "Could not connect to GitLab"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="issue-drawer-connect" onSubmit={(e) => void handleSubmit(e)}>
      <label htmlFor="issue-drawer-token">Connect GitLab account</label>
      <p className="issue-drawer-dim">
        Comment and change labels as yourself with a personal access token that has the{" "}
        <code>api</code> scope. It stays in this browser.
      </p>
      <div className="issue-drawer-row">
        <input
          id="issue-drawer-token"
          type="password"
          className="issue-drawer-input"
          autoComplete="off"
          placeholder="Personal access token"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="insights-btn-secondary" disabled={busy || !value.trim()}>
          {busy ? "Connecting..." : "Connect"}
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

interface LabelPickerProps {
  current: IssueLabel[];
  projectId: number;
  onApply: (add: string[], remove: string[]) => Promise<void>;
  onCancel: () => void;
}

function LabelPicker({ current, projectId, onApply, onCancel }: LabelPickerProps) {
  const currentNames = useMemo(() => current.map((l) => l.name), [current]);
  const [available, setAvailable] = useState<IssueLabel[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(currentNames));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjectLabels(projectId)
      .then((labels) => {
        if (!cancelled) setAvailable(labels);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err, "Could not load labels"));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const options = useMemo(() => {
    const byName = new Map<string, IssueLabel>();
    for (const label of current) byName.set(label.name, label);
    for (const label of available ?? []) byName.set(label.name, label);
    return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [available, current]);

  const visible = options.filter((l) => l.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const add = Array.from(selected).filter((name) => !currentNames.includes(name));
  const remove = currentNames.filter((name) => !selected.has(name));
  const unchanged = add.length === 0 && remove.length === 0;

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApply(add, remove);
    } catch (err) {
      setError(errorMessage(err, "Could not update labels"));
      setBusy(false);
    }
  };

  return (
    <div className="issue-label-picker" data-editor="labels">
      <input
        type="text"
        className="issue-drawer-input"
        placeholder="Filter labels"
        aria-label="Filter labels"
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {loadError && (
        <span className="issue-drawer-error" role="alert">
          {loadError}
        </span>
      )}
      {available === null && !loadError && <span className="issue-drawer-dim">Loading labels...</span>}
      <ul className="issue-label-options">
        {visible.map((label) => (
          <li key={label.name}>
            <label className="settings-check">
              <input
                type="checkbox"
                checked={selected.has(label.name)}
                onChange={() => toggle(label.name)}
              />
              <LabelPill name={label.name} color={label.color} textColor={label.text_color} />
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
      <div className="issue-drawer-row">
        <button type="button" className="insights-btn-secondary" data-cancel onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="insights-btn-primary"
          disabled={busy || unchanged}
          onClick={() => void handleApply()}
        >
          {busy ? "Applying..." : "Apply"}
        </button>
      </div>
    </div>
  );
}

/** Attribute sidebar and main column; the DOM order is the narrow order, a container query puts them side by side. */
function DrawerLayout({
  banner = null,
  sidebar,
  children,
}: {
  /** Shown above both columns, at the top of the drawer body. */
  banner?: ReactNode;
  sidebar: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      {banner}
      <div className="issue-drawer-layout">
        <aside className="issue-drawer-sidebar" aria-label="Issue attributes">
          {sidebar}
        </aside>
        <div className="issue-drawer-main">{children}</div>
      </div>
    </>
  );
}

interface IssueGitLabProps {
  issue: IssueItem;
  issues: IssueItem[];
  /** The Insights section, shown in the sidebar above the GitLab attributes. */
  insights: ReactNode;
  childItems: (editing: ChildEditing | null) => ReactNode;
  account: GitLabAccount;
  onShowIssue: (issueId: number) => void;
  onDataChanged: () => void;
  onLoadedChange: (loaded: boolean) => void;
  onServerWriteChange: (enabled: boolean) => void;
  /** The state of the loaded detail, or null while there is none. */
  onStateChange: (state: string | null) => void;
  /** The title of the loaded detail and how to save a new one, or null while there is no detail. */
  onTitleChange: (live: LiveTitle | null) => void;
  /** Whether an editor or form of the drawer is open, its text not yet saved. */
  hasOpenForm: () => boolean;
}

/** What the drawer header shows for the title: `save` is null where the title cannot be edited. */
interface LiveTitle {
  title: string;
  /** `expected` is the title the editor opened with. */
  save: ((title: string, expected: string) => Promise<void>) | null;
  /** Loads the detail again without closing anything, for "Use theirs" after a title conflict. */
  reload?: () => void;
}

type IssueEditor = "labels" | "assignees" | "milestone" | "dueDate" | "weight" | "description";

type DetailState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; detail: IssueDetail };

function IssueGitLab({
  issue,
  issues,
  insights,
  childItems,
  account,
  onShowIssue,
  onDataChanged,
  onLoadedChange,
  onServerWriteChange,
  onStateChange,
  onTitleChange,
  hasOpenForm,
}: IssueGitLabProps) {
  const [state, setState] = useState<DetailState>({ status: "loading" });
  const [comment, setComment] = useState(() => loadDraft("comment", issue.project_id, issue.iid));
  const [commenting, setCommenting] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [editor, setEditor] = useState<IssueEditor | null>(null);
  const [edit, setEdit] = useState<IssueEditState | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [assigneeNotice, setAssigneeNotice] = useState<string | null>(null);
  const [stateBusy, setStateBusy] = useState(false);
  const [activityView, setActivityView] = useState(loadActivityView);
  const [stateError, setStateError] = useState<string | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const activeRef = useRef(true);
  const lastFetchAt = useRef(Date.now());
  const quietFetch = useRef<AbortController | null>(null);
  const firstDetailPending = useRef(true);
  const { token } = account;

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    quietFetch.current?.abort();
    setState({ status: "loading" });
    setOlderError(null);
    setStaleNotice(false);
    setReloadError(null);
    firstDetailPending.current = true;
    fetchIssueDetail(issue.project_id, issue.iid, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        lastFetchAt.current = Date.now();
        onServerWriteChange(Boolean(detail.server_write_enabled));
        setStaleNotice(false);
        setReloadError(null);
        setState({ status: "loaded", detail });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: "error", message: errorMessage(err, "Could not load issue") });
      });
    return () => {
      controller.abort();
      quietFetch.current?.abort();
    };
  }, [issue.project_id, issue.iid, token, reloads, onServerWriteChange]);

  const detail = state.status === "loaded" ? state.detail : null;
  const helpUrl = useMemo(
    () => markdownHelpUrl([detail?.author ?? null, ...(detail?.assignees ?? []), ...(detail?.participants ?? [])]),
    [detail],
  );
  const assigneeNames = new Map<string, string>();
  for (const user of [...(peekProjectMembers(issue.project_id) ?? []), ...(detail?.participants ?? []), ...(detail?.assignees ?? [])]) {
    assigneeNames.set(user.username, user.name);
  }
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const { canWrite } = account;
  const detailState = detail?.state ?? null;

  useEffect(() => {
    onStateChange(detailState);
  }, [detailState, onStateChange]);

  // Only the Node server answers this. A 404 or 405 means a server without the editors and
  // hides them silently; any other failure hides them too but says why. It is requested together
  // with the detail on open and read again after every write, which moves `updated_at`.
  const editSeq = useRef(0);
  const readEditState = useCallback(() => {
    const seq = ++editSeq.current;
    fetchIssueEditState(issue.project_id, issue.iid)
      .then((next) => {
        if (seq !== editSeq.current) return;
        setEdit(next);
        setEditError(null);
      })
      .catch((err: unknown) => {
        if (seq !== editSeq.current) return;
        setEdit(null);
        const unsupported = err instanceof ApiError && (err.status === 404 || err.status === 405);
        setEditError(unsupported ? null : errorMessage(err, "GitLab could not be reached"));
      });
  }, [issue.project_id, issue.iid]);

  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;
  const readEditRef = useRef(readEditState);
  readEditRef.current = readEditState;

  useEffect(() => {
    setEdit(null);
    setEditError(null);
    if (!canWrite) {
      editSeq.current++;
      return;
    }
    readEditState();
    for (const warm of [
      fetchProjectLabels(issue.project_id),
      fetchProjectMilestones(issue.project_id),
      fetchProjectMembers(issue.project_id, ""),
    ]) {
      warm.catch(() => {});
    }
    return () => {
      editSeq.current++;
    };
  }, [token, reloads, canWrite, issue.project_id, issue.iid, readEditState]);

  useEffect(() => {
    if (!detail) return;
    if (firstDetailPending.current) {
      firstDetailPending.current = false;
      return;
    }
    if (canWriteRef.current) readEditRef.current();
  }, [detail]);

  /**
   * Shows the detail a write returned, with the older notes loaded earlier kept in front of its
   * newest 100. `omit` is a note the write deleted; `edited` is a note the write changed that may
   * be older than the returned page.
   */
  const afterWrite = (
    detail: IssueDetail,
    options: {
      omit?: string | null;
      edited?: { id: string; body: string } | null;
      reacted?: { id: string; reactions: IssueReaction[] } | null;
      /** False for a write the dashboard has no use for, such as a reaction. */
      sync?: boolean;
    } = {},
  ) => {
    if (activeRef.current) {
      setState((prev) => ({
        status: "loaded",
        detail: keepOlderNotes(prev.status === "loaded" ? prev.detail : null, detail, options),
      }));
      lastFetchAt.current = Date.now();
      setStaleNotice(false);
      setSyncFailed(false);
    }
    if (options.sync === false) return;
    syncProject(issue.project_id)
      .then((res) => {
        if (res.success) onDataChanged();
        else if (activeRef.current) setSyncFailed(true);
      })
      .catch(() => {
        if (activeRef.current) setSyncFailed(true);
      });
  };

  // Text the user has not saved: an editor or form is open, or the comment box has text.
  const unsavedRef = useRef<() => boolean>(() => false);
  unsavedRef.current = () => editor !== null || comment.trim() !== "" || hasOpenForm();

  /** Reads the detail again without leaving the one on screen; null when it was superseded or aborted. */
  const fetchFresh = useCallback(async (): Promise<IssueDetail | null> => {
    quietFetch.current?.abort();
    const controller = new AbortController();
    quietFetch.current = controller;
    try {
      const fresh = await fetchIssueDetail(issue.project_id, issue.iid, controller.signal);
      if (controller.signal.aborted || !activeRef.current) return null;
      lastFetchAt.current = Date.now();
      return fresh;
    } catch (err) {
      if (controller.signal.aborted) return null;
      throw err;
    }
  }, [issue.project_id, issue.iid]);

  /** Swaps in a newer detail; open editors stay mounted and the edit state is read again for them. */
  const showFresh = useCallback(
    (fresh: IssueDetail) => {
      onServerWriteChange(Boolean(fresh.server_write_enabled));
      setState((prev) => ({
        status: "loaded",
        detail: keepOlderNotes(prev.status === "loaded" ? prev.detail : null, fresh),
      }));
      setStaleNotice(false);
      setReloadError(null);
    },
    [onServerWriteChange],
  );

  const reloadQuietly = useCallback(async () => {
    try {
      const fresh = await fetchFresh();
      if (fresh) showFresh(fresh);
    } catch (err) {
      if (!activeRef.current) return;
      setReloadError(errorMessage(err, "Could not reload the issue"));
      setStaleNotice(true);
    }
  }, [fetchFresh, showFresh]);

  // The dashboard knows a newer `updated_at` than the loaded detail: someone changed the issue in
  // GitLab. An own write returns the fresh detail, so after it the two agree and nothing happens.
  const detailUpdatedAt = detail?.updated_at ?? null;
  const stale = detailUpdatedAt !== null && secondsOf(issue.updated_at) > secondsOf(detailUpdatedAt);
  useEffect(() => {
    if (!stale) return;
    if (unsavedRef.current()) setStaleNotice(true);
    else void reloadQuietly();
  }, [stale, issue.updated_at, reloadQuietly]);

  // A tab that was in the background may have missed changes the dashboard has not synced yet.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (detailRef.current === null || Date.now() - lastFetchAt.current < VISIBLE_REFETCH_MS) return;
      fetchFresh()
        .then((fresh) => {
          if (!fresh || !activeRef.current) return;
          if (!unsavedRef.current()) showFresh(fresh);
          else if (secondsOf(fresh.updated_at) > secondsOf(detailRef.current?.updated_at ?? "")) {
            setStaleNotice(true);
          }
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [fetchFresh, showFresh]);

  const updateComment = (text: string) => {
    setComment(text);
    saveDraft("comment", issue.project_id, issue.iid, text);
  };

  const handleComment = async () => {
    if (commenting || stateBusy || !comment.trim()) return;
    setCommenting(true);
    setCommentError(null);
    try {
      const detail = await postIssueNote(issue.project_id, issue.iid, comment);
      clearDraft("comment", issue.project_id, issue.iid);
      if (activeRef.current) setComment("");
      afterWrite(detail);
    } catch (err) {
      if (activeRef.current) setCommentError(errorMessage(err, "Could not post comment"));
    } finally {
      if (activeRef.current) setCommenting(false);
    }
  };

  const handleApplyLabels = async (add: string[], remove: string[]) => {
    const updated = await updateIssueLabels(issue.project_id, issue.iid, add, remove);
    if (activeRef.current) setEditor(null);
    afterWrite(updated);
  };

  const handleApplyAssignees = async (assigneeIds: number[], expected: number[]) => {
    const updated = await updateIssueAssignees(issue.project_id, issue.iid, assigneeIds, expected);
    if (activeRef.current) {
      setEditor(null);
      setAssigneeNotice(
        updated.assignees.length < assigneeIds.length
          ? `GitLab kept ${updated.assignees.length} of ${assigneeIds.length} assignees ` +
              `(${updated.assignees.map((a) => `@${a.username}`).join(", ") || "none"}). ` +
              "Your GitLab plan may allow only one assignee per issue."
          : null,
      );
    }
    afterWrite(updated);
  };

  const handleApplyMilestone = async (milestoneId: number | null, expected: number | null) => {
    const updated = await updateIssueMilestone(issue.project_id, issue.iid, milestoneId, expected);
    if (activeRef.current) setEditor(null);
    afterWrite(updated);
  };

  const handleApplyDueDate = async (dueDate: string | null, expected: string | null) => {
    const updated = await updateIssueDueDate(issue.project_id, issue.iid, dueDate, expected);
    if (activeRef.current) setEditor(null);
    afterWrite(updated);
  };

  const handleApplyTitle = async (title: string, expected: string) => {
    afterWrite(await updateIssueTitle(issue.project_id, issue.iid, title, expected));
  };
  const saveTitle = useRef(handleApplyTitle);
  saveTitle.current = handleApplyTitle;

  /** "Use theirs": drops the edit and shows what GitLab has, without clearing the screen. */
  const handleUseTheirs = () => {
    setEditor(null);
    void reloadQuietly();
  };

  const detailTitle = detail?.title ?? null;
  const titleEditable = edit !== null;
  // Before paint, so the header never shows the old title once the editor has closed.
  useLayoutEffect(() => {
    onTitleChange(
      detailTitle === null
        ? null
        : {
            title: detailTitle,
            save: titleEditable ? (title, expected) => saveTitle.current(title, expected) : null,
            reload: () => void reloadQuietly(),
          },
    );
  }, [detailTitle, titleEditable, onTitleChange, reloadQuietly]);

  const handleApplyWeight = async (weight: number | null, expected: number | null) => {
    const updated = await updateIssueWeight(issue.project_id, issue.iid, weight, expected);
    if (activeRef.current) setEditor(null);
    afterWrite(updated);
  };

  /** Closes or reopens the issue; a typed comment is posted first, as GitLab's "Comment & close issue". */
  const handleToggleState = async (stateEvent: "close" | "reopen") => {
    if (stateBusy || commenting) return;
    setStateBusy(true);
    setStateError(null);
    let posted = false;
    try {
      if (comment.trim()) {
        const withComment = await postIssueNote(issue.project_id, issue.iid, comment);
        posted = true;
        clearDraft("comment", issue.project_id, issue.iid);
        if (activeRef.current) {
          setComment("");
          setState((prev) => ({
            status: "loaded",
            detail: keepOlderNotes(prev.status === "loaded" ? prev.detail : null, withComment),
          }));
        }
      }
      afterWrite(await updateIssueState(issue.project_id, issue.iid, stateEvent));
    } catch (err) {
      if (activeRef.current) {
        const failure = errorMessage(err, `Could not ${stateEvent} the issue`);
        setStateError(posted ? `Comment posted, but the issue was not changed: ${failure}` : failure);
      }
    } finally {
      if (activeRef.current) setStateBusy(false);
    }
  };

  const noteActions: NoteActions | null = account.canWrite
    ? {
        reply: async (discussionId, body) =>
          afterWrite(await replyToIssueNote(issue.project_id, issue.iid, discussionId, body)),
        edit: async (note, noteId, body) =>
          afterWrite(await updateIssueNote(issue.project_id, issue.iid, noteId, body), {
            edited: { id: noteKey(note), body },
          }),
        remove: async (note, noteId) =>
          afterWrite(await deleteIssueNote(issue.project_id, issue.iid, noteId), { omit: noteKey(note) }),
        react: async (note, noteId, { name, emoji }) =>
          afterWrite(await toggleReaction(issue.project_id, issue.iid, { kind: "note", note_id: noteId }, name), {
            reacted: reactedNote(note, name, emoji),
            sync: false,
          }),
      }
    : null;

  /** What a reaction on `note` leaves it with, for a note older than the page the write returns; null when the user is unknown. */
  const reactedNote = (note: IssueNote, name: string, emoji: string) =>
    detail?.current_username
      ? { id: noteKey(note), reactions: toggledReactions(note.reactions ?? [], name, emoji, detail.current_username) }
      : null;

  const issueReactable = account.canWrite
    ? async ({ name }: { name: string; emoji: string }) =>
        afterWrite(await toggleReaction(issue.project_id, issue.iid, { kind: "issue" }, name), { sync: false })
    : null;

  const handleLoadOlder = async () => {
    const cursor = detail?.notes_cursor;
    if (!cursor || olderBusy) return;
    setOlderBusy(true);
    setOlderError(null);
    try {
      const page = await fetchIssueNotesBefore(issue.project_id, issue.iid, cursor);
      if (activeRef.current) {
        setState((prev) =>
          prev.status === "loaded" && prev.detail.notes_cursor === cursor
            ? { status: "loaded", detail: prependNotes(prev.detail, page) }
            : prev,
        );
      }
    } catch (err) {
      if (activeRef.current) setOlderError(errorMessage(err, "Could not load older activity"));
    } finally {
      if (activeRef.current) setOlderBusy(false);
    }
  };

  const changeActivityView = (view: ActivityView) => {
    setActivityView(view);
    saveActivityView(view);
  };

  // The writes return the refreshed detail; a refusal from GitLab throws to the form or button that asked.
  const childEditing: ChildEditing | null = edit && {
    add: async (childIid) => afterWrite(await addChildItem(issue.project_id, issue.iid, childIid)),
    create: async (title) => afterWrite(await createChildTask(issue.project_id, issue.iid, title)),
    remove: async (childIid) => afterWrite(await removeChildItem(issue.project_id, issue.iid, childIid)),
  };
  const linkEditing: LinkEditing | null = edit && {
    add: async (target, linkType) =>
      afterWrite(await addIssueLink(issue.project_id, issue.iid, target.project_id, target.iid, linkType)),
    remove: async (issueLinkId) =>
      afterWrite(await removeIssueLink(issue.project_id, issue.iid, issueLinkId)),
  };

  const handleApplyDescription = async (description: string, updatedAt: string) => {
    const updated = await updateIssueDescription(
      issue.project_id,
      issue.iid,
      description,
      updatedAt,
    );
    if (activeRef.current) setEditor(null);
    afterWrite(updated);
  };

  const openEditor = (next: IssueEditor) => {
    setAssigneeNotice(null);
    setEditor(next);
  };

  const handleReload = () => {
    setEditor(null);
    setReloads((count) => count + 1);
  };

  const baseUrl = detail?.web_url ?? issue.web_url ?? "";
  const renderPreview = (html: string) => (
    <GitLabHtml
      className="gitlab-html"
      html={html}
      baseUrl={baseUrl}
      projectId={issue.project_id}
      token={token}
    />
  );

  const closed = detail?.state === "closed";
  const stateAction = closed ? "reopen issue" : "close issue";
  const stateButtonLabel = comment.trim()
    ? `Comment & ${stateAction}`
    : `${stateAction.charAt(0).toUpperCase()}${stateAction.slice(1)}`;
  const events = detail?.events ?? null;
  const activity = detail ? buildActivity(detail.notes, events, activityView) : [];
  const olderActivity = detail?.notes_truncated ? (
    detail.notes_cursor ? (
      <div className="issue-activity-older">
        <button
          type="button"
          className="insights-btn-secondary"
          disabled={olderBusy}
          onClick={() => void handleLoadOlder()}
        >
          {olderBusy ? "Loading..." : "Show older activity"}
        </button>
        {olderError && (
          <span className="issue-drawer-error" role="alert">
            {olderError}
          </span>
        )}
      </div>
    ) : (
      <p className="issue-drawer-dim">Earlier activity continues in GitLab.</p>
    )
  ) : null;
  const commentForm =
    detail && account.canWrite ? (
      <form
        className="issue-drawer-comment"
        onSubmit={(e) => {
          e.preventDefault();
          void handleComment();
        }}
      >
        <MarkdownField
          label="Comment"
          placeholder="Write a comment"
          rows={3}
          className="issue-drawer-input"
          value={comment}
          onChange={updateComment}
          projectId={issue.project_id}
          issues={issues}
          renderPreview={renderPreview}
          onSubmitShortcut={() => void handleComment()}
        />
        {commentError && (
          <span className="issue-drawer-error" role="alert">
            {commentError}
          </span>
        )}
        {stateError && (
          <span className="issue-drawer-error" role="alert">
            {stateError}
          </span>
        )}
        <div className="issue-drawer-row">
          <button
            type="submit"
            className="insights-btn-primary"
            disabled={commenting || stateBusy || !comment.trim()}
          >
            {commenting ? "Posting..." : "Comment"}
          </button>
          {edit && (
            <button
              type="button"
              className="insights-btn-secondary"
              disabled={commenting || stateBusy}
              onClick={() => void handleToggleState(closed ? "reopen" : "close")}
            >
              {closed ? (
                <CircleDot size={14} aria-hidden="true" />
              ) : (
                <SquareCheckBig size={14} aria-hidden="true" />
              )}
              {stateButtonLabel}
            </button>
          )}
        </div>
      </form>
    ) : null;
  const commentOnTop = activityView.order === "newest";
  const loaded = state.status === "loaded";

  useLayoutEffect(() => {
    onLoadedChange(loaded);
    return () => onLoadedChange(false);
  }, [loaded, onLoadedChange]);

  const attributes = (
    <section className="issue-drawer-section" aria-label="GitLab">
      <h3 className="issue-drawer-label">GitLab</h3>
      {state.status === "loading" && <p className="issue-drawer-dim">Loading from GitLab...</p>}
      {state.status === "error" && (
        <div className="issue-drawer-unavailable" role="alert">
          <span>{state.message}</span>
          <span className="issue-drawer-dim">
            Live GitLab details are unavailable for this issue. The Insights data is still
            current.
          </span>
        </div>
      )}
      {detail && (
        <>
          <dl className="issue-drawer-facts">
            <dt>Author</dt>
            <dd>{detail.author ? `${detail.author.name} (@${detail.author.username})` : "Unknown"}</dd>
            <dt>Created</dt>
            <dd>{formatDate(detail.created_at, true)}</dd>
            <dt>Assignees</dt>
            <dd>
              {detail.assignees.length > 0
                ? detail.assignees.map((a) => `@${a.username}`).join(", ")
                : "Unassigned"}
              {edit && editor !== "assignees" && (
                <button
                  type="button"
                  className="issue-drawer-link issue-drawer-edit"
                  data-edit="assignees"
                  onClick={() => openEditor("assignees")}
                >
                  <Pencil size={12} aria-hidden="true" /> Edit assignees
                </button>
              )}
            </dd>
            <dt>Labels</dt>
            <dd>
              <span className="issue-drawer-chips">
                {detail.labels.map((label) => (
                  <LabelPill
                    key={label.name}
                    name={label.name}
                    color={label.color}
                    textColor={label.text_color}
                  />
                ))}
                {detail.labels.length === 0 && <span className="issue-drawer-dim">None</span>}
              </span>
              {account.canWrite && editor !== "labels" && (
                <button
                  type="button"
                  className="issue-drawer-link issue-drawer-edit"
                  data-edit="labels"
                  onClick={() => openEditor("labels")}
                >
                  <Tag size={12} aria-hidden="true" /> Edit labels
                </button>
              )}
            </dd>
            {(detail.milestone || edit) && (
              <>
                <dt>Milestone</dt>
                <dd>
                  {detail.milestone ?? <span className="issue-drawer-dim">None</span>}
                  {detail.milestone_due_date && (
                    <span className="issue-drawer-dim">
                      {" "}
                      · due {formatDate(detail.milestone_due_date)}
                    </span>
                  )}
                  {edit && editor !== "milestone" && (
                    <button
                      type="button"
                      className="issue-drawer-link issue-drawer-edit"
                      data-edit="milestone"
                      onClick={() => openEditor("milestone")}
                    >
                      <Pencil size={12} aria-hidden="true" /> Edit milestone
                    </button>
                  )}
                </dd>
              </>
            )}
            {edit && (
              <>
                <dt>Due date</dt>
                <dd>
                  {edit.due_date ? formatDate(edit.due_date) : <span className="issue-drawer-dim">None</span>}
                  {editor !== "dueDate" && (
                    <button
                      type="button"
                      className="issue-drawer-link issue-drawer-edit"
                      data-edit="dueDate"
                      onClick={() => openEditor("dueDate")}
                    >
                      <Pencil size={12} aria-hidden="true" /> Edit due date
                    </button>
                  )}
                </dd>
              </>
            )}
            {edit?.weight_available && (
              <>
                <dt>Weight</dt>
                <dd>
                  {edit.weight !== null ? edit.weight : <span className="issue-drawer-dim">None</span>}
                  {editor !== "weight" && (
                    <button
                      type="button"
                      className="issue-drawer-link issue-drawer-edit"
                      data-edit="weight"
                      onClick={() => openEditor("weight")}
                    >
                      <Pencil size={12} aria-hidden="true" /> Edit weight
                    </button>
                  )}
                </dd>
              </>
            )}
            {detail.participants !== null && detail.participants.length > 0 && (
              <>
                <dt>Participants ({detail.participants.length})</dt>
                <dd>
                  <Participants participants={detail.participants} />
                </dd>
              </>
            )}
          </dl>
          {assigneeNotice && <p className="issue-drawer-dim">{assigneeNotice}</p>}
          {editError && (
            <p className="issue-drawer-dim">
              Editing assignees, milestone and description is unavailable: {editError}
            </p>
          )}
          {editor === "labels" && (
            <LabelPicker
              current={detail.labels}
              projectId={issue.project_id}
              onApply={handleApplyLabels}
              onCancel={() => setEditor(null)}
            />
          )}
          {edit && editor === "assignees" && (
            <AssigneePicker
              projectId={issue.project_id}
              current={edit.assignees}
              onApply={handleApplyAssignees}
              onUseTheirs={handleUseTheirs}
              onCancel={() => setEditor(null)}
            />
          )}
          {edit && editor === "milestone" && (
            <MilestonePicker
              projectId={issue.project_id}
              currentId={edit.milestone_id}
              currentTitle={detail.milestone}
              onApply={handleApplyMilestone}
              onUseTheirs={handleUseTheirs}
              onCancel={() => setEditor(null)}
            />
          )}
          {edit && editor === "dueDate" && (
            <DueDateEditor
              current={edit.due_date}
              onApply={handleApplyDueDate}
              onUseTheirs={handleUseTheirs}
              onCancel={() => setEditor(null)}
            />
          )}
          {edit && editor === "weight" && (
            <WeightEditor
              current={edit.weight}
              onApply={handleApplyWeight}
              onUseTheirs={handleUseTheirs}
              onCancel={() => setEditor(null)}
            />
          )}
        </>
      )}
    </section>
  );

  // The status region is always present, so a screen reader announces the text when it is filled.
  const staleBar = detail ? (
    <div className={`issue-drawer-updated${staleNotice ? "" : " is-idle"}`}>
      <span role="status">{staleNotice ? "This issue was updated in GitLab." : ""}</span>
      {staleNotice && (
        <button type="button" className="insights-btn-secondary" onClick={() => void reloadQuietly()}>
          Reload
        </button>
      )}
      {staleNotice && reloadError && (
        <span className="issue-drawer-error" role="alert">
          {reloadError}
        </span>
      )}
    </div>
  ) : null;

  return (
    <MarkdownHelpContext.Provider value={helpUrl}>
    <AssigneeNamesContext.Provider value={assigneeNames}>
    <DrawerLayout banner={staleBar} sidebar={<>{insights}{attributes}</>}>
      {detail && (
        <div className="issue-drawer-section" data-drawer-section="description">
          <h3 className="settings-visually-hidden" tabIndex={-1}>
            Description
          </h3>
          {!edit && <DescriptionBadge />}
          {edit && editor === "description" ? (
            <DescriptionEditor
              projectId={issue.project_id}
              iid={issue.iid}
              issues={issues}
              state={edit}
              renderPreview={renderPreview}
              onApply={handleApplyDescription}
              onReload={handleReload}
              onCancel={() => setEditor(null)}
            />
          ) : (
            <>
              {edit && (
                <div className="issue-drawer-section-head">
                  <span className="issue-drawer-dim">
                    <SectionBadge section="description" />
                    Description
                  </span>
                  <button
                    type="button"
                    className="issue-drawer-link"
                    data-edit="description"
                    onClick={() => openEditor("description")}
                  >
                    <Pencil size={12} aria-hidden="true" /> Edit description
                  </button>
                </div>
              )}
              <GitLabHtml
                className="gitlab-html"
                ariaLabel="Description"
                html={detail.description_html}
                baseUrl={baseUrl}
                projectId={issue.project_id}
                token={token}
              />
              <ReactionBar reactions={detail.reactions ?? []} onToggle={issueReactable} />
            </>
          )}
        </div>
      )}

      {childItems(childEditing)}

      {detail && (
        <LinkedItemsSection
          issue={issue}
          links={detail.linked_items}
          issues={issues}
          onShowIssue={onShowIssue}
          editing={linkEditing}
        />
      )}

      {detail && <DevelopmentSection development={detail.development} />}

      {detail && (
        <section className="issue-drawer-section" aria-label="Activity" data-drawer-section="activity">
          <h3 className="issue-drawer-label" tabIndex={-1}>
            <SectionBadge section="activity" />
            Activity
          </h3>
          <ActivityControls view={activityView} onChange={changeActivityView} />
          {commentOnTop && commentForm}
          {activity.length === 0 && <p className="issue-drawer-dim">No activity yet.</p>}
          {activityView.order === "oldest" && olderActivity}
          <ol className="issue-activity">
            {activity.map((entry) => (
              <ActivityItem
                key={entry.key}
                entry={entry}
                issueAuthor={detail.author?.username ?? null}
                baseUrl={baseUrl}
                projectId={issue.project_id}
                token={token}
                issues={issues}
                renderPreview={renderPreview}
                noteActions={noteActions}
              />
            ))}
          </ol>
          {activityView.order === "newest" && olderActivity}
          {events === null && <p className="issue-drawer-dim">Some history could not be loaded.</p>}
        </section>
      )}

      <section className="issue-drawer-section" aria-label="Account">
        {account.canWrite ? (
          <>
            <div className="issue-drawer-row issue-drawer-account">
              <span>
                Connected{account.user ? ` as @${account.user.username}` : ""}
                {account.usingDefault ? " (default)" : ""}
              </span>
              {account.usingDefault ? (
                <button
                  type="button"
                  className="issue-drawer-link"
                  onClick={() => setOverrideOpen((open) => !open)}
                >
                  Use personal token
                </button>
              ) : (
                <button type="button" className="issue-drawer-link" onClick={account.disconnect}>
                  Disconnect
                </button>
              )}
            </div>
            {account.scopes !== null && !account.scopes.includes("api") && (
              <p className="issue-drawer-dim">
                This token can only read; editing needs a token with the api scope.
              </p>
            )}
            {account.usingDefault && overrideOpen && (
              <ConnectForm account={account} onCancel={() => setOverrideOpen(false)} />
            )}
            {!commentOnTop && commentForm}
            {syncFailed && (
              <p className="issue-drawer-dim">The board will update on the next sync.</p>
            )}
          </>
        ) : (
          <ConnectForm account={account} />
        )}
      </section>
    </DrawerLayout>
    </AssigneeNamesContext.Provider>
    </MarkdownHelpContext.Provider>
  );
}

function GitLabSection({
  issue,
  issues,
  insights,
  childItems,
  onShowIssue,
  onDataChanged,
  onLoadedChange,
  onStateChange,
  onTitleChange,
  hasOpenForm,
}: Pick<IssueDrawerProps, "issue" | "issues" | "onShowIssue" | "onDataChanged"> & {
  insights: ReactNode;
  childItems: (editing: ChildEditing | null) => ReactNode;
  onLoadedChange: (loaded: boolean) => void;
  onStateChange: (state: string | null) => void;
  onTitleChange: (live: LiveTitle | null) => void;
  hasOpenForm: () => boolean;
}) {
  const [serverWriteEnabled, setServerWriteEnabled] = useState(false);
  const account = useGitLabAccount(serverWriteEnabled);
  return (
    <IssueGitLab
      key={`${issue.project_id}:${issue.iid}`}
      issue={issue}
      issues={issues}
      insights={insights}
      childItems={childItems}
      account={account}
      onShowIssue={onShowIssue}
      onDataChanged={onDataChanged}
      onLoadedChange={onLoadedChange}
      onServerWriteChange={setServerWriteEnabled}
      onStateChange={onStateChange}
      onTitleChange={onTitleChange}
      hasOpenForm={hasOpenForm}
    />
  );
}

function IssueTitle({ title, save, reload, headingRef }: LiveTitle & { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  useEffect(() => {
    if (!save) setEditing(false);
  }, [save]);

  // Closing the editor returns focus to the pencil that opened it.
  useEffect(() => {
    if (wasEditing.current && !editing) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (editing && save) {
    return (
      <TitleEditor
        current={title}
        onApply={async (next, expected) => {
          await save(next, expected);
          setEditing(false);
        }}
        onUseTheirs={() => {
          setEditing(false);
          reload?.();
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  return (
    <div className="issue-drawer-title-row">
      <h2 ref={headingRef} tabIndex={-1} className="issue-drawer-title">
        {title}
      </h2>
      {save && (
        <button
          type="button"
          ref={editRef}
          className="issue-drawer-link issue-drawer-title-edit"
          aria-label="Edit title"
          onClick={() => setEditing(true)}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function IssueDrawer({
  issue,
  issues,
  labelStyles,
  palette,
  onClose,
  onShowIssue,
  onDataChanged,
  previous = null,
  onBack,
  next = null,
  onForward,
  shortcutsEnabled = false,
  onZoneChange,
  pane = "drawer",
  onNotify,
  reminder = null,
  onEditReminder,
}: IssueDrawerProps) {
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [liveState, setLiveState] = useState<string | null>(null);
  const [liveTitle, setLiveTitle] = useState<LiveTitle | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const shownIssueId = useRef(issue.id);
  const hasOpenForm = useCallback(() => drawerRef.current?.querySelector(OPEN_FORM_SELECTOR) != null, []);

  // Switching to another issue (a link, a row or Back) would drop keyboard focus with the old content.
  useEffect(() => {
    if (shownIssueId.current === issue.id) return;
    shownIssueId.current = issue.id;
    headingRef.current?.focus();
  }, [issue.id]);
  const [width, setWidth] = useState<number>(readStoredDrawerWidth);
  const [maximized, setMaximized] = useState(readStoredMaximized);
  const [viewport, setViewport] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth || 1440));
  const [resizing, setResizing] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const shownWidth = maximized ? maximizedDrawerWidth(viewport) : width;

  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--issue-drawer-width", `${shownWidth}px`);
    // The page keeps the dragged width as its margin, so a maximized drawer overlays it instead of squeezing it.
    document.documentElement.style.setProperty("--issue-drawer-reserved-width", `${width}px`);
  }, [shownWidth, width]);

  useEffect(() => {
    const onResize = () => {
      setWidth((current) => clampDrawerWidth(current));
      setViewport(window.innerWidth || 1440);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      dragCleanupRef.current?.();
    };
  }, []);

  const leaveMaximized = useCallback(() => {
    setMaximized(false);
    saveMaximized(false);
  }, []);

  const toggleMaximized = () => {
    setMaximized(!maximized);
    saveMaximized(!maximized);
  };

  const updateWidth = useCallback(
    (next: number) => {
      const clamped = clampDrawerWidth(next);
      setWidth(clamped);
      saveDrawerWidth(clamped);
      leaveMaximized();
    },
    [leaveMaximized],
  );

  const handleResizeStart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragCleanupRef.current?.();
      const startX = e.clientX;
      const startWidth = shownWidth;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      setResizing(true);

      let latest = startWidth;
      let wasMaximized = maximized;
      let moved = false;
      const onMove = (moveEvent: PointerEvent) => {
        if (!Number.isFinite(moveEvent.clientX)) return;
        moved = true;
        if (wasMaximized) {
          wasMaximized = false;
          leaveMaximized();
        }
        latest = clampDrawerWidth(startWidth + (startX - moveEvent.clientX));
        setWidth(latest);
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        dragCleanupRef.current = null;
      };
      const finish = () => {
        cleanup();
        setResizing(false);
        if (moved) saveDrawerWidth(latest);
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [shownWidth, maximized, leaveMaximized],
  );

  const handleResetWidth = useCallback(() => {
    updateWidth(DEFAULT_DRAWER_WIDTH);
  }, [updateWidth]);

  const handleResizeKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 64 : 24;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        updateWidth(shownWidth + step);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        updateWidth(shownWidth - step);
      } else if (e.key === "Home") {
        e.preventDefault();
        updateWidth(DEFAULT_DRAWER_WIDTH);
      }
    },
    [shownWidth, updateWidth],
  );

  // The editor whose changed text waits for the answer to "Discard your changes?".
  const [discarding, setDiscarding] = useState<HTMLElement | null>(null);
  const discardingRef = useRef(discarding);
  discardingRef.current = discarding;

  const zone = useDrawerZone({ rootRef: drawerRef, issueId: issue.id, enabled: shortcutsEnabled, onNotify });
  const zoneRef = useRef(zone);
  zoneRef.current = zone;
  const zoneActive = zone.zone !== null;
  const onZoneChangeRef = useRef(onZoneChange);
  onZoneChangeRef.current = onZoneChange;
  useEffect(() => {
    onZoneChangeRef.current?.(zoneActive);
  }, [zoneActive]);
  useEffect(() => () => onZoneChangeRef.current?.(false), []);

  const [find, setFindState] = useState<FindState>(NO_FIND);
  const findRef = useRef(find);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<number | undefined>(undefined);
  const searchReturnFocus = useRef<Element | null>(null);
  const setFind = (patch: Partial<FindState>) => {
    findRef.current = { ...findRef.current, ...patch };
    setFindState(findRef.current);
  };
  const clearFind = useCallback(() => {
    window.clearTimeout(searchTimer.current);
    searchTimer.current = undefined;
    const root = drawerRef.current;
    if (root) {
      markCurrent(root, null);
      clearHighlights(root);
    }
    findRef.current = NO_FIND;
    setFindState(NO_FIND);
  }, []);
  // Highlights belong to the issue they were made on.
  useEffect(() => clearFind(), [issue.id, clearFind]);

  /** Highlights `query` now; a blank query highlights nothing. */
  const applyQuery = (query: string) => {
    window.clearTimeout(searchTimer.current);
    searchTimer.current = undefined;
    const root = drawerRef.current;
    if (!root) return;
    const blank = query.trim() === "";
    const marks = highlightMatches(root, blank ? "" : query);
    markCurrent(root, null);
    setFind({ query, active: !blank, count: marks.length, index: -1 });
  };

  // Typing highlights after a short pause; Enter applies at once.
  const typeQuery = (query: string) => {
    window.clearTimeout(searchTimer.current);
    setFind({ query });
    searchTimer.current = window.setTimeout(() => applyQuery(query), SEARCH_DEBOUNCE_MS);
  };
  useEffect(() => () => window.clearTimeout(searchTimer.current), []);

  /** Moves the current hit by `delta` (wrapping, with a message) and brings it into view, opening its thread if it is hidden. */
  const stepFind = (delta: 1 | -1) => {
    const root = drawerRef.current;
    if (!root) return;
    let marks = currentHighlights(root);
    let from = findRef.current.index;
    // The text was re-rendered (an edit, a new comment, another order) and the marks no longer
    // match what was counted: highlight again and keep the position as near as it can be.
    if (marks.length !== findRef.current.count && findRef.current.query.trim() !== "") {
      marks = highlightMatches(root, findRef.current.query);
      from = Math.min(from, marks.length - 1);
      setFind({ count: marks.length, index: from });
    }
    if (marks.length === 0) return;
    let index = from + delta;
    if (from < 0 && delta < 0) index = marks.length - 1;
    else if (index >= marks.length || index < 0) {
      index = (index + marks.length) % marks.length;
      onNotify?.("Search wrapped");
    }
    const mark = marks[index];
    if (!mark) return;
    const hiddenReplies = mark.closest("ol.issue-thread-replies[hidden]");
    hiddenReplies?.parentElement?.querySelector<HTMLButtonElement>(".issue-thread-toggle")?.click();
    markCurrent(root, mark);
    mark.scrollIntoView?.({ block: "center" });
    setFind({ count: marks.length, index });
  };

  const openFind = () => {
    if (findRef.current.open) {
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }
    searchReturnFocus.current = document.activeElement;
    setFind({ open: true });
  };

  /** Escape in the field: the highlights go and the focus returns to where it was. */
  const cancelFind = () => {
    clearFind();
    const back = searchReturnFocus.current;
    searchReturnFocus.current = null;
    if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    else headingRef.current?.focus({ preventScroll: true });
  };

  /** Enter in the field: the first hit (the next one when the field is used again), and the keys work in the drawer again. */
  const submitFind = () => {
    if (findRef.current.query.trim() === "") {
      cancelFind();
      return;
    }
    // Typing may still be waiting for its highlight.
    if (searchTimer.current !== undefined) applyQuery(findRef.current.query);
    stepFind(1);
    if (findRef.current.count === 0) return;
    searchReturnFocus.current = null;
    setFind({ open: false });
    headingRef.current?.focus({ preventScroll: true });
  };

  /** Presses the Cancel button of an editor, then returns focus to the Edit button that opened it. */
  /** Puts focus back in an editor: its text field, else its active Edit/Preview tab, else the editor itself. */
  const focusEditor = useCallback((editor: HTMLElement) => {
    const target =
      editor.querySelector<HTMLElement>('textarea, input:not([type="checkbox"]):not([type="radio"])') ??
      editor.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (target) target.focus();
    else {
      editor.tabIndex = -1;
      editor.focus();
    }
  }, []);

  const cancelEditor = useCallback((editor: HTMLElement) => {
    const key = editor.dataset.editor;
    editor.querySelector<HTMLButtonElement>("[data-cancel]")?.click();
    setTimeout(() => {
      drawerRef.current?.querySelector<HTMLElement>(`[data-edit="${key}"]`)?.focus();
    }, 0);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const back = e.altKey && e.key === "ArrowLeft" && previous !== null;
      const forward = e.altKey && e.key === "ArrowRight" && next !== null;
      if ((e.key !== "Escape" && !back && !forward) || e.defaultPrevented || e.isComposing) return;
      if (e.key === "Escape" && pane === "charts") return;
      const target = e.target;
      let asking = discardingRef.current;
      if (asking && (!asking.isConnected || !asking.hasAttribute("data-dirty"))) {
        setDiscarding(null);
        asking = null;
      }
      // The question belongs to the drawer: another dialog or the image preview keeps its own Escape.
      if (
        e.key === "Escape" &&
        asking &&
        target instanceof Node &&
        drawerRef.current?.contains(target) &&
        !document.querySelector(OVERLAY_SELECTOR)
      ) {
        e.preventDefault();
        setDiscarding(null);
        focusEditor(asking);
        return;
      }
      if (asking) return;
      const inEditor = target instanceof HTMLElement && target.closest("[data-editor]") !== null;
      const typing = target instanceof HTMLElement && target.closest(TEXT_ENTRY_SELECTOR) !== null;
      const stepping = back || forward;
      const inComment = target instanceof HTMLElement && target.closest(".issue-drawer-comment") !== null;
      if (typing && !stepping && !inEditor && inComment && !document.querySelector(OVERLAY_SELECTOR)) {
        // Escape leaves the comment box and keeps its draft; the next one closes the drawer.
        e.preventDefault();
        (target as HTMLElement).blur();
        const heading = drawerRef.current?.querySelector<HTMLElement>('[data-drawer-section="activity"] h3');
        heading?.focus({ preventScroll: true });
        return;
      }
      if (typing && (stepping || !inEditor)) return;
      if (document.querySelector(OVERLAY_SELECTOR)) return;
      const editor =
        e.key === "Escape"
          ? ((target instanceof HTMLElement ? target.closest<HTMLElement>("[data-editor]") : null) ??
            drawerRef.current?.querySelector<HTMLElement>("[data-editor]") ??
            null)
          : null;
      if (editor) {
        // One Escape cancels the open editor and keeps the drawer; a saving editor ignores it.
        e.preventDefault();
        if (editor.querySelector<HTMLButtonElement>("[data-cancel]")?.disabled) return;
        if (editor.hasAttribute("data-dirty")) setDiscarding(editor);
        else cancelEditor(editor);
        return;
      }
      if (back) {
        e.preventDefault();
        onBack?.();
      } else if (forward) {
        e.preventDefault();
        onForward?.();
      } else if (pane === "drawer" && zoneRef.current.isActive()) {
        // The keymap leaves the zone (or the thread's replies) with this Escape; the drawer stays.
        return;
      } else if (pane === "drawer" && findRef.current.active) {
        // The highlights go before the drawer does.
        e.preventDefault();
        clearFind();
      } else {
        // Handled: the keyboard map must not take this Escape for its own, now that the drawer is gone.
        e.preventDefault();
        onClose();
      }
    };
    // Capture phase: run before other Escape handlers unmount their overlay.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, onBack, onForward, previous, next, pane, cancelEditor, focusEditor, clearFind]);

  useEffect(() => setDiscarding(null), [issue.id]);

  // The question ends with its editor: saved, cancelled or unmounted, or no longer holding changes.
  useEffect(() => {
    const root = drawerRef.current;
    if (!discarding || !root) return;
    const check = () => {
      if (!discarding.isConnected || !discarding.hasAttribute("data-dirty")) setDiscarding(null);
    };
    const observer = new MutationObserver(check);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-dirty"] });
    check();
    return () => observer.disconnect();
  }, [discarding]);

  // `navigator.clipboard` is missing outside a secure context, so reading it can throw as well.
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`Copied ${text}`);
    } catch {
      onNotify?.("Could not copy: the clipboard is not available here", "error");
    }
  };
  const openLink = (url: string | null | undefined) => {
    if (!url) {
      onNotify?.("This item has no link", "error");
      return;
    }
    openExternal(url).catch((error: unknown) =>
      onNotify?.(error instanceof Error ? error.message : "Could not open the link", "error"),
    );
  };

  /** What the keys do with the item under the zone cursor; the movement itself is `useDrawerZone`'s. */
  const handleZoneCommand = (id: CommandId, root: HTMLElement): boolean => {
    const section = zone.zone?.section;
    const item = zone.current();
    if (!section) return false;
    const thread = item?.closest<HTMLElement>("[data-zone-item]") ?? null;
    // A comment's link is the issue's with the note anchor, as GitLab builds it.
    const noteLink = (): string | null =>
      issue.web_url && item?.dataset.zoneNote ? `${issue.web_url}#note_${item.dataset.zoneNote}` : null;
    const urlOfItem = (): string | null | undefined =>
      section === "description" ? issue.web_url : section === "activity" ? noteLink() : item?.dataset.zoneUrl;

    switch (id) {
      case "zone.activate": {
        if (!item) return true;
        if (section === "activity") {
          if (thread && zone.zone?.level === "items") {
            thread.querySelector<HTMLButtonElement>('.issue-thread-toggle[aria-expanded="false"]')?.click();
            zone.stepIn();
          }
        } else if (section === "children" || section === "linked") {
          if (item.dataset.zoneIssue) onShowIssue(Number(item.dataset.zoneIssue));
          else openLink(item.dataset.zoneUrl);
        } else if (section === "development") {
          openLink(item.dataset.zoneUrl);
        }
        return true;
      }
      case "zone.toggle":
        if (section === "activity" && zone.zone?.level === "items") {
          thread?.querySelector<HTMLButtonElement>(".issue-thread-toggle")?.click();
        }
        return true;
      case "zone.copyRef":
        if (section === "description") void copyText(issueReference(issue));
        else if (section === "activity") {
          const link = noteLink();
          if (link) void copyText(link);
          else onNotify?.("This comment has no link", "error");
        } else if (item?.dataset.zoneCopy) void copyText(item.dataset.zoneCopy);
        return true;
      case "zone.copyUrl": {
        const url = urlOfItem();
        if (url) void copyText(url);
        else onNotify?.("This item has no link", "error");
        return true;
      }
      case "zone.open":
        openLink(urlOfItem());
        return true;
      case "zone.reply": {
        const button = thread?.querySelector<HTMLButtonElement>(".issue-thread-reply-button");
        if (!button) onNotify?.("You can't reply here");
        else {
          zone.suspend();
          button.click();
        }
        return true;
      }
      case "zone.edit": {
        // The note's own entry only: the first one inside the item is the thread's, a reply's replies are not in its item.
        const button =
          section === "activity"
            ? item?.querySelector(".issue-note-entry")?.querySelector<HTMLButtonElement>('.issue-note-action[aria-label="Edit comment"]')
            : root.querySelector<HTMLButtonElement>('[data-edit="description"]');
        if (button) {
          zone.suspend();
          button.click();
        } else if (section === "activity" && !item?.querySelector(".issue-note-entry textarea")) {
          onNotify?.("You can only edit your own comments");
        }
        return true;
      }
      case "zone.filter":
      case "zone.order": {
        if (section !== "activity") return true;
        const group = id === "zone.filter" ? ACTIVITY_FILTER_GROUP : ACTIVITY_ORDER_GROUP;
        // The filter switches between the two views of the comments; "History only" goes to "Comments only".
        const pressed = root.querySelector(`${group} button[aria-pressed="true"]`)?.textContent;
        const wanted = pressed === "Comments only" ? "All activity" : "Comments only";
        const target =
          id === "zone.filter"
            ? [...root.querySelectorAll<HTMLButtonElement>(`${group} button`)].find((b) => b.textContent === wanted)
            : root.querySelector<HTMLButtonElement>(`${group} button:not([aria-pressed="true"])`);
        zone.scrollAfterRender();
        target?.click();
        return true;
      }
      default:
        return false;
    }
  };

  // Keyboard commands press the same Edit buttons as the mouse, so an editor that is not offered is not opened.
  useCommandHandler((id) => {
    const root = drawerRef.current;
    if (!root) return false;
    const body = root.querySelector<HTMLElement>(".issue-drawer-body");
    switch (id) {
      case "drawer.close":
        onClose();
        return true;
      case "drawer.back":
        if (previous) onBack?.();
        else onNotify?.("No previous issue");
        return true;
      case "drawer.forward":
        if (next) onForward?.();
        else onNotify?.("No next issue");
        return true;
      case "drawer.search":
        openFind();
        return true;
      case "find.next":
      case "find.prev":
        if (!findRef.current.active) return false;
        stepFind(id === "find.next" ? 1 : -1);
        return true;
      case "drawer.lineDown":
      case "drawer.lineUp":
        if (!body) return false;
        body.scrollTop += (id === "drawer.lineDown" ? 1 : -1) * DRAWER_LINE_SCROLL;
        return true;
      case "drawer.top":
      case "drawer.bottom":
      case "drawer.halfDown":
      case "drawer.halfUp":
        if (!body) return false;
        if (id === "drawer.top") body.scrollTop = 0;
        else if (id === "drawer.bottom") body.scrollTop = body.scrollHeight;
        else body.scrollTop += (id === "drawer.halfDown" ? 1 : -1) * Math.round(body.clientHeight / 2);
        return true;
      // From the width on screen, as the resize handle does; a maximized drawer is already as wide as it gets.
      case "drawer.narrower":
        updateWidth(shownWidth - DRAWER_WIDTH_STEP);
        return true;
      case "drawer.wider":
        if (!maximized) updateWidth(shownWidth + DRAWER_WIDTH_STEP);
        return true;
      case "drawer.defaultWidth":
        handleResetWidth();
        return true;
      case "drawer.maximize":
        toggleMaximized();
        return true;
      default:
        break;
    }
    if (id === "comment.focus" || (id === "zone.reply" && zone.zone?.section !== "activity")) {
      const field = root.querySelector<HTMLTextAreaElement>(".issue-drawer-comment textarea");
      field?.focus();
      return field !== null;
    }
    if (id.startsWith("zone.")) return handleZoneCommand(id, root);
    const editor = EDITOR_COMMANDS[id];
    const button = editor ? root.querySelector<HTMLButtonElement>(`[data-edit="${editor}"]`) : null;
    button?.click();
    return button !== null;
  });

  // GitLab issue links, in rendered GitLab HTML or elsewhere, open in the drawer when the
  // dashboard has the issue; a modified or non-primary click keeps the browser's behaviour.
  const handleBodyClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || !isPlainLeftClick(e) || !(e.target instanceof Element)) return;
    const anchor = e.target.closest("a[href]");
    // An open editor or preview would be lost, so its links keep opening a new tab.
    if (!(anchor instanceof HTMLAnchorElement) || anchor.closest(UNSAVED_TEXT_SELECTOR)) return;
    const target = resolveIssueLink(anchor, issues);
    // A link to this issue, such as `#note_123` or a table of contents entry, stays a plain link.
    if (!target || target.id === issue.id) return;
    e.preventDefault();
    onShowIssue(target.id);
  };

  const host = getHost();
  const insights = (
    <InsightsSection
      issue={issue}
      issues={issues}
      labelStyles={labelStyles}
      palette={palette}
      compact={detailLoaded}
      onShowIssue={onShowIssue}
    />
  );
  // GitLab shows no child items widget on a task: a task cannot have children.
  const childItems = (editing: ChildEditing | null) =>
    isTask(issue) ? null : (
      <ChildItemsSection
        issue={issue}
        issues={issues}
        labelStyles={labelStyles}
        onShowIssue={onShowIssue}
        editing={editing}
      />
    );

  return (
    <SectionBadgesContext.Provider value={shortcutsEnabled}>
    <aside
      ref={drawerRef}
      className={`issue-drawer${resizing ? " is-resizing" : ""}`}
      role="complementary"
      aria-label={`Issue #${issue.iid} details`}
    >
      <div className="settings-visually-hidden" aria-live="polite" aria-atomic="true">
        {zone.announcement}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize issue panel"
        aria-valuemin={MIN_DRAWER_WIDTH}
        aria-valuemax={maximized ? shownWidth : maxDrawerWidth()}
        aria-valuenow={shownWidth}
        tabIndex={0}
        className={`issue-drawer-resizer${resizing ? " is-resizing" : ""}`}
        title="Drag to resize · Double-click to reset width"
        onPointerDown={handleResizeStart}
        onDoubleClick={handleResetWidth}
        onKeyDown={handleResizeKeyDown}
      />
      <header className="issue-drawer-head">
        <div className="issue-drawer-head-main">
          <div className="issue-drawer-meta">
            <span className="issue-drawer-iid">#{issue.iid}</span>
            <span className={`issue-drawer-state ${liveState ?? issue.state}`}>{liveState ?? issue.state}</span>
            {issue.web_url && (
              <a
                href={issue.web_url}
                target="_blank"
                rel="noopener noreferrer"
                className="issue-drawer-link"
              >
                Open in GitLab <ExternalLink size={12} aria-hidden="true" />
              </a>
            )}
          </div>
          {host && <IssueHostActions host={host} issue={issue} />}
          <IssueTitle
            key={`${issue.project_id}:${issue.iid}`}
            headingRef={headingRef}
            title={liveTitle?.title ?? issue.title}
            save={liveTitle?.save ?? null}
            reload={liveTitle?.reload}
          />
          {(find.open || find.active) && (
            <div className="issue-drawer-search" role="search">
              {find.open && (
                <input
                  ref={searchRef}
                  type="text"
                  autoFocus
                  className="issue-drawer-input"
                  aria-label="Search the description and comments"
                  placeholder="Search the description and comments"
                  value={find.query}
                  onChange={(e) => typeQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitFind();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelFind();
                    }
                  }}
                />
              )}
              <span className="issue-drawer-search-status" role="status">
                {!find.active
                  ? ""
                  : find.count === 0
                    ? "No matches"
                    : find.index >= 0
                      ? `${find.index + 1} of ${find.count}`
                      : `${find.count} ${find.count === 1 ? "match" : "matches"}`}
              </span>
            </div>
          )}
        </div>
        <div className="issue-drawer-head-actions">
          {previous && (
            <button
              type="button"
              className="insights-icon-btn"
              aria-label={`Back to #${previous.iid}`}
              title={previous.title}
              onClick={onBack}
            >
              <ArrowLeft size={15} />
            </button>
          )}
          {next && (
            <button
              type="button"
              className="insights-icon-btn"
              aria-label={`Forward to #${next.iid}`}
              title={next.title}
              onClick={onForward}
            >
              <ArrowRight size={15} />
            </button>
          )}
          {onEditReminder && (
            <button
              type="button"
              className={`insights-icon-btn issue-drawer-reminder${reminder ? " is-set" : ""}`}
              aria-label={reminder ? `Reminder on ${formatLongDate(reminder.date)}` : "Remind me"}
              aria-pressed={reminder != null}
              title={reminder ? `Reminder on ${formatLongDate(reminder.date)}` : "Remind me"}
              onClick={onEditReminder}
            >
              <Bell size={15} aria-hidden="true" />
              {reminder && <span className="issue-drawer-reminder-date">{formatShortDate(reminder.date)}</span>}
            </button>
          )}
          <button
            type="button"
            className="insights-icon-btn issue-drawer-maximize"
            aria-label={maximized ? "Restore drawer width" : "Maximize drawer"}
            aria-pressed={maximized}
            onClick={toggleMaximized}
          >
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button type="button" className="insights-icon-btn" aria-label="Close issue details" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>
      <div className="issue-drawer-body" onClick={handleBodyClick}>
        {IS_DEMO ? (
          <DrawerLayout sidebar={insights}>{childItems(null)}</DrawerLayout>
        ) : (
          <GitLabSection
            issue={issue}
            issues={issues}
            insights={insights}
            childItems={childItems}
            onShowIssue={onShowIssue}
            onDataChanged={onDataChanged}
            onLoadedChange={setDetailLoaded}
            onStateChange={setLiveState}
            onTitleChange={setLiveTitle}
            hasOpenForm={hasOpenForm}
          />
        )}
      </div>
      {discarding && (
        <div className="issue-note-confirm issue-drawer-discard" role="alertdialog" aria-label="Discard changes">
          <span>Discard your changes?</span>
          <button
            type="button"
            className="insights-btn-secondary issue-note-danger"
            onClick={() => {
              setDiscarding(null);
              if (discarding.isConnected) cancelEditor(discarding);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="insights-btn-secondary"
            autoFocus
            onClick={() => {
              setDiscarding(null);
              focusEditor(discarding);
            }}
          >
            Keep editing
          </button>
        </div>
      )}
    </aside>
    </SectionBadgesContext.Provider>
  );
}
