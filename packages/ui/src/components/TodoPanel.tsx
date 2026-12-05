import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { ApiError, fetchTodos, markTodoDone } from "../lib/api";
import { openRowInGitLab } from "../lib/clicks";
import { getGitLabToken } from "../lib/gitlabToken";
import { useGitLabTokenKey } from "../lib/useGitLabTokenKey";
import { useRowCursor } from "../lib/useRowCursor";
import { useCommandHandler } from "../lib/vimKeys";
import { dayLabel, sortedUnique, usePaging } from "../lib/listTable";
import {
  countLabel,
  dashboardIssue,
  filterTodos,
  isIssueTarget,
  NO_TODO_FILTERS,
  todoActionText,
  todoFiltersActive,
  todoReasonLabel,
  type DoneTodos,
  type TodoFilters,
} from "../lib/todos";
import type { IssueItem, MyTodo, MyTodoList } from "../lib/types";
import { ConnectForm, useGitLabAccount } from "./GitLabConnect";
import { DrawerLink } from "./ListLinks";
import { ListPanelFrame, ListSearch, ListSelect } from "./ListPanelFrame";

type Problem = { kind: "connect"; rejected: boolean } | { kind: "error"; message: string };

const SCOPE_MESSAGE = "Marking a to-do as done needs a personal access token with the api scope.";
const READ_SCOPE_MESSAGE = "Reading your to-dos needs a personal access token with the read_api scope.";

function loadFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) return READ_SCOPE_MESSAGE;
  return error instanceof Error ? error.message : "Could not load your to-dos";
}

interface TodoPanelProps {
  /** Every issue of the dashboard: a to-do for one of them opens in the issue drawer. */
  issues: readonly IssueItem[];
  /**
   * The ids of the to-dos marked done, owned by `App` so that they outlive this panel: an answer that was
   * on its way when the list was left and shown again may list one. Added before the request, removed when it fails.
   */
  doneIds: DoneTodos;
  /** The switch between the lists. */
  controls: ReactNode;
  onShowIssue: (issueId: number) => void;
  /** The keyboard shortcuts preference; the row cursor is hidden while it is off. */
  shortcutsEnabled?: boolean;
  onNotify?: (message: string, tone?: "error") => void;
}

/**
 * The user's pending to-dos, read live with the user's own token when the list is shown and on the
 * refresh button. They are private: never polled, never stored, and gone when the list is left.
 */
export function TodoPanel({ issues, doneIds, controls, onShowIssue, shortcutsEnabled = true, onNotify }: TodoPanelProps) {
  const [data, setData] = useState<MyTodoList | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [filters, setFilters] = useState<TodoFilters>(NO_TODO_FILTERS);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [errors, setErrors] = useState<Readonly<Record<number, string>>>({});
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  /** Counts the requests; only the latest one, made while the list is shown, may change the state. */
  const run = useRef(0);
  /** The token of the latest request: another token is another user, whose to-dos must not stay visible. */
  const readToken = useRef<string | null>(null);
  /** What gets the focus once the row of the to-do just marked done is gone: a to-do's id, or the list. */
  const focusAfterDone = useRef<number | "list" | null>(null);
  /** The to-do whose failed "Mark as done" must outlive the read that lists it again. */
  const keepError = useRef<number | null>(null);

  const load = useCallback(() => {
    const mine = ++run.current;
    const token = getGitLabToken();
    // GitLab confirmed these as done: this read tells whether they still are (one restored there is listed
    // again). Those whose request is still running stay out.
    for (const [id, state] of doneIds) if (state === "confirmed") doneIds.delete(id);
    if (readToken.current !== token) setData(null);
    readToken.current = token;
    // An answer for another request or a list that is gone is dropped; one read with a token that has
    // changed since is for another user, so the to-dos are read again.
    const superseded = (): boolean => {
      if (mine !== run.current) return true;
      if (getGitLabToken() === token) return false;
      load();
      return true;
    };
    setLoading(true);
    setProblem(null);
    fetchTodos().then(
      (result) => {
        if (superseded()) return;
        setLoading(false);
        setData({ ...result, items: result.items.filter((item) => !doneIds.has(item.id)) });
        const kept = keepError.current;
        keepError.current = null;
        setErrors((current) => (kept !== null && kept in current ? { [kept]: current[kept] } : {}));
      },
      (error: unknown) => {
        if (superseded()) return;
        keepError.current = null;
        setLoading(false);
        if (error instanceof ApiError && error.status === 401) {
          setData(null);
          setProblem({ kind: "connect", rejected: token !== null });
        } else {
          setProblem({ kind: "error", message: loadFailure(error) });
        }
      },
    );
  }, [doneIds]);

  useEffect(() => {
    load();
    return () => {
      run.current++;
    };
  }, [load]);

  // The token was removed or changed (the issue drawer, another tab): the list on screen, or the message about
  // the old token, belongs to someone else. It starts over with the new token.
  const tokenKey = useGitLabTokenKey();
  useEffect(() => {
    const token = getGitLabToken();
    // After a rejected token was dropped nothing is read again: the message about it stays.
    if (readToken.current === token || (token === null && data === null)) return;
    load();
  }, [tokenKey, load]);

  // A layout effect: the focus moves in the same commit that removes the row, so it never rests on the body.
  useLayoutEffect(() => {
    const target = focusAfterDone.current;
    if (target === null || !bodyRef.current) return;
    focusAfterDone.current = null;
    const next = target === "list" ? null : bodyRef.current.querySelector<HTMLElement>(`[data-todo-id="${target}"] .todo-done`);
    (next ?? bodyRef.current).focus();
  }, [data]);

  const shown = useMemo(() => (data ? filterTodos(data.items, filters) : []), [data, filters]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const projects = useMemo(() => sortedUnique((data?.items ?? []).map((todo) => todo.project_path)), [data]);
  const reasons = useMemo(
    () =>
      sortedUnique((data?.items ?? []).map((todo) => todo.action_name))
        .map((value) => ({ value, label: todoReasonLabel(value) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [data],
  );
  const paging = usePaging(shown.length, [filters.query, filters.project, filters.reason].join("\u0000"));
  const pageRows = shown.slice(paging.start, paging.stop);
  const set = (patch: Partial<TodoFilters>) => setFilters({ ...filters, ...patch });
  const cursor = useRowCursor({
    rows: shown,
    paging,
    enabled: shortcutsEnabled,
    bodyRef,
    searchRef,
    onOpen: (todo) => {
      const issue = isIssueTarget(todo) ? dashboardIssue(issues, todo.target_id) : null;
      if (issue) onShowIssue(issue.id);
      else openRowInGitLab(todo.web_url, "to-do", onNotify);
    },
  });

  const markDone = async (todo: MyTodo, viaKeyboard = false) => {
    const token = getGitLabToken();
    setBusy((current) => new Set(current).add(todo.id));
    setErrors(({ [todo.id]: _cleared, ...rest }) => rest);
    doneIds.set(todo.id, "running");
    try {
      await markTodoDone(todo.id);
      doneIds.set(todo.id, "confirmed");
      if (getGitLabToken() === token) {
        // The row goes away, and with it the focus, unless the user already moved on: the next to-do's
        // button gets it, else the previous one's, else the list. With the keyboard the focus never lands on
        // a button, where the next Enter or Space would mark another to-do as done.
        const items = shownRef.current;
        const at = items.findIndex((item) => item.id === todo.id);
        const neighbour = (items[at + 1] ?? items[at - 1])?.id;
        const active = document.activeElement;
        const row = bodyRef.current?.querySelector(`[data-todo-id="${todo.id}"]`);
        if (viaKeyboard) {
          if (bodyRef.current?.contains(active)) focusAfterDone.current = "list";
        } else if (!active || active === document.body || row?.contains(active)) {
          // With the keyboard cursor shown, a button that holds the focus would take the next Enter or Space.
          focusAfterDone.current = cursor.isShown() ? "list" : (neighbour ?? "list");
        }
        if (neighbour !== undefined) cursor.moveCursorFrom(todo.id, neighbour);
        setData((current) => current && { ...current, items: current.items.filter((item) => item.id !== todo.id) });
      }
    } catch (error) {
      doneIds.delete(todo.id);
      // A refresh took the row away while the request ran: without it the failure would go unseen.
      if (!shownRef.current.some((item) => item.id === todo.id)) {
        keepError.current = todo.id;
        load();
      }
      const message =
        error instanceof ApiError && error.status === 403
          ? SCOPE_MESSAGE
          : error instanceof Error
            ? error.message
            : "Could not mark the to-do as done";
      setErrors((current) => ({ ...current, [todo.id]: message }));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(todo.id);
        return next;
      });
    }
  };

  useCommandHandler((id) => {
    if (id !== "todo.done") return false;
    const todo = cursor.row;
    if (!todo) onNotify?.("Select a to-do first (j/k)");
    // One request at a time per to-do, as the disabled button allows.
    else if (!doneIds.has(todo.id)) void markDone(todo, true);
    return true;
  });

  const summary = (
    <>
      <span className="issue-count-caption">
        {data ? `${countLabel(shown.length, data.more)} to-do${shown.length === 1 && !data.more ? "" : "s"}` : "To-dos"}
      </span>
      {todoFiltersActive(filters) && (
        <button type="button" className="clear-all-btn" onClick={() => setFilters(NO_TODO_FILTERS)}>
          Clear all
        </button>
      )}
      <button
        type="button"
        className="insights-icon-btn"
        aria-label="Refresh to-dos"
        title="Refresh"
        disabled={loading}
        onClick={load}
      >
        <RefreshCw size={12} className={loading ? "insights-spin" : undefined} aria-hidden="true" />
      </button>
    </>
  );

  return (
    <ListPanelFrame
      label="To-dos"
      controls={controls}
      summary={summary}
      paging={paging}
      bodyRef={bodyRef}
      onBodyClick={cursor.onBodyClick}
      announcement={cursor.row ? `To-do: ${cursor.row.title}` : ""}
      filters={
        <>
          <ListSearch label="Search to-dos" value={filters.query} onChange={(query) => set({ query })} inputRef={searchRef} onSubmit={cursor.submitSearch} />
          <ListSelect
            label="Project"
            allLabel="All projects"
            value={filters.project}
            options={projects.map((value) => ({ value, label: value }))}
            onChange={(project) => set({ project })}
          />
          <ListSelect label="Reason" allLabel="All reasons" value={filters.reason} options={reasons} onChange={(reason) => set({ reason })} />
        </>
      }
    >
      {problem?.kind === "connect" ? (
        <ConnectPrompt rejected={problem.rejected} />
      ) : (
        <>
          {problem?.kind === "error" && (
            <p className="settings-error-text list-problem" role="alert">
              {problem.message}
            </p>
          )}
          {data === null ? (
            loading && (
              <p className="list-empty" role="status">
                Loading your to-dos...
              </p>
            )
          ) : shown.length === 0 ? (
            <div className="list-empty" role="status">
              {data.items.length === 0 ? "Your to-do list is empty." : "No matching to-dos."}
            </div>
          ) : (
            <div className="issue-table-wrap" aria-busy={loading}>
              <table className="issue-table list-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Reason</th>
                    <th>Project</th>
                    <th>Date</th>
                    <th>
                      <span className="settings-visually-hidden">Mark as done</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((todo) => (
                    <TodoRow
                      key={todo.id}
                      todo={todo}
                      cursor={cursor.row?.id === todo.id}
                      issue={isIssueTarget(todo) ? dashboardIssue(issues, todo.target_id) : null}
                      busy={busy.has(todo.id)}
                      error={errors[todo.id]}
                      onShowIssue={onShowIssue}
                      onDone={() => void markDone(todo)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </ListPanelFrame>
  );
}

function TodoRow({
  todo,
  cursor,
  issue,
  busy,
  error,
  onShowIssue,
  onDone,
}: {
  todo: MyTodo;
  cursor: boolean;
  issue: IssueItem | null;
  busy: boolean;
  error: string | undefined;
  onShowIssue: (issueId: number) => void;
  onDone: () => void;
}) {
  return (
    <tr
      data-todo-id={todo.id}
      data-row-id={todo.id}
      className={cursor ? "issue-row-cursor" : undefined}
      aria-current={cursor ? "true" : undefined}
    >
      <td>
        <DrawerLink url={todo.web_url} issue={issue} onShowIssue={onShowIssue} className="issue-link" title={todo.title}>
          <span className="issue-title-text list-clamp">{todo.title}</span>
        </DrawerLink>
        {error && (
          <span className="settings-error-text list-row-error" role="alert">
            {error}
          </span>
        )}
      </td>
      <td className="list-nowrap">{todoActionText(todo)}</td>
      <td className="list-ellipsis" title={todo.project_path ?? undefined}>
        {todo.project_path ?? <span className="list-none">—</span>}
      </td>
      <td className="list-nowrap">
        <span title={todo.created_at}>{dayLabel(todo.created_at)}</span>
      </td>
      <td>
        <button
          type="button"
          className="insights-btn-secondary todo-done"
          aria-label={`Mark as done: ${todo.title}`}
          disabled={busy}
          onClick={onDone}
        >
          Mark as done
        </button>
      </td>
    </tr>
  );
}

/** The token form of the issue drawer: shown when GitLab does not know the user of this browser. */
function ConnectPrompt({ rejected }: { rejected: boolean }) {
  const account = useGitLabAccount(false);
  return (
    <div className="list-connect">
      <p className="issue-drawer-dim" role="status">
        {rejected
          ? "GitLab did not accept the saved token. Connect again to see your to-dos."
          : "Connect your GitLab account to see your to-dos."}
      </p>
      <ConnectForm
        account={account}
        hint={
          <>
            Reads only your own to-dos with a personal access token that has the <code>read_api</code> scope; marking
            a to-do as done needs <code>api</code>. It stays in this browser.
          </>
        }
      />
    </div>
  );
}
