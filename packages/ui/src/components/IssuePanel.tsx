import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  KanbanSquare,
  Pencil,
  RotateCcw,
  Table2,
  X,
} from "lucide-react";
import { getBoardLanes, sortIssuesDefault } from "../lib/board";
import { applyFacets, buildFacetChips, withoutFacet } from "../lib/facets";
import { buildSuggestionSource, type SuggestionKind } from "../lib/searchSuggestions";
import { activeSearchQuery } from "../lib/search";
import { containsId, firstId, halfPage, jumpRow, locate, moveLane, moveRows } from "../lib/listCursor";
import {
  assignLabels,
  continuingChars,
  findMatches,
  idsInView,
  intersectRects,
  pickMatch,
  type JumpMarks,
} from "../lib/jump";
import { openExternal } from "../lib/clicks";
import { issueReference } from "../lib/projectInventory";
import { NO_REMINDERS, type RemindersApi } from "../lib/reminders";
import { clearLayout, DEFAULT_LAYOUT, loadLayout, saveLayout, type TableLayout } from "../lib/tableColumns";
import { useCommandHandler } from "../lib/vimKeys";
import { useIssueTextHits } from "../lib/useIssueTextHits";
import { useIssueTextSnippets } from "../lib/useIssueTextSnippets";
import {
  createEmptyStandupState,
  filterIssuesByCoverage,
  markIssueOpened,
  nextCoveredFilterMode,
  parseStandupState,
  STANDUP_UNDO_MS,
  STANDUP_STORAGE_KEY,
  toggleIssueCovered,
  type CoveredFilterMode,
  type StandupState,
} from "../lib/standup";
import type {
  GlobalFilters,
  IssueFacets,
  IssueItem,
  IssueViewMode,
  LabelStyle,
  MergeRequestItem,
  ThemeMode,
  ValueMode,
} from "../lib/types";
import { ColumnPicker } from "./ColumnPicker";
import { IssueBoard } from "./IssueBoard";
import { IssueJumpPrompt } from "./IssueJumpPrompt";
import { IssueSearchInput } from "./IssueSearchInput";
import { IssueTable } from "./IssueTable";
import { RemindersStrip } from "./RemindersStrip";

interface IssuePanelProps {
  issues: IssueItem[];
  overviewStages: string[];
  facets: IssueFacets;
  globalFilters: GlobalFilters;
  defaultStartDate: string;
  defaultEndDate: string;
  chartsVisible: boolean;
  viewMode: IssueViewMode;
  labelStyles: Record<string, LabelStyle>;
  palette: Record<string, string>;
  priorityOrder: string[];
  theme: ThemeMode;
  valueMode: ValueMode;
  summaryBar?: ReactNode;
  /** Changes when the dashboard data is reloaded; description hits are fetched again. */
  dataVersion?: string;
  onChangeViewMode: (mode: IssueViewMode) => void;
  onChangeFacets: (next: IssueFacets) => void;
  onRemoveSidebarFilter: (key: string) => void;
  /** Sets the global milestone filter (the one of the sidebar and the scope bar). */
  onSetMilestone: (milestone: string) => void;
  onClearAll: () => void;
  onShowIssue: (issueId: number) => void;
  onCloseIssue?: () => void;
  editMode?: boolean;
  stagesPopoverOpen?: boolean;
  onEditStages?: (anchor: HTMLElement | null) => void;
  /** The issue open in the drawer. It follows the cursor only while the keyboard works in the drawer. */
  openIssue?: IssueItem | null;
  /** The keyboard works in the drawer: j and k step the open issue along the list, v and yy act on it. */
  drawerFocused?: boolean;
  /** The keyboard shortcuts preference; the list cursor is hidden while it is off. */
  shortcutsEnabled?: boolean;
  onNotify?: (message: string, tone?: "error", action?: ToastAction) => void;
  /** Every issue of the dashboard data, for the reminders strip (`issues` is narrowed by the scope). */
  allIssues?: IssueItem[];
  reminders?: RemindersApi;
  /** The Reminders filter: only issues that have a reminder. It is not part of the URL. */
  remindersOnly?: boolean;
  onChangeRemindersOnly?: (on: boolean) => void;
  /** Opens the reminder dialog of an issue. */
  onEditReminder?: (issue: IssueItem) => void;
  /** First in the toolbar: the switch between the lists of the main area and the Mine toggle. */
  listControls?: ReactNode;
  /** The open merge requests of each issue, by issue id, for the Merge requests column. */
  mergeRequests?: ReadonlyMap<number, readonly MergeRequestItem[]>;
}

const NO_IDS: ReadonlySet<number> = new Set();

/** A button in a toast, for an action that can be taken back. */
export interface ToastAction {
  label: string;
  run: () => void;
}

const COVERED_FILTER_TOASTS: Record<CoveredFilterMode, string> = {
  all: "Showing all issues",
  remaining: "Showing remaining issues",
  covered: "Showing issues covered today",
};

const STATE_TOASTS: Record<"opened" | "closed" | "all", string> = {
  opened: "Showing open issues",
  closed: "Showing closed issues",
  all: "Showing open and closed issues",
};

type TablePageSize = "fit" | 10 | 20 | 30;
type BoardPageSize = 10 | 20 | 30;

export function IssuePanel({
  issues,
  overviewStages,
  facets,
  globalFilters,
  defaultStartDate,
  defaultEndDate,
  chartsVisible,
  viewMode,
  labelStyles,
  palette,
  priorityOrder,
  theme,
  valueMode,
  summaryBar,
  dataVersion,
  onChangeViewMode,
  onChangeFacets,
  onRemoveSidebarFilter,
  onSetMilestone,
  onClearAll,
  onShowIssue,
  onCloseIssue,
  editMode = false,
  stagesPopoverOpen = false,
  onEditStages,
  openIssue = null,
  drawerFocused = false,
  shortcutsEnabled = true,
  onNotify,
  allIssues,
  reminders = NO_REMINDERS,
  remindersOnly = false,
  onChangeRemindersOnly,
  onEditReminder,
  listControls,
  mergeRequests,
}: IssuePanelProps) {
  const [tableSize, setTableSize] = useState<TablePageSize>("fit");
  const [columnLayout, setColumnLayout] = useState<TableLayout>(loadLayout);
  const [boardSize, setBoardSize] = useState<BoardPageSize>(10);
  const [pageIndex, setPageIndex] = useState(0);
  const [fitRows, setFitRows] = useState(16);
  const [standupState, setStandupState] = useState<StandupState>(() => {
    try {
      return parseStandupState(localStorage.getItem(STANDUP_STORAGE_KEY));
    } catch {
      return createEmptyStandupState();
    }
  });
  const [coveredFilterMode, setCoveredFilterMode] = useState<CoveredFilterMode>("all");
  const panelRef = useRef<HTMLElement | null>(null);
  const headRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STANDUP_STORAGE_KEY, JSON.stringify(standupState));
    } catch {
      // ignore storage restriction
    }
  }, [standupState]);

  const coveredSet = useMemo(
    () => new Set(standupState.coveredIds),
    [standupState.coveredIds],
  );

  // The Reminders filter narrows the issues before every other count and filter.
  const baseIssues = useMemo(
    () => (remindersOnly ? issues.filter((issue) => reminders.byIssue.has(issue.id)) : issues),
    [issues, remindersOnly, reminders.byIssue],
  );

  const textHits = useIssueTextHits(activeSearchQuery(facets.query ?? ""), dataVersion);
  const includeDescriptions = facets.desc === true && viewMode === "table";
  const listedHitIds = includeDescriptions ? textHits.ids : undefined;
  const facetFilteredIssues = useMemo(
    () => applyFacets(baseIssues, facets, undefined, listedHitIds),
    [baseIssues, facets, listedHitIds],
  );

  const suggestionSource = useMemo(() => buildSuggestionSource(issues), [issues]);

  // What the table or the board shows right now, in order: one lane for the table's page.
  const [reported, setReported] = useState<{ mode: IssueViewMode; lanes: number[][] } | null>(null);
  const handleTableIds = useCallback(
    (ids: number[]) => setReported({ mode: "table", lanes: [ids] }),
    [],
  );
  const handleBoardLanes = useCallback(
    (lanes: number[][]) => setReported({ mode: "board", lanes }),
    [],
  );
  // Every table row in the order shown, over all pages: where an issue is when it is off the page.
  const [tableOrder, setTableOrder] = useState<number[] | null>(null);
  const pageIssueIds = useMemo(
    () => (reported?.mode === "table" ? (reported.lanes[0] ?? []) : []),
    [reported],
  );

  const coveredInViewCount = useMemo(
    () => facetFilteredIssues.filter((issue) => coveredSet.has(issue.id)).length,
    [facetFilteredIssues, coveredSet],
  );

  const totalCoveredToday = standupState.coveredIds.length;
  const effectiveCoveredFilter: CoveredFilterMode =
    totalCoveredToday === 0 ? "all" : coveredFilterMode;

  const filteredIssues = useMemo(
    () => filterIssuesByCoverage(facetFilteredIssues, coveredSet, effectiveCoveredFilter),
    [facetFilteredIssues, coveredSet, effectiveCoveredFilter],
  );

  /**
   * Description-only hits that pass the other facets and the covered filter.
   * Without hits nothing is computed; the list already computed for the
   * current mode (with or without hits) is reused for one of the two sets.
   */
  const descriptionOnlyIds = useMemo(() => {
    if (textHits.ids.length === 0) return NO_IDS;
    const withHits =
      listedHitIds !== undefined
        ? facetFilteredIssues
        : applyFacets(baseIssues, facets, undefined, textHits.ids);
    const byFields = listedHitIds !== undefined ? applyFacets(baseIssues, facets) : facetFilteredIssues;
    const fieldIds = new Set(byFields.map((issue) => issue.id));
    const only = withHits.filter((issue) => !fieldIds.has(issue.id));
    return new Set(
      filterIssuesByCoverage(only, coveredSet, effectiveCoveredFilter).map((issue) => issue.id),
    );
  }, [baseIssues, facets, textHits, listedHitIds, facetFilteredIssues, coveredSet, effectiveCoveredFilter]);
  const visibleIds = useMemo(
    () => (includeDescriptions ? pageIssueIds.filter((id) => descriptionOnlyIds.has(id)) : []),
    [includeDescriptions, pageIssueIds, descriptionOnlyIds],
  );
  const snippets = useIssueTextSnippets(textHits.query, visibleIds, dataVersion);

  const effectiveState = facets.state ?? "opened";
  const [settledQuery, setSettledQuery] = useState(facets.query ?? "");
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(facets.query ?? ""), 250);
    return () => clearTimeout(timer);
  }, [facets.query]);
  const closedMatchCount = useMemo(() => {
    if (
      effectiveState !== "opened" ||
      !facets.query ||
      settledQuery !== facets.query ||
      filteredIssues.length > 0
    ) {
      return 0;
    }
    return filterIssuesByCoverage(
      applyFacets(baseIssues, { ...facets, state: "closed" }, undefined, listedHitIds),
      coveredSet,
      effectiveCoveredFilter,
    ).length;
  }, [effectiveState, settledQuery, baseIssues, facets, listedHitIds, filteredIssues, coveredSet, effectiveCoveredFilter]);

  // The state before a reset, kept for `STANDUP_UNDO_MS`; any other change of the covered issues drops it.
  const pendingUndo = useRef<{ state: StandupState; mode: CoveredFilterMode } | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);

  const discardUndo = useCallback(() => {
    window.clearTimeout(undoTimer.current);
    pendingUndo.current = null;
  }, []);

  useEffect(() => () => window.clearTimeout(undoTimer.current), []);

  const handleOpenIssue = useCallback(
    (issueId: number) => {
      discardUndo();
      setStandupState((prev) => markIssueOpened(prev, issueId));
    },
    [discardUndo],
  );

  const handleToggleCovered = useCallback(
    (issueId: number) => {
      discardUndo();
      setStandupState((prev) => toggleIssueCovered(prev, issueId));
    },
    [discardUndo],
  );

  const handleUndoReset = () => {
    const undo = pendingUndo.current;
    if (!undo) return false;
    discardUndo();
    setStandupState(undo.state);
    setCoveredFilterMode(undo.mode);
    onNotify?.("Covered restored");
    return true;
  };

  const handleResetStandup = () => {
    if (totalCoveredToday === 0) {
      onNotify?.("Nothing covered today");
      return;
    }
    discardUndo();
    const entry = { state: standupState, mode: coveredFilterMode };
    pendingUndo.current = entry;
    undoTimer.current = window.setTimeout(() => {
      if (pendingUndo.current === entry) pendingUndo.current = null;
    }, STANDUP_UNDO_MS);
    setStandupState(createEmptyStandupState());
    setCoveredFilterMode("all");
    const count = totalCoveredToday;
    onNotify?.(`Covered reset (${count} issue${count === 1 ? "" : "s"}) — press u to undo`, undefined, {
      label: "Undo",
      run: () => {
        if (pendingUndo.current === entry) handleUndoReset();
      },
    });
  };

  const laneCountSource = useMemo(
    () =>
      filterIssuesByCoverage(
        applyFacets(baseIssues, withoutFacet(withoutFacet(facets, "stage"), "priority"), undefined, listedHitIds),
        coveredSet,
        effectiveCoveredFilter,
      ),
    [baseIssues, facets, listedHitIds, coveredSet, effectiveCoveredFilter],
  );

  const chips = useMemo(
    () => buildFacetChips(facets, globalFilters, defaultStartDate, defaultEndDate),
    [facets, globalFilters, defaultStartDate, defaultEndDate],
  );

  useEffect(() => {
    const computeFit = () => {
      const headEl = headRef.current;
      if (headEl && panelRef.current) {
        panelRef.current.style.setProperty("--panel-head-h", `${headEl.offsetHeight}px`);
      }

      if (bodyRef.current && window.innerWidth >= 768) {
        const bodyHeight = bodyRef.current.clientHeight;
        if (bodyHeight > 0) {
          const count = Math.max(5, Math.min(100, Math.floor((bodyHeight - 33) / 31)));
          setFitRows(count);
          return;
        }
      }

      const rect = headEl?.getBoundingClientRect();
      const topUsed = rect ? Math.min(rect.bottom, window.innerHeight * 0.6) : 200;
      const available = Math.max(window.innerHeight - topUsed - 60, 180);
      const count = Math.max(5, Math.min(100, Math.floor(available / 34)));
      setFitRows(count);
    };

    computeFit();
    window.addEventListener("resize", computeFit);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(computeFit);
      if (headRef.current) ro.observe(headRef.current);
      if (bodyRef.current) ro.observe(bodyRef.current);
    }
    return () => {
      window.removeEventListener("resize", computeFit);
      ro?.disconnect();
    };
  }, [chartsVisible, viewMode, chips.length]);

  const boardLanes = useMemo(
    () => getBoardLanes(overviewStages, filteredIssues),
    [overviewStages, filteredIssues],
  );

  const boardMaxLaneCount = useMemo(() => {
    if (viewMode !== "board" || boardLanes.length === 0) return 0;
    const counts = new Map<string, number>();
    for (const issue of filteredIssues) {
      counts.set(issue.stage, (counts.get(issue.stage) ?? 0) + 1);
    }
    return Math.max(0, ...boardLanes.map((lane) => counts.get(lane) ?? 0));
  }, [viewMode, boardLanes, filteredIssues]);

  const descriptionOnlyCount = descriptionOnlyIds.size;
  const noticeVisible = descriptionOnlyCount > 0 && !includeDescriptions;
  const reservedRows =
    (noticeVisible ? 1 : 0) + (includeDescriptions && descriptionOnlyCount > 0 ? 1 : 0);
  const pageSize =
    viewMode === "table"
      ? tableSize === "fit"
        ? Math.max(5, fitRows - reservedRows)
        : tableSize
      : boardSize;
  const pageTotalItems = viewMode === "table" ? filteredIssues.length : boardMaxLaneCount;
  const totalPages = Math.max(1, Math.ceil(pageTotalItems / pageSize));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const pageStart = safePageIndex * pageSize;
  const pageStop = Math.min(pageStart + pageSize, pageTotalItems);

  useEffect(() => {
    setPageIndex(0);
  }, [facets, globalFilters, viewMode, tableSize, boardSize, effectiveCoveredFilter, remindersOnly]);

  const facetChips = chips.filter((chip) => chip.kind === "facet");

  const removeChip = (chip: (typeof chips)[number]) => {
    if (chip.kind === "facet") {
      onChangeFacets(withoutFacet(facets, chip.key as keyof IssueFacets));
    } else {
      onRemoveSidebarFilter(chip.key);
    }
  };

  const clearAllFilters = () => {
    setCoveredFilterMode("all");
    onClearAll();
  };

  const handleToggleLanePill = (stage: string, priority: string) => {
    const isSame =
      facets.stage === stage &&
      facets.priority?.toLowerCase() === priority.toLowerCase();
    if (isSame) {
      onChangeFacets(withoutFacet(withoutFacet(facets, "stage"), "priority"));
    } else {
      onChangeFacets({
        ...facets,
        state: facets.state ?? "opened",
        stage,
        priority,
      });
    }
  };

  const latest = useRef({ facets, onChangeFacets, onSetMilestone });
  latest.current = { facets, onChangeFacets, onSetMilestone };
  const handleFilterAssignee = useCallback((assignee: string) => {
    latest.current.onChangeFacets({ ...latest.current.facets, assignee });
  }, []);
  const handleFilterLabel = useCallback((label: string) => {
    latest.current.onChangeFacets({ ...latest.current.facets, label });
  }, []);
  const handleFilterMilestone = useCallback((milestone: string) => {
    latest.current.onSetMilestone(milestone);
  }, []);
  const handleHideDescriptions = useCallback(() => {
    latest.current.onChangeFacets(withoutFacet(latest.current.facets, "desc"));
  }, []);

  const withQuery = (current: IssueFacets, query: string): IssueFacets =>
    query ? { ...current, query } : withoutFacet(current, "query");

  const handlePickField = (kind: Exclude<SuggestionKind, "text">, value: string, text: string) => {
    const next = withQuery(facets, text);
    if (kind === "assignee") onChangeFacets({ ...next, assignee: value });
    else if (kind === "label") onChangeFacets({ ...next, label: value });
    else {
      onChangeFacets(next);
      onSetMilestone(value);
    }
  };

  const remainingInViewCount = Math.max(0, facetFilteredIssues.length - coveredInViewCount);
  const standupPillLabel =
    effectiveCoveredFilter === "remaining"
      ? `Remaining (${remainingInViewCount})`
      : effectiveCoveredFilter === "covered"
        ? `Covered only (${coveredInViewCount})`
        : `${coveredInViewCount}/${facetFilteredIssues.length} covered`;

  const descriptionNotice = noticeVisible ? (
      <div className="issue-desc-notice" role="status">
        <span>
          Also found in {descriptionOnlyCount.toLocaleString()}{" "}
          {descriptionOnlyCount === 1 ? "description" : "descriptions"}
        </span>
        {viewMode === "table" ? (
          <button type="button" onClick={() => onChangeFacets({ ...facets, desc: true })}>
            Show
          </button>
        ) : (
          <span className="issue-desc-notice-hint">Switch to the table to see them</span>
        )}
      </div>
    ) : null;

  // The keyboard cursor. It stays null until a key moves it, so the list looks the same for mouse users.
  const issueById = useMemo(() => new Map(issues.map((issue) => [issue.id, issue])), [issues]);
  const [cursorId, setCursorId] = useState<number | null>(null);
  /** The page of the filtered, sorted list that holds the issue; null when the issue is not in the list. */
  const pageOf = (id: number): number | null => {
    if (viewMode === "table") {
      const at = tableOrder?.indexOf(id) ?? -1;
      return at < 0 ? null : Math.floor(at / pageSize);
    }
    const stage = issueById.get(id)?.stage;
    const lane = sortIssuesDefault(filteredIssues).filter((issue) => issue.stage === stage);
    const at = lane.findIndex((issue) => issue.id === id);
    return at < 0 ? null : Math.floor(at / pageSize);
  };
  const cursorShown = shortcutsEnabled ? cursorId : null;
  // The jump prompt: its text while it is open, and the text of the last jump for n and N.
  const [jumpQuery, setJumpQuery] = useState<string | null>(null);
  const lastJump = useRef("");
  /** The ids of the whole filtered list in display order, over every page (the board lane by lane). */
  const buildDisplayOrder = (): number[] => {
    if (viewMode === "table") return tableOrder ?? [];
    const sorted = sortIssuesDefault(filteredIssues);
    return boardLanes.flatMap((stage) => sorted.filter((issue) => issue.stage === stage).map((issue) => issue.id));
  };
  const jumpOpen = jumpQuery !== null;
  const jumpOrder = useMemo(
    () => (jumpOpen ? buildDisplayOrder() : []),
    [jumpOpen, viewMode, tableOrder, filteredIssues, boardLanes],
  );
  const jumpIssues = useMemo(
    () => jumpOrder.flatMap((id) => issueById.get(id) ?? []),
    [jumpOrder, issueById],
  );
  const jumpMatches = useMemo(() => findMatches(jumpIssues, jumpQuery ?? ""), [jumpIssues, jumpQuery]);
  // The matches whose row or card can be seen: inside the scroll areas of the list and above the prompt.
  const [jumpInView, setJumpInView] = useState<number[]>([]);
  useEffect(() => {
    const body = bodyRef.current;
    if (jumpQuery === null || !body) {
      setJumpInView((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const matched = new Set(jumpMatches);
    const rendered = (reported?.mode === viewMode ? reported.lanes : []).flat().filter((id) => matched.has(id));
    const measure = () => {
      const areas = [body, body.querySelector(".issue-table-wrap, .board-lanes-scroll")].flatMap((el) =>
        el ? [el.getBoundingClientRect()] : [],
      );
      const prompt = panelRef.current?.querySelector(".issue-jump");
      const area = intersectRects(areas);
      if (prompt) area.bottom = Math.min(area.bottom, prompt.getBoundingClientRect().top);
      const items = rendered.flatMap((id) => {
        const el = body.querySelector(`[data-issue-id="${id}"]`);
        return el ? [{ id, rect: el.getBoundingClientRect() }] : [];
      });
      const next = idsInView(items, area);
      setJumpInView((prev) => (prev.join(",") === next.join(",") ? prev : next));
    };
    measure();
    body.addEventListener("scroll", measure, true);
    window.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    return () => {
      body.removeEventListener("scroll", measure, true);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [jumpQuery, jumpMatches, reported, viewMode]);
  const jumpMarks = useMemo<JumpMarks | undefined>(() => {
    if (jumpQuery === null) return undefined;
    // Only the issues in view get a letter, and never one that would continue the query.
    const matched = new Set(jumpMatches);
    const visible = jumpInView.filter((id) => matched.has(id));
    return { query: jumpQuery, labels: assignLabels(visible, continuingChars(jumpIssues, jumpQuery)) };
  }, [jumpQuery, jumpMatches, jumpIssues, jumpInView]);
  const cursorIssue = cursorShown === null ? null : (issueById.get(cursorShown) ?? null);
  // Set by a key that changes the page: where the cursor lands once the new page has reported its issues.
  const landing = useRef<{
    row: "first" | "last";
    lane: number | null;
    open: boolean;
    id?: number;
  } | null>(null);
  // Set when a key moved the cursor, so a reload of the data does not scroll the list.
  const scrollToCursor = useRef(false);
  /** Enter in the search box: the cursor goes to the first result, when the keyboard shortcuts are on. */
  const handleSearchSubmit = (): boolean => {
    if (!shortcutsEnabled || navLanes === null) return false;
    const first = firstId(navLanes);
    if (first === null) return false;
    scrollToCursor.current = true;
    setCursorId(first);
    return true;
  };
  const moveCursor = (id: number) => {
    if (id !== cursorId) scrollToCursor.current = true;
    setCursorId(id);
  };
  /** A click on an issue row or card moves a shown keyboard cursor there, so j and k go on from the clicked issue. */
  const handleListClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (cursorShown === null || !(e.target instanceof Element)) return;
    const id = Number(e.target.closest("[data-issue-id]")?.getAttribute("data-issue-id"));
    if (Number.isInteger(id) && id > 0) setCursorId(id);
  };
  const navLanes = closedMatchCount === 0 && reported?.mode === viewMode ? reported.lanes : null;

  useEffect(() => {
    if (!shortcutsEnabled) {
      setCursorId(null);
      setJumpQuery(null);
    }
  }, [shortcutsEnabled]);

  // The cursor follows the issue it is on; when that issue leaves the list (a filter, a page) it goes to the first.
  useEffect(() => {
    if (!navLanes) return;
    const arrival = landing.current;
    if (arrival) {
      landing.current = null;
      const cards = arrival.lane === null ? undefined : (navLanes[arrival.lane] ?? []);
      const id =
        arrival.id !== undefined && containsId(navLanes, arrival.id)
          ? arrival.id
          : cards
            ? cards[arrival.row === "first" ? 0 : cards.length - 1]
            : (firstId(navLanes) ?? undefined);
      if (id !== undefined) {
        scrollToCursor.current = true;
        setCursorId(id);
        // Stepping through issues is not viewing them: only Enter or a click marks one as opened.
        if (arrival.open) onShowIssue(id);
      }
    } else {
      // An issue that is only off the page keeps the cursor; the page follows it (below).
      setCursorId((current) =>
        current !== null && !containsId(navLanes, current) && pageOf(current) === null
          ? firstId(navLanes)
          : current,
      );
    }
  }, [navLanes]);

  // When the page size or the list changes under the issue the keys act on (the open one in the
  // drawer pane, else the cursor), the page follows it. A page turned by the user is not undone:
  // this runs only for those changes.
  useEffect(() => {
    const target = drawerFocused ? (openIssue?.id ?? cursorShown) : (cursorShown ?? openIssue?.id ?? null);
    if (target === null) return;
    const page = pageOf(target);
    if (page !== null && page !== safePageIndex) setPageIndex(page);
  }, [pageSize, tableOrder, filteredIssues]);

  useEffect(() => {
    if (cursorShown === null || !scrollToCursor.current) return;
    scrollToCursor.current = false;
    bodyRef.current
      ?.querySelector(`[data-issue-id="${cursorShown}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [cursorShown]);

  // `navigator.clipboard` is missing outside a secure context, so reading it can throw as well.
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`Copied ${text}`);
    } catch {
      onNotify?.("Could not copy: the clipboard is not available here", "error");
    }
  };

  /** The drawer reached the end of its page: the next or previous page, when there is one, with its first or last issue open. */
  const crossPage = (from: number, direction: 1 | -1): boolean => {
    const at = navLanes ? locate(navLanes, from) : null;
    if (!at) return false;
    let hasPage = safePageIndex + direction >= 0;
    if (direction === 1) {
      const stage = boardLanes[at.lane];
      const total =
        viewMode === "table"
          ? pageTotalItems
          : filteredIssues.filter((issue) => issue.stage === stage).length;
      hasPage = total > (safePageIndex + 1) * pageSize;
    }
    if (!hasPage) return false;
    landing.current = {
      row: direction === 1 ? "first" : "last",
      lane: viewMode === "table" ? 0 : at.lane,
      open: true,
    };
    setPageIndex(safePageIndex + direction);
    return true;
  };

  /** Moves the cursor to the issue, turning to its page first when it is off the page. */
  const jumpTo = (id: number) => {
    const page = pageOf(id);
    if (page === null) return;
    if (page === safePageIndex) {
      moveCursor(id);
    } else {
      landing.current = { row: "first", lane: null, open: false, id };
      setPageIndex(page);
    }
  };
  const pickJumpLabel = (id: number) => {
    lastJump.current = jumpQuery ?? "";
    setJumpQuery(null);
    jumpTo(id);
  };
  const submitJump = () => {
    if (!jumpQuery) {
      setJumpQuery(null);
      return;
    }
    const target = pickMatch(jumpOrder, new Set(jumpMatches), cursorShown, 1, true);
    if (target === null) return;
    lastJump.current = jumpQuery;
    setJumpQuery(null);
    jumpTo(target);
  };

  // The issue the keys act on: the open one while the keyboard is in the drawer, else the one under the cursor.
  const actionTarget = drawerFocused ? (openIssue ?? cursorIssue) : (cursorIssue ?? openIssue);

  const handleEditReminderById = useCallback(
    (issueId: number) => {
      const issue = issueById.get(issueId);
      if (issue) onEditReminder?.(issue);
    },
    [issueById, onEditReminder],
  );
  const stripIssueById = useMemo(
    () => new Map((allIssues ?? issues).map((issue) => [issue.id, issue])),
    [allIssues, issues],
  );

  useCommandHandler((id, key) => {
    if (id === "copy.reference" || id === "copy.url" || id === "issue.openGitlab") {
      const target = actionTarget;
      if (!target) {
        if (id !== "issue.openGitlab") return false;
        onNotify?.("Select an issue first (j/k)");
        return true;
      }
      if (id === "copy.reference") void copyText(issueReference(target));
      else if (!target.web_url) onNotify?.("This issue has no link", "error");
      else if (id === "copy.url") void copyText(target.web_url);
      else
        openExternal(target.web_url).catch((error: unknown) =>
          onNotify?.(error instanceof Error ? error.message : "Could not open the link", "error"),
        );
      return true;
    }
    // The scope (team, context, milestone, date range) is not a facet: these keys leave it alone.
    if (id === "filter.removeLast") {
      if (remindersOnly) {
        onChangeRemindersOnly?.(false);
        return true;
      }
      const last = facetChips[facetChips.length - 1];
      if (last) removeChip(last);
      else onNotify?.("No filter to remove");
      return true;
    }
    if (id === "filter.clearAll") {
      if (facetChips.length === 0 && effectiveCoveredFilter === "all" && !remindersOnly) {
        onNotify?.("No filter to clear");
        return true;
      }
      setCoveredFilterMode("all");
      onChangeRemindersOnly?.(false);
      onChangeFacets(facetChips.reduce((rest, chip) => withoutFacet(rest, chip.key as keyof IssueFacets), facets));
      return true;
    }

    if (id === "reminder.edit") {
      if (!actionTarget) return false;
      onEditReminder?.(actionTarget);
      return true;
    }

    if (id === "standup.markOpened") {
      if (!openIssue) return false;
      handleOpenIssue(openIssue.id);
      return true;
    }
    if (id === "standup.toggle") {
      const target = actionTarget;
      if (!target) {
        onNotify?.("Select an issue first (j/k)");
        return true;
      }
      const wasCovered = coveredSet.has(target.id);
      handleToggleCovered(target.id);
      onNotify?.(wasCovered ? `Unmarked #${target.iid}` : `Marked #${target.iid} as covered`);
      return true;
    }
    if (id === "state.cycle") {
      const next = effectiveState === "opened" ? "closed" : effectiveState === "closed" ? "all" : "opened";
      onChangeFacets(next === "opened" ? withoutFacet(facets, "state") : { ...facets, state: next });
      onNotify?.(STATE_TOASTS[next]);
      return true;
    }
    if (id === "standup.filter") {
      if (totalCoveredToday === 0) {
        onNotify?.("Nothing covered today");
        return true;
      }
      const next = nextCoveredFilterMode(effectiveCoveredFilter);
      setCoveredFilterMode(next);
      onNotify?.(COVERED_FILTER_TOASTS[next]);
      return true;
    }
    if (id === "standup.reset") {
      handleResetStandup();
      return true;
    }
    if (id === "standup.undo") return handleUndoReset();

    if (!navLanes) return false;
    // Arrows, Space and the page keys scroll the page; they act only once the keyboard has put the cursor there.
    const scrolls =
      key === "ArrowDown" || key === "ArrowUp" || key === "PageDown" || key === "PageUp" || key === "Space";
    if (scrolls && cursorShown === null) return false;

    switch (id) {
      case "move.down":
      case "move.up":
      case "drawer.nextIssue":
      case "drawer.prevIssue":
      case "move.halfDown":
      case "move.halfUp": {
        const forward = id === "move.down" || id === "drawer.nextIssue" || id === "move.halfDown";
        const distance = id === "move.halfDown" || id === "move.halfUp" ? halfPage(navLanes, cursorShown) : 1;
        const delta = forward ? distance : -distance;
        if (openIssue && drawerFocused) {
          // In the drawer pane the keys step through the issues the drawer shows.
          const from = containsId(navLanes, openIssue.id) ? openIssue.id : cursorShown;
          const next = moveRows(navLanes, from, delta);
          if (next !== null && next === from && from !== null) {
            crossPage(from, forward ? 1 : -1);
          } else if (next !== null) {
            moveCursor(next);
            if (next !== openIssue.id) {
              onShowIssue(next);
            }
          }
          return true;
        }
        const next = moveRows(navLanes, cursorShown, delta);
        if (next !== null) moveCursor(next);
        return true;
      }
      case "move.first":
      case "move.last": {
        // The whole list (the cursor's column on the board), not only the page on screen.
        const stage = cursorIssue?.stage ?? issueById.get(firstId(navLanes) ?? -1)?.stage;
        const sequence =
          viewMode === "table"
            ? tableOrder
            : sortIssuesDefault(filteredIssues)
                .filter((issue) => issue.stage === stage)
                .map((issue) => issue.id);
        if (sequence && sequence.length > 0) {
          const last = sequence.length - 1;
          const index = id === "move.first" ? 0 : last;
          const target = sequence[index];
          const page = Math.floor(index / pageSize);
          if (target === undefined) return true;
          if (page === safePageIndex) {
            moveCursor(target);
          } else {
            landing.current = { row: "first", lane: null, open: false, id: target };
            setPageIndex(page);
          }
          return true;
        }
        const next = jumpRow(navLanes, cursorShown, id === "move.first" ? "first" : "last");
        if (next !== null) moveCursor(next);
        return true;
      }
      case "column.prev":
      case "column.next": {
        if (viewMode !== "board") return false;
        const next = moveLane(navLanes, cursorShown, id === "column.prev" ? -1 : 1);
        if (next !== null) moveCursor(next);
        return true;
      }
      case "jump.open":
        setJumpQuery("");
        return true;
      case "jump.next":
      case "jump.prev": {
        if (lastJump.current === "") return false;
        const order = buildDisplayOrder();
        const matches = new Set(findMatches(order.flatMap((issueId) => issueById.get(issueId) ?? []), lastJump.current));
        const target = pickMatch(order, matches, cursorShown, id === "jump.next" ? 1 : -1, false);
        if (target === null) onNotify?.(`No match for "${lastJump.current}"`);
        else jumpTo(target);
        return true;
      }
      case "page.next":
      case "page.prev": {
        const target = Math.min(
          totalPages - 1,
          Math.max(0, safePageIndex + (id === "page.next" ? 1 : -1)),
        );
        if (target !== safePageIndex) {
          landing.current = { row: "first", lane: null, open: false };
          setPageIndex(target);
        }
        return true;
      }
      case "cursor.clear":
        if (cursorShown === null) return false;
        setCursorId(null);
        return true;
      case "issue.open":
        if (cursorShown === null) return false;
        // Enter or Space on the row that is open closes the drawer; the list keeps the keys either way.
        if (openIssue?.id === cursorShown && key !== "o") {
          onCloseIssue?.();
          return true;
        }
        handleOpenIssue(cursorShown);
        onShowIssue(cursorShown);
        return true;
      // Back from a chart panel: the cursor is shown where it was, on the first issue when it was hidden.
      case "list.focus":
      case "panel.leave":
      case "panel.apply": {
        const target = cursorShown ?? firstId(navLanes);
        if (target !== null) moveCursor(target);
        return true;
      }
      default:
        return false;
    }
  });

  return (
    <section
      ref={panelRef}
      className={`issue-panel${jumpQuery !== null ? " issue-panel-jumping" : ""}`}
      aria-label="Issues"
    >
      <div className="settings-visually-hidden" aria-live="polite" aria-atomic="true">
        {cursorIssue ? `Issue #${cursorIssue.iid} ${cursorIssue.title}` : ""}
      </div>
      <div ref={headRef} className="issue-panel-sticky-head">
        {!chartsVisible && summaryBar && <div className="issue-summary-strip">{summaryBar}</div>}

        <div className="issue-toolbar analytics-single-bar">
          <div className="analytics-bar-left">
            {listControls}
            <span className="issue-count-caption">
              {filteredIssues.length.toLocaleString()} issue
              {filteredIssues.length === 1 ? "" : "s"}
            </span>
            <div className="insights-segmented compact" role="group" aria-label="Issue state">
              {(
                [
                  { state: "opened", label: "Open" },
                  { state: "closed", label: "Closed" },
                  { state: "all", label: "All" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.state}
                  type="button"
                  aria-pressed={effectiveState === opt.state}
                  onClick={() =>
                    onChangeFacets(opt.state === "opened" ? withoutFacet(facets, "state") : { ...facets, state: opt.state })
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {totalCoveredToday > 0 && (
              <span className="standup-toolbar-group" role="group" aria-label="Covered today">
                <button
                  type="button"
                  className={`standup-filter-pill ${effectiveCoveredFilter !== "all" ? "active" : ""}`}
                  aria-pressed={effectiveCoveredFilter !== "all"}
                  title="Click to cycle filter: All -> Remaining -> Covered today"
                  onClick={() => setCoveredFilterMode((prev) => nextCoveredFilterMode(prev))}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>{standupPillLabel}</span>
                </button>
                <button
                  type="button"
                  className="standup-reset-btn"
                  aria-label="Reset today's covered issues"
                  title="Reset today's covered issues"
                  onClick={handleResetStandup}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {chips.map((chip) => (
              <button
                key={`${chip.kind}_${chip.key}`}
                type="button"
                className="filter-chip"
                title="Remove filter"
                onClick={() => removeChip(chip)}
              >
                <span>{chip.label}</span>
                <X size={12} aria-hidden="true" />
              </button>
            ))}
            {remindersOnly && (
              <button
                type="button"
                className="filter-chip"
                title="Remove filter"
                onClick={() => onChangeRemindersOnly?.(false)}
              >
                <span>Reminders</span>
                <X size={12} aria-hidden="true" />
              </button>
            )}
            {(chips.length > 0 || effectiveCoveredFilter !== "all" || remindersOnly) && (
              <button
                type="button"
                className="clear-all-btn"
                onClick={clearAllFilters}
              >
                Clear all
              </button>
            )}
          </div>

          <div className="analytics-bar-right">
            <IssueSearchInput
              value={facets.query ?? ""}
              source={suggestionSource}
              onChange={(nextQuery) => onChangeFacets(withQuery(facets, nextQuery))}
              onPickField={handlePickField}
              onSubmit={handleSearchSubmit}
            />

            {editMode && viewMode === "board" && onEditStages && (
              <button
                type="button"
                data-rule-trigger="stages"
                className={`panel-edit-btn${stagesPopoverOpen ? " active" : ""}`}
                aria-expanded={stagesPopoverOpen}
                onClick={(e) => onEditStages(e.currentTarget)}
              >
                <Pencil size={11} aria-hidden="true" />
                <span>Stages</span>
              </button>
            )}

            {viewMode === "table" && (
              <ColumnPicker
                layout={columnLayout}
                onChange={(next) => {
                  setColumnLayout(next);
                  saveLayout(next);
                }}
                onReset={() => {
                  setColumnLayout(DEFAULT_LAYOUT);
                  clearLayout();
                }}
              />
            )}

            <div className="insights-segmented" role="group" aria-label="Issue display mode">
              <button
                type="button"
                aria-pressed={viewMode === "table"}
                onClick={() => onChangeViewMode("table")}
              >
                <Table2 size={14} />
                <span>Table</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "board"}
                onClick={() => onChangeViewMode("board")}
              >
                <KanbanSquare size={14} />
                <span>Board</span>
              </button>
            </div>

            <div className="issue-pager">
              {viewMode === "table" ? (
                <div className="insights-segmented" role="group" aria-label="Rows per page">
                  {(["fit", 10, 20, 30] as const).map((opt) => (
                    <button
                      key={String(opt)}
                      type="button"
                      aria-pressed={tableSize === opt}
                      onClick={() => setTableSize(opt)}
                    >
                      {opt === "fit" ? "Fit" : opt}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="insights-segmented" role="group" aria-label="Cards per lane">
                  {([10, 20, 30] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={boardSize === opt}
                      onClick={() => setBoardSize(opt)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              <span className="issue-count-caption">
                {viewMode === "table"
                  ? pageTotalItems === 0
                    ? "0 of 0"
                    : `${pageStart + 1}–${pageStop} of ${pageTotalItems}`
                  : `Page ${safePageIndex + 1} of ${totalPages}`}
              </span>

              {totalPages > 1 && (
                <div style={{ display: "inline-flex", gap: "0.25rem" }}>
                  <button
                    type="button"
                    className="pager-btn"
                    aria-label="Previous page"
                    disabled={safePageIndex === 0}
                    onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="pager-btn"
                    aria-label="Next page"
                    disabled={safePageIndex >= totalPages - 1}
                    onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <RemindersStrip
        reminders={reminders}
        issueById={stripIssueById}
        onShowIssue={onShowIssue}
        onEmptied={() => bodyRef.current?.focus()}
      />

      <div ref={bodyRef} className="issue-panel-body" tabIndex={-1} onClickCapture={handleListClick}>
        {descriptionNotice}
        {closedMatchCount > 0 ? (
          <div className="issue-empty-hint" role="status">
            No open issues match. {closedMatchCount.toLocaleString()} closed{" "}
            {closedMatchCount === 1 ? "issue matches" : "issues match"}:{" "}
            <button type="button" onClick={() => onChangeFacets({ ...facets, state: "closed" })}>
              Show closed issues
            </button>
          </div>
        ) : viewMode === "table" ? (
          <IssueTable
            issues={filteredIssues}
            facets={facets}
            snippets={snippets}
            descriptionIds={includeDescriptions ? descriptionOnlyIds : undefined}
            onHideDescriptions={handleHideDescriptions}
            onFilterAssignee={handleFilterAssignee}
            onFilterMilestone={handleFilterMilestone}
            onFilterLabel={handleFilterLabel}
            labelStyles={labelStyles}
            palette={palette}
            priorityOrder={priorityOrder}
            theme={theme}
            pageStart={pageStart}
            pageStop={pageStop}
            coveredIds={coveredSet}
            activeIssueId={standupState.activeId}
            onOpenIssue={handleOpenIssue}
            onShowIssue={onShowIssue}
            onToggleCovered={handleToggleCovered}
            onPageIssueIds={handleTableIds}
            onOrderIds={setTableOrder}
            cursorId={cursorShown}
            jump={jumpMarks}
            reminders={reminders.byIssue}
            today={reminders.today}
            onEditReminder={handleEditReminderById}
            layout={columnLayout}
            mergeRequests={mergeRequests}
          />
        ) : (
          <IssueBoard
            issues={filteredIssues}
            laneCountSource={laneCountSource}
            overviewStages={overviewStages}
            laneHeaders
            facets={facets}
            palette={palette}
            priorityOrder={priorityOrder}
            theme={theme}
            valueMode={valueMode}
            pageStart={pageStart}
            pageSize={pageSize}
            coveredIds={coveredSet}
            activeIssueId={standupState.activeId}
            onToggleLanePill={handleToggleLanePill}
            onFilterAssignee={handleFilterAssignee}
            onOpenIssue={handleOpenIssue}
            onShowIssue={onShowIssue}
            onToggleCovered={handleToggleCovered}
            onLaneIds={handleBoardLanes}
            cursorId={cursorShown}
            jump={jumpMarks}
            reminders={reminders.byIssue}
            today={reminders.today}
            onEditReminder={handleEditReminderById}
          />
        )}
      </div>
      {jumpQuery !== null && (
        <IssueJumpPrompt
          query={jumpQuery}
          matchCount={jumpMatches.length}
          labels={jumpMarks?.labels ?? new Map()}
          onQueryChange={setJumpQuery}
          onPick={pickJumpLabel}
          onSubmit={submitJump}
          onClose={() => setJumpQuery(null)}
        />
      )}
    </section>
  );
}
