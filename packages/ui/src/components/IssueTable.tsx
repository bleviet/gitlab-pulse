import { Fragment, useEffect, useMemo, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ListTree } from "lucide-react";
import { sortIssuesDefault, sortIssuesHierarchy, type HierarchyRow } from "../lib/board";
import { httpUrl, isPlainLeftClick } from "../lib/clicks";
import { getPriorityColor, hexWithAlpha } from "../lib/colors";
import { assigneeName } from "../lib/facets";
import { matchesQuery, type JumpMarks } from "../lib/jump";
import { mergeRequestTitle } from "../lib/mergeRequests";
import type { Reminder } from "../lib/reminders";
import { DEFAULT_LAYOUT, type ColumnId, type TableLayout } from "../lib/tableColumns";
import type { IssueFacets, IssueItem, LabelStyle, MergeRequestItem, ThemeMode } from "../lib/types";
import { IssueSnippet } from "./IssueSnippet";
import { JumpBadge, JumpText } from "./JumpMarks";
import { LabelPill } from "./LabelPill";
import { ReminderChip } from "./ReminderChip";

interface IssueTableProps {
  issues: IssueItem[];
  facets: IssueFacets;
  /** Description excerpts by issue id, for the issues the search found only there. */
  snippets?: ReadonlyMap<number, string>;
  /**
   * Ids of the issues found only through their description. They form a
   * separate group after the field matches, with a group row.
   */
  descriptionIds?: ReadonlySet<number>;
  onHideDescriptions?: () => void;
  onFilterAssignee?: (assignee: string) => void;
  onFilterMilestone?: (milestone: string) => void;
  onFilterLabel?: (label: string) => void;
  labelStyles: Record<string, LabelStyle>;
  palette: Record<string, string>;
  priorityOrder: string[];
  theme: ThemeMode;
  pageStart: number;
  pageStop: number;
  coveredIds: ReadonlySet<number>;
  activeIssueId: number | null;
  onOpenIssue: (issueId: number) => void;
  onShowIssue: (issueId: number) => void;
  onToggleCovered: (issueId: number) => void;
  /** Called with the issue ids of the rows on the current page, in row order, whenever they change. */
  onPageIssueIds?: (ids: number[]) => void;
  /** Called with the ids of all rows in the order shown, over every page, whenever that order changes. */
  onOrderIds?: (ids: number[]) => void;
  /** The issue under the keyboard cursor, if any. */
  cursorId?: number | null;
  /** Set while the jump prompt is open: the matches are marked and the labelled rows show their letter. */
  jump?: JumpMarks;
  /** The reminders by issue id, `today` as a local date key, and the opener of an issue's reminder dialog. */
  reminders?: ReadonlyMap<number, Reminder>;
  today?: string;
  onEditReminder?: (issueId: number) => void;
  /** The optional columns, their order and which are shown. Title is always first. */
  layout?: TableLayout;
  /** The open merge requests of each issue, by issue id, for the Merge requests column. */
  mergeRequests?: ReadonlyMap<number, readonly MergeRequestItem[]>;
}

const NO_MERGE_REQUESTS: readonly MergeRequestItem[] = [];
/** How many merge requests the column lists before "+n". */
const MERGE_REQUESTS_SHOWN = 3;

const columnHelper = createColumnHelper<HierarchyRow>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyColumn = ColumnDef<HierarchyRow, any>;

const EMPTY_CELL = <span style={{ whiteSpace: "nowrap", color: "var(--muted)" }}>—</span>;

const UTC_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A timestamp or plain date as epoch milliseconds; undefined when there is none, so it sorts last. */
function timestampMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

function textCell(value: string | undefined) {
  return value ? <span style={{ whiteSpace: "nowrap" }}>{value}</span> : EMPTY_CELL;
}

/** A UTC calendar day, so a plain date such as a milestone due date does not shift with the time zone. */
function dayCell(ms: number | undefined) {
  return ms === undefined ? EMPTY_CELL : <span style={{ whiteSpace: "nowrap" }}>{UTC_DAY.format(ms)}</span>;
}

function daysCell(value: number | undefined) {
  if (value === undefined) return EMPTY_CELL;
  return (
    <span style={{ fontFamily: "var(--font-mono)", whiteSpace: "nowrap", color: "var(--text)" }}>
      {value} d
    </span>
  );
}

/** Label pills; with `onFilterLabel` each one is a button that filters the list by that label. */
function LabelPills({
  names,
  labelStyles,
  onFilterLabel,
}: {
  names: string[];
  labelStyles: Record<string, LabelStyle>;
  onFilterLabel?: (label: string) => void;
}) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
      {names.map((name) => {
        const pill = (
          <LabelPill
            key={name}
            name={name}
            color={labelStyles[name]?.color}
            textColor={labelStyles[name]?.text_color}
          />
        );
        if (!onFilterLabel) return pill;
        return (
          <button
            key={name}
            type="button"
            className="cell-filter-btn cell-filter-label"
            title="Filter by this label"
            onClick={(e) => {
              e.stopPropagation();
              onFilterLabel(name);
            }}
          >
            {pill}
          </button>
        );
      })}
    </div>
  );
}

/** The first merge requests of an issue as !iid links to GitLab, then "+n"; only the title link opens the drawer. */
function MergeRequestLinks({ mergeRequests }: { mergeRequests: readonly MergeRequestItem[] }) {
  if (mergeRequests.length === 0) return EMPTY_CELL;
  return (
    <span className="issue-mr-links">
      {mergeRequests.slice(0, MERGE_REQUESTS_SHOWN).map((mr) => {
        const href = httpUrl(mr.web_url);
        const className = `issue-mr-link${mr.draft ? " is-draft" : ""}`;
        const label = `!${mr.iid}${mr.draft ? " (draft)" : ""}`;
        return href ? (
          <a
            key={mr.id}
            className={className}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={mergeRequestTitle(mr)}
            aria-label={label}
          >
            !{mr.iid}
          </a>
        ) : (
          <span key={mr.id} className={className} title={mergeRequestTitle(mr)} aria-label={label}>
            !{mr.iid}
          </span>
        );
      })}
      {mergeRequests.length > MERGE_REQUESTS_SHOWN && (
        <span className="issue-mr-more">+{mergeRequests.length - MERGE_REQUESTS_SHOWN}</span>
      )}
    </span>
  );
}

export function IssueTable({
  issues,
  facets,
  snippets,
  descriptionIds,
  onHideDescriptions,
  onFilterAssignee,
  onFilterMilestone,
  onFilterLabel,
  labelStyles,
  palette,
  priorityOrder,
  theme,
  pageStart,
  pageStop,
  coveredIds,
  activeIssueId,
  onOpenIssue,
  onShowIssue,
  onToggleCovered,
  onPageIssueIds,
  onOrderIds,
  cursorId = null,
  jump,
  reminders,
  today = "",
  onEditReminder,
  layout = DEFAULT_LAYOUT,
  mergeRequests,
}: IssueTableProps) {
  const [userSorting, setUserSorting] = useState<SortingState>([]);

  const data = useMemo(() => {
    const isDescription = (issue: IssueItem) => descriptionIds?.has(issue.id) === true;
    const byFields = issues.filter((issue) => !isDescription(issue));
    const byDescription = issues.filter(isDescription);
    return [
      ...sortIssuesHierarchy(sortIssuesDefault(byFields)),
      ...sortIssuesHierarchy(sortIssuesDefault(byDescription)),
    ];
  }, [issues, descriptionIds]);

  const hasAnyContexts = useMemo(
    () => issues.some((issue) => issue.contexts.length > 0),
    [issues],
  );

  const shownColumns = useMemo(
    () =>
      layout.filter(
        ({ id, visible }) =>
          visible && !(id === "context" && !hasAnyContexts) && !(id === "stage" && facets.stage),
      ),
    [layout, hasAnyContexts, facets.stage],
  );

  // A sort on a column that is not in the table is ignored, so the table is unsorted: default order and indentation.
  const sorting = useMemo(
    () => userSorting.filter(({ id }) => id === "title" || shownColumns.some((column) => column.id === id)),
    [userSorting, shownColumns],
  );

  const iidColWidth = useMemo(() => {
    let maxDigits = 3;
    for (const issue of issues) {
      const len = String(issue.iid).length;
      if (len > maxDigits) maxDigits = len;
    }
    return `${maxDigits + 1.5}ch`;
  }, [issues]);

  const columns = useMemo(() => {
    const showHierarchyIndent = sorting.length === 0;
    const cols: AnyColumn[] = [
      columnHelper.accessor((row) => row.issue.title, {
        id: "title",
        header: "Title",
        cell: (info) => {
          const { issue, depth, childCount } = info.row.original;
          const indentPx = showHierarchyIndent && depth > 0 ? depth * 18 : 0;
          const isCovered = coveredIds.has(issue.id);
          const isActive = activeIssueId === issue.id;
          const jumpLabel = jump?.labels.get(issue.id);
          const reminder = reminders?.get(issue.id);
          const innerContent = (
            <>
              <span className="issue-iid-prefix">
                <JumpText text={`#${issue.iid}`} query={jump?.query ?? ""} />
              </span>
              <span
                className="issue-title-text"
                style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
              >
                {showHierarchyIndent && depth > 0 && (
                  <span className="issue-hierarchy-arrow" aria-hidden="true">
                    ↳
                  </span>
                )}
                <JumpText text={issue.title} query={jump?.query ?? ""} />
              </span>
            </>
          );
          const snippet = snippets?.get(issue.id);
          const isDescriptionHit = descriptionIds?.has(issue.id) === true;
          return (
            <>
            <div className="issue-title-cell" style={{ minWidth: "240px" }}>
              {jumpLabel !== undefined && <JumpBadge label={jumpLabel} />}
              <button
                type="button"
                className={`issue-cover-btn ${isCovered ? "covered" : ""}`}
                aria-pressed={isCovered}
                aria-label={
                  isCovered
                    ? `Unmark #${issue.iid} as covered today`
                    : `Mark #${issue.iid} as covered today`
                }
                title={
                  isCovered
                    ? "Covered today — click to unmark"
                    : "Mark as covered today"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCovered(issue.id);
                }}
              >
                {isCovered && <Check size={11} strokeWidth={3} aria-hidden="true" />}
              </button>
              {issue.web_url ? (
                <a
                  href={issue.web_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="issue-link"
                  onClick={(e) => {
                    onOpenIssue(issue.id);
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      onShowIssue(issue.id);
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) onOpenIssue(issue.id);
                  }}
                >
                  {innerContent}
                </a>
              ) : (
                <span
                  className="issue-link"
                  style={{ cursor: "pointer" }}
                  onClick={() => {
                    onOpenIssue(issue.id);
                    onShowIssue(issue.id);
                  }}
                >
                  {innerContent}
                </span>
              )}
              {childCount > 0 && (
                <span
                  className="issue-children-badge"
                  title={`${childCount} child task${childCount === 1 ? "" : "s"}`}
                  aria-label={`${childCount} child task${childCount === 1 ? "" : "s"}`}
                >
                  <ListTree size={11} aria-hidden="true" />
                  <span>{childCount}</span>
                </span>
              )}
              {reminder && (
                <ReminderChip reminder={reminder} today={today} onEdit={() => onEditReminder?.(issue.id)} />
              )}
              {isActive && (
                <span className="issue-viewing-tag" title="Currently viewing">
                  Viewing
                </span>
              )}
            </div>
            {(snippet !== undefined || isDescriptionHit) && (
              <IssueSnippet snippet={snippet} marker={isDescriptionHit} />
            )}
            </>
          );
        },
      }),
    ];

    const optional: Record<ColumnId, AnyColumn> = {
      context: columnHelper.accessor((row) => row.issue.contexts.join(", "), {
        id: "context",
        header: "Context",
        cell: (info) => {
          const contexts = info.row.original.issue.contexts;
          if (contexts.length === 0) return null;
          return <LabelPills names={contexts} labelStyles={labelStyles} onFilterLabel={onFilterLabel} />;
        },
      }),
      stage: columnHelper.accessor((row) => row.issue.stage, {
        id: "stage",
        header: "Stage",
        cell: (info) => <span style={{ whiteSpace: "nowrap" }}>{info.getValue()}</span>,
      }),
      priority: columnHelper.accessor((row) => row.issue.priority || "Unset", {
        id: "priority",
        header: "Priority",
        sortingFn: (rowA, rowB) => {
          const rankA = rowA.original.issue.priority_rank ?? Number.MAX_SAFE_INTEGER;
          const rankB = rowB.original.issue.priority_rank ?? Number.MAX_SAFE_INTEGER;
          if (rankA !== rankB) return rankA - rankB;
          return (rowA.original.issue.priority || "Unset").localeCompare(
            rowB.original.issue.priority || "Unset",
          );
        },
        cell: (info) => {
          const prio = info.getValue();
          const color = getPriorityColor(prio, palette, priorityOrder, theme);
          return (
            <span
              className="prio-badge"
              style={{
                backgroundColor: hexWithAlpha(color, 0.16),
                color,
              }}
            >
              {prio}
            </span>
          );
        },
      }),
      days_in_stage: columnHelper.accessor((row) => row.issue.days_in_stage, {
        id: "days_in_stage",
        header: "In stage",
        cell: (info) => {
          const stale = info.row.original.issue.is_stale;
          return (
            <span
              style={{
                fontFamily: "var(--font-mono)",
                whiteSpace: "nowrap",
                color: stale ? "var(--node-pink)" : "var(--text)",
                fontWeight: stale ? 700 : 400,
              }}
            >
              {info.getValue()} d
            </span>
          );
        },
      }),
      milestone: columnHelper.accessor((row) => row.issue.milestone ?? "", {
        id: "milestone",
        header: "Milestone",
        cell: (info) => {
          const milestone: string = info.getValue();
          if (!milestone) return EMPTY_CELL;
          return (
            <button
              type="button"
              className="cell-filter-btn"
              title="Filter by this milestone"
              onClick={(e) => {
                e.stopPropagation();
                onFilterMilestone?.(milestone);
              }}
            >
              {milestone}
            </button>
          );
        },
      }),
      assignee: columnHelper.accessor((row) => row.issue.assignee, {
        id: "assignee",
        header: "Assignee",
        cell: (info) => {
          const assignee = assigneeName(info.row.original.issue);
          return (
            <button
              type="button"
              className={`cell-filter-btn${assignee === "Unassigned" ? " muted" : ""}`}
              title="Filter by this assignee"
              onClick={(e) => {
                e.stopPropagation();
                onFilterAssignee?.(assignee);
              }}
            >
              <JumpText
                text={assignee}
                query={info.row.original.issue.assignee ? (jump?.query ?? "") : ""}
              />
            </button>
          );
        },
      }),
      quality_hints: columnHelper.accessor((row) => row.issue.quality_hints.join(" | ") || undefined, {
        id: "quality_hints",
        header: "Quality hints",
        sortUndefined: "last",
        sortDescFirst: false,
        cell: (info) => (
          <span style={{ color: "var(--gold)", fontSize: "0.78rem" }}>{info.getValue()}</span>
        ),
      }),
      issue_type: columnHelper.accessor((row) => row.issue.issue_type ?? undefined, {
        id: "issue_type",
        header: "Type",
        sortUndefined: "last",
        sortDescFirst: false,
        cell: (info) => textCell(info.getValue()),
      }),
      team: columnHelper.accessor((row) => row.issue.team ?? undefined, {
        id: "team",
        header: "Team",
        sortUndefined: "last",
        sortDescFirst: false,
        cell: (info) => textCell(info.getValue()),
      }),
      impact: columnHelper.accessor((row) => row.issue.impact ?? undefined, {
        id: "impact",
        header: "Impact",
        sortUndefined: "last",
        sortDescFirst: false,
        cell: (info) => textCell(info.getValue()),
      }),
      labels: columnHelper.accessor((row) => row.issue.labels.join(", ") || undefined, {
        id: "labels",
        header: "Labels",
        sortUndefined: "last",
        sortDescFirst: false,
        cell: (info) => {
          const labels = info.row.original.issue.labels;
          if (labels.length === 0) return EMPTY_CELL;
          return <LabelPills names={labels} labelStyles={labelStyles} onFilterLabel={onFilterLabel} />;
        },
      }),
      merge_requests: columnHelper.accessor((row) => mergeRequests?.get(row.issue.id)?.length ?? 0, {
        id: "merge_requests",
        header: "Merge requests",
        cell: (info) => (
          <MergeRequestLinks mergeRequests={mergeRequests?.get(info.row.original.issue.id) ?? NO_MERGE_REQUESTS} />
        ),
      }),
      state: columnHelper.accessor((row) => (row.issue.state === "closed" ? "Closed" : "Open"), {
        id: "state",
        header: "State",
        cell: (info) => textCell(info.getValue()),
      }),
      age_days: columnHelper.accessor((row) => row.issue.age_days, {
        id: "age_days",
        header: "Age",
        cell: (info) => daysCell(info.getValue()),
      }),
      created_at: columnHelper.accessor((row) => timestampMs(row.issue.created_at), {
        id: "created_at",
        header: "Created",
        sortUndefined: "last",
        cell: (info) => dayCell(info.getValue()),
      }),
      updated_at: columnHelper.accessor((row) => timestampMs(row.issue.updated_at), {
        id: "updated_at",
        header: "Updated",
        sortUndefined: "last",
        cell: (info) => dayCell(info.getValue()),
      }),
      closed_at: columnHelper.accessor((row) => timestampMs(row.issue.closed_at), {
        id: "closed_at",
        header: "Closed",
        sortUndefined: "last",
        cell: (info) => dayCell(info.getValue()),
      }),
      cycle_time: columnHelper.accessor((row) => row.issue.cycle_time ?? undefined, {
        id: "cycle_time",
        header: "Cycle time",
        sortUndefined: "last",
        cell: (info) => daysCell(info.getValue()),
      }),
      milestone_due_date: columnHelper.accessor((row) => timestampMs(row.issue.milestone_due_date), {
        id: "milestone_due_date",
        header: "Milestone due",
        sortUndefined: "last",
        cell: (info) => dayCell(info.getValue()),
      }),
    };

    cols.push(...shownColumns.map(({ id }) => optional[id]));
    return cols;
  }, [
    activeIssueId,
    coveredIds,
    descriptionIds,
    jump,
    labelStyles,
    mergeRequests,
    onEditReminder,
    onFilterAssignee,
    onFilterLabel,
    onFilterMilestone,
    onOpenIssue,
    onShowIssue,
    onToggleCovered,
    palette,
    priorityOrder,
    reminders,
    shownColumns,
    snippets,
    sorting.length,
    theme,
    today,
  ]);

  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setUserSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const sortedRows = table.getRowModel().rows;
  const allRows = useMemo(() => {
    if (!descriptionIds || descriptionIds.size === 0) return sortedRows;
    const isDescription = (row: (typeof sortedRows)[number]) => descriptionIds.has(row.original.issue.id);
    return [...sortedRows.filter((row) => !isDescription(row)), ...sortedRows.filter(isDescription)];
  }, [sortedRows, descriptionIds]);
  const pageRows = allRows.slice(pageStart, pageStop);
  // Kept while it is the sorted column, so a page without hints still has the header to undo the sort.
  const showQualityHints =
    sorting.some(({ id }) => id === "quality_hints") ||
    pageRows.some((row) => row.original.issue.quality_hints.length > 0);
  const columnCount = table
    .getVisibleLeafColumns()
    .filter((column) => showQualityHints || column.id !== "quality_hints").length;
  const descriptionCount = useMemo(
    () => issues.filter((issue) => descriptionIds?.has(issue.id)).length,
    [issues, descriptionIds],
  );
  const pageIdsKey = pageRows.map((row) => row.original.issue.id).join(",");

  const orderKey = allRows.map((row) => row.original.issue.id).join(",");
  useEffect(() => {
    onOrderIds?.(orderKey === "" ? [] : orderKey.split(",").map(Number));
  }, [orderKey, onOrderIds]);

  useEffect(() => {
    onPageIssueIds?.(pageIdsKey === "" ? [] : pageIdsKey.split(",").map(Number));
  }, [pageIdsKey, onPageIssueIds]);

  if (issues.length === 0) {
    return (
      <div style={{ padding: "1.5rem", textAlign: "center", color: "var(--muted)" }}>
        No matching issues.
      </div>
    );
  }

  return (
    <div className="issue-table-wrap">
      <table className="issue-table" style={{ ["--iid-col-w" as string]: iidColWidth }}>
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => {
                if (header.column.id === "quality_hints" && !showQualityHints) {
                  return null;
                }
                const sorted = header.column.getIsSorted();
                return (
                  <th key={header.id}>
                    <button
                      type="button"
                      className="sort-header"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                      {sorted === "asc" ? (
                        <ArrowUp size={12} />
                      ) : sorted === "desc" ? (
                        <ArrowDown size={12} />
                      ) : (
                        <ArrowUpDown size={12} opacity={0.45} />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {pageRows.map((row, index) => {
            const issueId = row.original.issue.id;
            const isCovered = coveredIds.has(issueId);
            const isActive = activeIssueId === issueId;
            const isCursor = cursorId === issueId;
            const rowClass = [
              isCovered ? "issue-row-covered" : "",
              isActive ? "issue-row-active" : "",
              isCursor ? "issue-row-cursor" : "",
              jump && matchesQuery(row.original.issue, jump.query) ? "issue-row-jump" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const startsGroup =
              descriptionIds?.has(issueId) === true &&
              (index === 0 || descriptionIds.has(pageRows[index - 1]?.original.issue.id ?? -1) === false);
            return (
              <Fragment key={issueId}>
                {startsGroup && (
                  <tr className="issue-group-row">
                    <td colSpan={columnCount}>
                      <span>Found in descriptions ({descriptionCount})</span>
                      {onHideDescriptions && (
                        <button type="button" onClick={onHideDescriptions}>
                          Hide
                        </button>
                      )}
                    </td>
                  </tr>
                )}
                <tr
                  className={rowClass || undefined}
                  data-issue-id={issueId}
                  aria-current={isCursor ? "true" : undefined}
                >
                  {row.getVisibleCells().map((cell) => {
                    if (cell.column.id === "quality_hints" && !showQualityHints) {
                      return null;
                    }
                    return <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>;
                  })}
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
