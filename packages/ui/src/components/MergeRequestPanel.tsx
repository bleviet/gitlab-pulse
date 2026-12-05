import { useMemo, useRef, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, X } from "lucide-react";
import { openRowInGitLab } from "../lib/clicks";
import { dayLabel, sortedUnique, usePaging } from "../lib/listTable";
import {
  filterMergeRequests,
  mergeRequestFiltersActive,
  mergeRequestProject,
  mergeRequestTitle,
  nextSort,
  NO_MERGE_REQUEST_FILTERS,
  sortMergeRequests,
  type MergeRequestFilters,
  type MergeRequestSort,
  type MergeRequestSortKey,
} from "../lib/mergeRequests";
import type { GitLabUser, IssueItem, MergeRequestItem } from "../lib/types";
import { useRowCursor } from "../lib/useRowCursor";
import { DrawerLink, ExternalLink } from "./ListLinks";
import { ListPanelFrame, ListSearch, ListSelect } from "./ListPanelFrame";

const COLUMNS: readonly { key: MergeRequestSortKey; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "project", label: "Project" },
  { key: "author", label: "Author" },
  { key: "reviewers", label: "Reviewers" },
  { key: "issues", label: "Issues" },
  { key: "updated", label: "Updated" },
];

const options = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

interface MergeRequestPanelProps {
  /** The open merge requests of the payload, newest update first. */
  mergeRequests: readonly MergeRequestItem[];
  /** Every issue of the dashboard: the ones a merge request relates to open in the drawer. */
  issues: readonly IssueItem[];
  filters: MergeRequestFilters;
  onChangeFilters: (filters: MergeRequestFilters) => void;
  sort: MergeRequestSort | null;
  onChangeSort: (sort: MergeRequestSort | null) => void;
  /** The user Mine stands for; null while unknown. */
  me: GitLabUser | null;
  /** The switch between the lists. */
  controls: ReactNode;
  /** A scope filter is active; it does not apply to this list. */
  scopeActive: boolean;
  onShowIssue: (issueId: number) => void;
  /** The keyboard shortcuts preference; the row cursor is hidden while it is off. */
  shortcutsEnabled?: boolean;
  onNotify?: (message: string, tone?: "error") => void;
}

export function MergeRequestPanel({
  mergeRequests,
  issues,
  filters,
  onChangeFilters,
  sort,
  onChangeSort,
  me,
  controls,
  scopeActive,
  onShowIssue,
  shortcutsEnabled = true,
  onNotify,
}: MergeRequestPanelProps) {
  const issueById = useMemo(() => new Map(issues.map((issue) => [issue.id, issue])), [issues]);
  const issuesOf = (mr: MergeRequestItem): IssueItem[] => mr.issue_ids.flatMap((id) => issueById.get(id) ?? []);

  const shown = useMemo(() => {
    const filtered = filterMergeRequests(mergeRequests, filters, me?.username ?? null);
    return sortMergeRequests(filtered, sort, (mr) => mr.issue_ids.filter((id) => issueById.has(id)).length);
  }, [mergeRequests, filters, me, sort, issueById]);

  const projects = useMemo(() => sortedUnique(mergeRequests.map(mergeRequestProject)), [mergeRequests]);
  const authors = useMemo(() => sortedUnique(mergeRequests.map((mr) => mr.author)), [mergeRequests]);
  const reviewers = useMemo(() => sortedUnique(mergeRequests.flatMap((mr) => mr.reviewers)), [mergeRequests]);

  const paging = usePaging(
    shown.length,
    [filters.query, filters.project, filters.author, filters.reviewer, filters.mine, sort?.key, sort?.dir].join("\u0000"),
  );
  const pageRows = shown.slice(paging.start, paging.stop);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const cursor = useRowCursor({
    rows: shown,
    paging,
    enabled: shortcutsEnabled,
    bodyRef,
    searchRef,
    onOpen: (mr) => openRowInGitLab(mr.web_url, "merge request", onNotify),
  });
  const iidWidth = `${Math.max(3, ...pageRows.map((mr) => String(mr.iid).length)) + 1.5}ch`;
  const set = (patch: Partial<MergeRequestFilters>) => onChangeFilters({ ...filters, ...patch });

  const summary = (
    <>
      <span className="issue-count-caption">
        {shown.length.toLocaleString()} merge request{shown.length === 1 ? "" : "s"}
      </span>
      {filters.mine && (
        <button type="button" className="filter-chip" title="Remove filter" onClick={() => set({ mine: false })}>
          <span>{me ? `Mine: @${me.username}` : "Mine"}</span>
          <X size={12} aria-hidden="true" />
        </button>
      )}
      {mergeRequestFiltersActive(filters) && (
        <button type="button" className="clear-all-btn" onClick={() => onChangeFilters(NO_MERGE_REQUEST_FILTERS)}>
          Clear all
        </button>
      )}
    </>
  );

  return (
    <ListPanelFrame
      label="Merge requests"
      controls={controls}
      summary={summary}
      paging={paging}
      bodyRef={bodyRef}
      onBodyClick={cursor.onBodyClick}
      announcement={cursor.row ? `Merge request !${cursor.row.iid} ${mergeRequestTitle(cursor.row)}` : ""}
      filters={
        <>
          <ListSearch
            label="Search merge requests"
            value={filters.query}
            onChange={(query) => set({ query })}
            inputRef={searchRef}
            onSubmit={cursor.submitSearch}
          />
          <ListSelect
            label="Project"
            allLabel="All projects"
            value={filters.project}
            options={options(projects)}
            onChange={(project) => set({ project })}
          />
          <ListSelect
            label="Author"
            allLabel="All authors"
            value={filters.author}
            options={options(authors)}
            onChange={(author) => set({ author })}
          />
          <ListSelect
            label="Reviewer"
            allLabel="All reviewers"
            value={filters.reviewer}
            options={options(reviewers)}
            onChange={(reviewer) => set({ reviewer })}
          />
        </>
      }
      note={
        scopeActive && (
          <p className="list-note" role="note">
            The scope and the charts do not filter this list.
          </p>
        )
      }
    >
      {shown.length === 0 ? (
        <div className="list-empty" role="status">
          {mergeRequests.length === 0 ? "No open merge requests." : "No matching merge requests."}
        </div>
      ) : (
        <div className="issue-table-wrap">
          <table className="issue-table list-table" style={{ ["--iid-col-w" as string]: iidWidth }}>
            <thead>
              <tr>
                {COLUMNS.map(({ key, label }) => {
                  const dir = sort?.key === key ? sort.dir : null;
                  return (
                    <th key={key} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}>
                      <button type="button" className="sort-header" onClick={() => onChangeSort(nextSort(sort, key))}>
                        <span>{label}</span>
                        {dir === "asc" ? (
                          <ArrowUp size={12} />
                        ) : dir === "desc" ? (
                          <ArrowDown size={12} />
                        ) : (
                          <ArrowUpDown size={12} opacity={0.45} />
                        )}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((mr) => (
                <tr
                  key={mr.id}
                  data-row-id={mr.id}
                  className={cursor.row?.id === mr.id ? "issue-row-cursor" : undefined}
                  aria-current={cursor.row?.id === mr.id ? "true" : undefined}
                >
                  <td>
                    <div className="list-title-cell">
                      <ExternalLink url={mr.web_url} className="issue-link" title={mergeRequestTitle(mr)}>
                        <span className="issue-iid-prefix">!{mr.iid}</span>
                        <span className="issue-title-text list-clamp">{mergeRequestTitle(mr)}</span>
                      </ExternalLink>
                      {mr.draft && <span className="list-chip">Draft</span>}
                    </div>
                  </td>
                  <td className="list-ellipsis" title={mergeRequestProject(mr)}>
                    {mergeRequestProject(mr)}
                  </td>
                  <td>{mr.author ?? <span className="list-none">—</span>}</td>
                  <td className="list-wrap">
                    {mr.reviewers.length > 0 ? mr.reviewers.join(", ") : <span className="list-none">—</span>}
                  </td>
                  <td>
                    <IssueRefs issues={issuesOf(mr)} onShowIssue={onShowIssue} />
                  </td>
                  <td className="list-nowrap">
                    <span title={mr.updated_at}>{dayLabel(mr.updated_at)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPanelFrame>
  );
}

/** The issues of the dashboard a merge request relates to, as #iid; each opens in the drawer. */
function IssueRefs({ issues, onShowIssue }: { issues: readonly IssueItem[]; onShowIssue: (issueId: number) => void }) {
  if (issues.length === 0) return <span className="list-none">—</span>;
  return (
    <span className="list-refs">
      {issues.map((issue) => (
        <DrawerLink key={issue.id} url={issue.web_url} issue={issue} onShowIssue={onShowIssue} title={issue.title}>
          #{issue.iid}
        </DrawerLink>
      ))}
    </span>
  );
}
