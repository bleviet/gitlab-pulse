import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ListChecks, RefreshCw, X } from "lucide-react";
import { ApiError, fetchMyWork, markTodoDone } from "../lib/api";
import { formatRelative } from "../lib/activity";
import { isPlainLeftClick } from "../lib/clicks";
import { getGitLabToken } from "../lib/gitlabToken";
import {
  dashboardIssue,
  httpUrl,
  isIssueTarget,
  listCount,
  sortWorkItems,
  todoActionText,
} from "../lib/myWork";
import { formatShortDate } from "../lib/reminders";
import type { IssueItem, MyMergeRequest, MyTodo, MyWork, MyWorkItem } from "../lib/types";
import { placePopover } from "./ColumnPicker";
import { ConnectForm, useGitLabAccount, type GitLabAccount } from "./GitLabConnect";

const POPOVER_WIDTH = 460;

type TabId = "items" | "merge-requests" | "todos";
const TAB_IDS: readonly TabId[] = ["items", "merge-requests", "todos"];
const TAB_LABELS: Record<TabId, string> = {
  items: "Work items",
  "merge-requests": "Merge requests",
  todos: "To-do list",
};

type Problem = { kind: "connect"; rejected: boolean } | { kind: "error"; message: string };

const SCOPE_MESSAGE = "Marking a to-do as done needs a personal access token with the api scope.";
const READ_SCOPE_MESSAGE = "Reading your work needs a personal access token with the read_api scope.";

function loadFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) return READ_SCOPE_MESSAGE;
  return error instanceof Error ? error.message : "Could not load your work";
}

interface MyWorkPanelProps {
  /** The dashboard's issues: a work item among them opens in the issue drawer and shows its Insights fields. */
  issues: IssueItem[];
  onShowIssue: (issueId: number) => void;
}

export function MyWorkPanel({ issues, onShowIssue }: MyWorkPanelProps) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<MyWork | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [tab, setTab] = useState<TabId>("items");
  const [placement, setPlacement] = useState<CSSProperties>({});
  const [busyTodos, setBusyTodos] = useState<ReadonlySet<number>>(new Set());
  const [todoErrors, setTodoErrors] = useState<Readonly<Record<number, string>>>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  /** Counts the requests; only the latest one, made while the panel is open, may change the state. */
  const run = useRef(0);
  /** The token of the latest request: another token is another user, whose lists must not stay visible. */
  const readToken = useRef<string | null>(null);
  /** The to-dos marked done since the panel opened: an older answer still on its way may list them. */
  const doneIds = useRef<Set<number>>(new Set());
  /** What gets the focus once the row of the to-do just marked done is gone: a to-do's id, or the tab panel. */
  const focusAfterDone = useRef<number | "panel" | null>(null);
  const latest = useRef<MyWork | null>(null);
  latest.current = data;
  const ids = useId();

  const load = useCallback(() => {
    const mine = ++run.current;
    const token = getGitLabToken();
    if (readToken.current !== token) setData(null);
    readToken.current = token;
    // An answer for another request or a closed panel is dropped; one read with a token that has
    // changed since is for another user, so the lists are read again.
    const superseded = (): boolean => {
      if (mine !== run.current) return true;
      if (getGitLabToken() === token) return false;
      load();
      return true;
    };
    setLoading(true);
    setProblem(null);
    fetchMyWork().then(
      (result) => {
        if (superseded()) return;
        setLoading(false);
        setData({
          ...result,
          todos: { ...result.todos, items: result.todos.items.filter((item) => !doneIds.current.has(item.id)) },
        });
        setTodoErrors({});
      },
      (error: unknown) => {
        if (superseded()) return;
        setLoading(false);
        if (error instanceof ApiError && error.status === 401) {
          setData(null);
          setProblem({ kind: "connect", rejected: token !== null });
        } else {
          setProblem({ kind: "error", message: loadFailure(error) });
        }
      },
    );
  }, []);

  // Opening reads the lists. Closing drops a request still on its way and everything read: the lists are
  // private, so they are not kept for the next opening, only shown while a refresh of an open panel runs.
  useEffect(() => {
    if (open) {
      doneIds.current = new Set();
      load();
      popoverRef.current?.focus();
      return;
    }
    run.current++;
    setLoading(false);
    setData(null);
    setProblem(null);
    setTodoErrors({});
  }, [open, load]);

  useEffect(() => {
    const target = focusAfterDone.current;
    if (target === null || !popoverRef.current) return;
    focusAfterDone.current = null;
    const next = target === "panel" ? null : popoverRef.current.querySelector<HTMLElement>(`[data-todo-id="${target}"] .mywork-done`);
    (next ?? popoverRef.current.querySelector<HTMLElement>('[role="tabpanel"]'))?.focus();
  }, [data]);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      if (triggerRef.current) setPlacement(placePopover(triggerRef.current, POPOVER_WIDTH));
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!popoverRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && popoverRef.current?.contains(e.target))) place();
    };
    place();
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    // The top bar wraps and unwraps by its own measure; the window starts below whatever height it has.
    const bar = document.querySelector(".insights-topbar");
    const observer = bar && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (bar) observer?.observe(bar);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();
    };
  }, [open]);

  useEffect(() => () => void run.current++, []);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const showIssue = (issueId: number) => {
    setOpen(false);
    onShowIssue(issueId);
  };

  const markDone = async (todo: MyTodo) => {
    const token = getGitLabToken();
    setBusyTodos((busy) => new Set(busy).add(todo.id));
    setTodoErrors(({ [todo.id]: _cleared, ...rest }) => rest);
    try {
      await markTodoDone(todo.id);
      doneIds.current.add(todo.id);
      if (getGitLabToken() === token) {
        // The row goes away, and with it the focus, unless the user already moved on: the next to-do's
        // button gets it, else the previous one's, else the list.
        const items = latest.current?.todos.items ?? [];
        const at = items.findIndex((item) => item.id === todo.id);
        const active = document.activeElement;
        const row = popoverRef.current?.querySelector(`[data-todo-id="${todo.id}"]`);
        if (!active || active === document.body || row?.contains(active)) {
          focusAfterDone.current = (items[at + 1] ?? items[at - 1])?.id ?? "panel";
        }
        setData((current) =>
          current && {
            ...current,
            todos: { ...current.todos, items: current.todos.items.filter((item) => item.id !== todo.id) },
          },
        );
      }
    } catch (error) {
      const message =
        error instanceof ApiError && error.status === 403
          ? SCOPE_MESSAGE
          : error instanceof Error
            ? error.message
            : "Could not mark the to-do as done";
      setTodoErrors((errors) => ({ ...errors, [todo.id]: message }));
    } finally {
      setBusyTodos((busy) => {
        const next = new Set(busy);
        next.delete(todo.id);
        return next;
      });
    }
  };

  const onTabKeyDown = (e: ReactKeyboardEvent) => {
    const index = TAB_IDS.indexOf(tab);
    const next =
      e.key === "ArrowRight"
        ? TAB_IDS[(index + 1) % TAB_IDS.length]
        : e.key === "ArrowLeft"
          ? TAB_IDS[(index + TAB_IDS.length - 1) % TAB_IDS.length]
          : e.key === "Home"
            ? TAB_IDS[0]
            : e.key === "End"
              ? TAB_IDS[TAB_IDS.length - 1]
              : undefined;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const sortedItems = useMemo(() => (data ? sortWorkItems(data.work_items.items, issues) : []), [data, issues]);
  const counts: Record<TabId, string> = data
    ? {
        items: listCount(data.work_items),
        "merge-requests": listCount(data.assigned_merge_requests, data.review_requests),
        todos: listCount(data.todos),
      }
    : { items: "", "merge-requests": "", todos: "" };

  const tabId = (id: TabId) => `${ids}-tab-${id}`;
  const panelId = (id: TabId) => `${ids}-panel-${id}`;
  const now = Date.now();

  const content = open && (
    <div
      ref={popoverRef}
      className="scope-popover mywork-popover"
      role="dialog"
      aria-label="My work"
      tabIndex={-1}
      style={placement}
    >
      <div className="scope-popover-head">
        <span className="insights-panel-title">My work</span>
        <button
          type="button"
          className="insights-icon-btn rule-popover-close"
          aria-label="Refresh my work"
          title="Refresh"
          disabled={loading}
          onClick={load}
        >
          <RefreshCw size={12} className={loading ? "insights-spin" : undefined} aria-hidden="true" />
        </button>
        <button type="button" className="insights-icon-btn rule-popover-close" aria-label="Close My work" onClick={close}>
          <X size={12} />
        </button>
      </div>

      {problem?.kind === "connect" ? (
        <ConnectPrompt rejected={problem.rejected} onConnected={load} />
      ) : (
        <>
          {problem?.kind === "error" && (
            <p className="settings-error-text" role="alert">
              {problem.message}
            </p>
          )}
          {data === null ? (
            loading && <p className="scope-empty" role="status">Loading your work...</p>
          ) : (
            <>
              <div className="mywork-tabs" role="tablist" aria-label="My work" onKeyDown={onTabKeyDown}>
                {TAB_IDS.map((id) => (
                  <button
                    key={id}
                    ref={(element) => {
                      tabRefs.current[id] = element;
                    }}
                    type="button"
                    role="tab"
                    id={tabId(id)}
                    className="mywork-tab"
                    aria-selected={tab === id}
                    aria-controls={panelId(id)}
                    tabIndex={tab === id ? 0 : -1}
                    onClick={() => setTab(id)}
                  >
                    {TAB_LABELS[id]}
                    <span className="mywork-count">{counts[id]}</span>
                  </button>
                ))}
              </div>
              <div
                className="mywork-body"
                role="tabpanel"
                id={panelId(tab)}
                aria-labelledby={tabId(tab)}
                aria-busy={loading}
                tabIndex={0}
              >
                {tab === "items" && (
                  <WorkItems items={sortedItems} issues={issues} onShowIssue={showIssue} now={now} />
                )}
                {tab === "merge-requests" && (
                  <MergeRequests assigned={data.assigned_merge_requests.items} reviews={data.review_requests.items} now={now} />
                )}
                {tab === "todos" && (
                  <Todos
                    todos={data.todos.items}
                    issues={issues}
                    busy={busyTodos}
                    errors={todoErrors}
                    onShowIssue={showIssue}
                    onDone={(todo) => void markDone(todo)}
                    now={now}
                  />
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`insights-icon-btn insights-toggle-btn${open ? " active" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Your assigned work items, merge requests and to-dos from GitLab"
        onClick={() => setOpen((v) => !v)}
      >
        <ListChecks size={14} aria-hidden="true" />
        <span>My work</span>
      </button>
      {content && createPortal(content, document.body)}
    </>
  );
}

/** The token form of the issue drawer: shown when GitLab does not know the user of this browser. */
function ConnectPrompt({ rejected, onConnected }: { rejected: boolean; onConnected: () => void }) {
  const account = useGitLabAccount(false);
  const connecting: GitLabAccount = {
    ...account,
    connect: async (token) => {
      await account.connect(token);
      onConnected();
    },
  };
  return (
    <div className="mywork-connect">
      <p className="issue-drawer-dim" role="status">
        {rejected
          ? "GitLab did not accept the saved token. Connect again to see your work."
          : "Connect your GitLab account to see your work."}
      </p>
      <ConnectForm
        account={connecting}
        hint={
          <>
            Reads only your own items with a personal access token that has the <code>read_api</code> scope; marking
            a to-do as done needs <code>api</code>. It stays in this browser.
          </>
        }
      />
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="scope-empty">{children}</p>;
}

/** A link to GitLab in a new tab; without an http(s) URL the text stays plain. */
function GitLabLink({ url, children }: { url: string | null; children: ReactNode }) {
  const href = httpUrl(url);
  return href ? (
    <a className="mywork-link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span className="mywork-link-plain">{children}</span>
  );
}

/**
 * The same, but an issue the dashboard has opens in the drawer on a plain click; a modified click
 * and a middle click keep the link to GitLab.
 */
function IssueLink({
  url,
  issue,
  onShowIssue,
  children,
}: {
  url: string | null;
  issue: IssueItem | null;
  onShowIssue: (issueId: number) => void;
  children: ReactNode;
}) {
  const href = httpUrl(url);
  if (!issue) return <GitLabLink url={url}>{children}</GitLabLink>;
  if (!href) {
    return (
      <button type="button" className="mywork-link" onClick={() => onShowIssue(issue.id)}>
        {children}
      </button>
    );
  }
  return (
    <a
      className="mywork-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (!isPlainLeftClick(e)) return;
        e.preventDefault();
        onShowIssue(issue.id);
      }}
    >
      {children}
    </a>
  );
}

/** The stage and priority Insights assigned, for an item the dashboard has. */
function InsightsChips({ issue }: { issue: IssueItem | null }) {
  if (!issue) return null;
  return (
    <>
      {issue.stage && <span className="mywork-chip">{issue.stage}</span>}
      {issue.priority && <span className="mywork-chip">{issue.priority}</span>}
    </>
  );
}

function WorkItems({
  items,
  issues,
  onShowIssue,
  now,
}: {
  items: MyWorkItem[];
  issues: IssueItem[];
  onShowIssue: (issueId: number) => void;
  now: number;
}) {
  if (items.length === 0) return <Empty>No work items are assigned to you.</Empty>;
  return (
    <ul className="mywork-list">
      {items.map((item) => {
        const issue = dashboardIssue(issues, item.id);
        return (
          <li key={item.id} className="mywork-row">
            <div className="mywork-main">
              <IssueLink url={item.web_url} issue={issue} onShowIssue={onShowIssue}>
                {item.title}
              </IssueLink>
              <span className="mywork-meta">
                <span>{item.reference}</span>
                {item.due_date && <span>Due {formatShortDate(item.due_date)}</span>}
                <span>Updated {formatRelative(item.updated_at, now)}</span>
                <InsightsChips issue={issue} />
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function MergeRequestList({ label, rows, now }: { label: string; rows: MyMergeRequest[]; now: number }) {
  return (
    <section className="mywork-group" aria-label={label}>
      <h3 className="mywork-group-title">{label}</h3>
      {rows.length === 0 ? (
        <Empty>None.</Empty>
      ) : (
        <ul className="mywork-list">
          {rows.map((mr) => (
            <li key={mr.id} className="mywork-row">
              <div className="mywork-main">
                <GitLabLink url={mr.web_url}>{mr.title}</GitLabLink>
                <span className="mywork-meta">
                  <span>{mr.reference}</span>
                  {mr.draft && <span className="mywork-chip">Draft</span>}
                  <span>Updated {formatRelative(mr.updated_at, now)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MergeRequests({ assigned, reviews, now }: { assigned: MyMergeRequest[]; reviews: MyMergeRequest[]; now: number }) {
  if (assigned.length === 0 && reviews.length === 0) return <Empty>You have no open merge requests.</Empty>;
  return (
    <>
      <MergeRequestList label="Assigned to you" rows={assigned} now={now} />
      <MergeRequestList label="Review requests" rows={reviews} now={now} />
    </>
  );
}

function Todos({
  todos,
  issues,
  busy,
  errors,
  onShowIssue,
  onDone,
  now,
}: {
  todos: MyTodo[];
  issues: IssueItem[];
  busy: ReadonlySet<number>;
  errors: Readonly<Record<number, string>>;
  onShowIssue: (issueId: number) => void;
  onDone: (todo: MyTodo) => void;
  now: number;
}) {
  if (todos.length === 0) return <Empty>Your to-do list is empty.</Empty>;
  return (
    <ul className="mywork-list">
      {todos.map((todo) => {
        const issue = isIssueTarget(todo) ? dashboardIssue(issues, todo.target_id) : null;
        const error = errors[todo.id];
        return (
          <li key={todo.id} className="mywork-row" data-todo-id={todo.id}>
            <div className="mywork-main">
              <IssueLink url={todo.web_url} issue={issue} onShowIssue={onShowIssue}>
                {todo.title}
              </IssueLink>
              <span className="mywork-meta">
                <span>{todoActionText(todo)}</span>
                {todo.project_path && <span>{todo.project_path}</span>}
                <span>{formatRelative(todo.created_at, now)}</span>
                <InsightsChips issue={issue} />
              </span>
              {error && (
                <span className="settings-error-text" role="alert">
                  {error}
                </span>
              )}
            </div>
            <button
              type="button"
              className="insights-btn-secondary mywork-done"
              aria-label={`Mark as done: ${todo.title}`}
              disabled={busy.has(todo.id)}
              onClick={() => onDone(todo)}
            >
              Mark as done
            </button>
          </li>
        );
      })}
    </ul>
  );
}
