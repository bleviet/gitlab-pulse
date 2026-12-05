import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Info, X } from "lucide-react";
import { AdminModal } from "./components/AdminModal";
import { IssueDrawer } from "./components/IssueDrawer";
import { NewIssueDialog } from "./components/NewIssueDialog";
import { ReminderDialog } from "./components/ReminderDialog";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { WhichKey } from "./components/WhichKey";
import { IssuePanel, type ToastAction } from "./components/IssuePanel";
import { AccountMenu } from "./components/AccountMenu";
import { ListControls } from "./components/ListControls";
import { MergeRequestPanel } from "./components/MergeRequestPanel";
import { OverviewWorkspace } from "./components/OverviewWorkspace";
import { ScopeBar } from "./components/ScopeBar";
import { EditModeBar } from "./components/settings/EditModeBar";
import { ImportRuleDialog } from "./components/settings/ImportRuleDialog";
import { BrokenFileEditor } from "./components/settings/BrokenFileEditor";
import { NewRuleSetDialog } from "./components/settings/NewRuleSetDialog";
import { RuleEditorPopover } from "./components/settings/RuleEditorPopover";
import { useRuleEditor } from "./components/settings/useRuleEditor";
import { useSetupNudge } from "./components/settings/useSetupNudge";
import { ProcessingErrorBanner } from "./components/ProcessingErrorBanner";
import { SetupBanner } from "./components/SetupBanner";
import { SummaryBar } from "./components/SummaryBar";
import { TodoPanel } from "./components/TodoPanel";
import { TopBar } from "./components/TopBar";
import {
  adminLogin,
  adminLogout,
  clearGitLabCache,
  fetchAdminStatus,
  fetchDashboard,
  fetchMe,
  getTransport,
  IS_DEMO,
  syncProject,
} from "./lib/api";
import { getOverviewStages, getWorkflowStages } from "./lib/board";
import {
  applyGlobalFilters,
  applyPreMilestoneFilters,
  buildFacetChips,
  buildUrlSearch,
  deriveScopedFilterOptions,
  keepSearchFacets,
  parseGlobalFiltersUrl,
  parseUrlState,
  resolvePresetDates,
  withoutFacet,
} from "./lib/facets";
import { getGitLabToken } from "./lib/gitlabToken";
import { getHost } from "./lib/host";
import {
  mergeRequestsByIssue,
  NO_MERGE_REQUEST_FILTERS,
  type MergeRequestFilters,
  type MergeRequestSort,
} from "./lib/mergeRequests";
import { useGitLabTokenKey } from "./lib/useGitLabTokenKey";
import { parseShortcutsPreference, SHORTCUTS_STORAGE_KEY, type KeyContext, type KeyPane } from "./lib/keymap";
import { dispatchCommand, useCommandHandler, useVimKeys } from "./lib/vimKeys";
import { buildSummaryGroups, type SummaryItem } from "./lib/summary";
import { issueReference } from "./lib/projectInventory";
import { dueReminders } from "./lib/reminders";
import { useReminders } from "./lib/useReminders";
import { STANDUP_UNDO_MS } from "./lib/standup";
import type { DoneTodos } from "./lib/todos";
import {
  parseUiTheme,
  resolveUserPalette,
  UI_THEME_STORAGE_KEY,
  type UiThemeId,
} from "./lib/uiThemes";
import type {
  ActiveChartId,
  CreatedIssue,
  DashboardPayload,
  GitLabUser,
  GlobalFilters,
  IssueFacets,
  IssueItem,
  IssueViewMode,
  ListId,
  MergeRequestItem,
  ThemeMode,
  ValueMode,
} from "./lib/types";

/** How many issues Back can return through. */
const MAX_ISSUE_TRAIL = 20;

const NO_MERGE_REQUESTS: MergeRequestItem[] = [];

/** How long a status message of a keyboard command stays on screen. */
const TOAST_MS = 2500;

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem("insights_theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage restriction
  }
  return "dark";
}

function getInitialValueMode(): ValueMode {
  try {
    const saved = localStorage.getItem("insights_value_mode");
    if (saved === "count" || saved === "percent") return saved;
  } catch {
    // ignore storage restriction
  }
  return "count";
}

function getInitialColorTheme(): UiThemeId {
  try {
    return parseUiTheme(localStorage.getItem(UI_THEME_STORAGE_KEY));
  } catch {
    return "bahonavi";
  }
}

function getInitialShortcuts(): boolean {
  try {
    return parseShortcutsPreference(localStorage.getItem(SHORTCUTS_STORAGE_KEY));
  } catch {
    return true;
  }
}

export function App() {
  const host = getHost();
  const initialUrl = useMemo(() => parseUrlState(window.location.search), []);
  const initialGlobal = useMemo(() => parseGlobalFiltersUrl(window.location.search), []);

  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const payloadRef = useRef<DashboardPayload | null>(null);
  payloadRef.current = payload;

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [colorTheme, setColorTheme] = useState<UiThemeId>(getInitialColorTheme);
  const [valueMode, setValueMode] = useState<ValueMode>(getInitialValueMode);
  const [chartsVisible, setChartsVisible] = useState(initialUrl.chartsVisible);
  const [viewMode, setViewMode] = useState<IssueViewMode>("table");
  const [summaryId, setSummaryId] = useState<string | null>(initialUrl.summaryId);
  const [facets, setFacets] = useState<IssueFacets>(initialUrl.facets);
  const [activeChart, setActiveChart] = useState<ActiveChartId>(null);
  const [openIssueId, setOpenIssueId] = useState<number | null>(initialUrl.issueId);
  // The list of the main area. The static demo has only issues, whatever the URL says.
  const [list, setList] = useState<ListId>(IS_DEMO ? "issues" : initialUrl.list);
  // Kept here, not in the panel, so switching lists does not lose them.
  const [mrFilters, setMrFilters] = useState<MergeRequestFilters>(NO_MERGE_REQUEST_FILTERS);
  const [mrSort, setMrSort] = useState<MergeRequestSort | null>(null);
  // Who the stored token belongs to (from `fetchMe`); null while unknown.
  const [me, setMe] = useState<GitLabUser | null>(null);
  // Counts the host's profile changes; what was read live with the user's token starts over on a change.
  const [profileKey, setProfileKey] = useState(0);
  const tokenKey = useGitLabTokenKey();
  // The to-dos marked done: they outlive the to-do list, which is unmounted when another list is shown.
  const doneTodoIds = useRef<DoneTodos>(new Map());
  const [panelActive, setPanelActive] = useState(false);
  const [issueTrail, setIssueTrail] = useState<number[]>([]);
  // The issues Back came from, newest last; opening another issue from the drawer clears it.
  const [forwardTrail, setForwardTrail] = useState<number[]>([]);
  const [zoneActive, setZoneActive] = useState(false);
  // Where the keyboard works besides the charts (panelActive): the list, or the open drawer.
  const [pane, setPane] = useState<"list" | "drawer">("list");
  // Set by the first key command; the active pane is marked only for people who use the keyboard.
  const [keyboardUsed, setKeyboardUsed] = useState(false);

  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  // A created issue waits here until the reloaded dashboard shows whether it is in the payload.
  const [createdIssue, setCreatedIssue] = useState<(CreatedIssue & { syncFailed: boolean }) | null>(null);
  const [createdNotice, setCreatedNotice] = useState<(CreatedIssue & { syncFailed: boolean }) | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [shortcutsEnabled, setShortcutsEnabled] = useState(getInitialShortcuts);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const reminders = useReminders();
  // Personal and device-bound: the Reminders filter is deliberately not part of the URL.
  const [remindersOnly, setRemindersOnly] = useState(false);
  const [reminderIssue, setReminderIssue] = useState<IssueItem | null>(null);
  const [toast, setToast] = useState<{ text: string; tone?: "error"; action?: ToastAction } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const [globalFilters, setGlobalFilters] = useState<GlobalFilters>(() => ({
    team: initialGlobal.team ?? "All",
    context: initialGlobal.context ?? "All",
    milestone: initialGlobal.milestone ?? "All",
    startDate: initialGlobal.startDate ?? "",
    endDate: initialGlobal.endDate ?? "",
    preset: initialGlobal.preset ?? "all",
  }));

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const data = await fetchDashboard();
      setPayload(data);
      const minD = data.filter_options.min_date ?? "";
      const maxD = data.filter_options.max_date ?? "";
      setGlobalFilters((prev) => {
        const team =
          prev.team !== "All" && data.filter_options.teams.includes(prev.team)
            ? prev.team
            : "All";
        const validContexts = deriveScopedFilterOptions(
          data.issues,
          { team, context: "All" },
          data.filter_options,
        ).contexts;
        const context =
          prev.context !== "All" && validContexts.includes(prev.context)
            ? prev.context
            : "All";
        const validMilestones = deriveScopedFilterOptions(
          data.issues,
          { team, context },
          data.filter_options,
        ).milestones;
        const milestone =
          prev.milestone !== "All" && validMilestones.includes(prev.milestone)
            ? prev.milestone
            : "All";
        const dates = resolvePresetDates(prev.preset, minD, maxD, prev.startDate, prev.endDate);
        return {
          team,
          context,
          milestone,
          preset: prev.preset,
          startDate: dates.startDate,
          endDate: dates.endDate,
        };
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load dashboard data");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
    if (IS_DEMO) return;
    void fetchAdminStatus()
      .then((res) => setIsAdmin(res.authenticated))
      .catch(() => setIsAdmin(false));
  }, [loadData]);

  useEffect(() => {
    if (!host) return;
    return getTransport().subscribeHostEvents?.((event) => {
      if (event.type === "sync" && event.state === "completed") void loadData(true);
      else if (event.type === "theme") setTheme(event.mode);
      else if (event.type === "profile") {
        setProfileKey((key) => key + 1);
        // The lists look their items up in the dashboard, which must be the new profile's.
        void loadData(true);
      }
    });
  }, [host, loadData]);

  // The identity is read on load and again when the profile or the token changes. A browser without a
  // stored token has none; a host may hold one itself. Never `fetchGitLabUser`: it can answer with a shared default account.
  useEffect(() => {
    setMe(null);
    setMrFilters((filters) => (filters.mine ? { ...filters, mine: false } : filters));
    const token = getGitLabToken();
    if (IS_DEMO || (!host && !token)) return;
    let cancelled = false;
    fetchMe().then(
      (user) => {
        if (!cancelled && getGitLabToken() === token) setMe(user);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [host, profileKey, tokenKey]);

  useEffect(() => {
    setMrFilters(NO_MERGE_REQUEST_FILTERS);
    setMrSort(null);
    doneTodoIds.current.clear();
  }, [profileKey]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("insights_theme", theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    if (colorTheme === "bahonavi") {
      delete document.documentElement.dataset.colorTheme;
    } else {
      document.documentElement.dataset.colorTheme = colorTheme;
    }
    try {
      localStorage.setItem(UI_THEME_STORAGE_KEY, colorTheme);
    } catch {
      // ignore
    }
  }, [colorTheme]);

  useEffect(() => {
    try {
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, shortcutsEnabled ? "on" : "off");
    } catch {
      // ignore
    }
  }, [shortcutsEnabled]);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const notify = useCallback((text: string, tone?: "error", action?: ToastAction) => {
    window.clearTimeout(toastTimer.current);
    setToast({ text, tone, action });
    toastTimer.current = window.setTimeout(() => setToast(null), action ? STANDUP_UNDO_MS : TOAST_MS);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("insights_value_mode", valueMode);
    } catch {
      // ignore
    }
  }, [valueMode]);

  useEffect(() => {
    if (!payload) return;
    const nextSearch = buildUrlSearch(
      chartsVisible,
      summaryId,
      facets,
      globalFilters,
      openIssueId,
      list,
    );
    if (window.location.search !== nextSearch) {
      const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
      const isOpening =
        openIssueId !== null && parseUrlState(window.location.search).issueId === null;
      if (isOpening) {
        window.history.pushState(null, "", nextUrl);
      } else {
        window.history.replaceState(null, "", nextUrl);
      }
    }
  }, [payload, chartsVisible, summaryId, facets, globalFilters, openIssueId, list]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseUrlState(window.location.search);
      const parsedGlobal = parseGlobalFiltersUrl(window.location.search);
      const curPayload = payloadRef.current;
      const minD = curPayload?.filter_options.min_date ?? "";
      const maxD = curPayload?.filter_options.max_date ?? "";
      const preset = parsedGlobal.preset ?? "all";
      const dates = resolvePresetDates(
        preset,
        minD,
        maxD,
        parsedGlobal.startDate ?? "",
        parsedGlobal.endDate ?? "",
      );
      setChartsVisible(parsed.chartsVisible);
      setSummaryId(parsed.summaryId);
      setFacets(parsed.facets);
      setOpenIssueId(parsed.issueId);
      setList(IS_DEMO ? "issues" : parsed.list);
      setIssueTrail([]);
      setForwardTrail([]);
      setGlobalFilters({
        team: parsedGlobal.team ?? "All",
        context: parsedGlobal.context ?? "All",
        milestone: parsedGlobal.milestone ?? "All",
        preset,
        startDate: dates.startDate,
        endDate: dates.endDate,
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const defaultStartDate = payload?.filter_options.min_date ?? "";
  const defaultEndDate = payload?.filter_options.max_date ?? "";

  const activePalette = useMemo(() => {
    if (!payload) return {};
    const base = theme === "dark" ? payload.palettes.dark : payload.palettes.light;
    return resolveUserPalette(base, colorTheme, theme);
  }, [payload, theme, colorTheme]);

  const priorityOrder = payload?.palettes.priority_order ?? [];

  const scopedFilterOptions = useMemo(
    () =>
      payload
        ? deriveScopedFilterOptions(payload.issues, globalFilters, payload.filter_options)
        : { teams: [], contexts: [], milestones: [] },
    [payload, globalFilters],
  );

  const preMilestoneIssues = useMemo(
    () => (payload ? applyPreMilestoneFilters(payload.issues, globalFilters) : []),
    [payload, globalFilters],
  );

  const scopedIssues = useMemo(
    () => (payload ? applyGlobalFilters(payload.issues, globalFilters) : []),
    [payload, globalFilters],
  );

  const overviewStages = useMemo(() => getOverviewStages(scopedIssues), [scopedIssues]);
  const workflowStages = useMemo(() => getWorkflowStages(scopedIssues), [scopedIssues]);

  const summaryGroups = useMemo(
    () => buildSummaryGroups(scopedIssues, activePalette, priorityOrder, theme),
    [scopedIssues, activePalette, priorityOrder, theme],
  );

  const handleChangeGlobalFilters = (next: GlobalFilters) => {
    if (!payload) {
      setGlobalFilters(next);
      return;
    }
    const validForTeam = deriveScopedFilterOptions(
      payload.issues,
      { team: next.team, context: "All" },
      payload.filter_options,
    );
    const context =
      next.context !== "All" && validForTeam.contexts.includes(next.context)
        ? next.context
        : "All";
    const validForContext = deriveScopedFilterOptions(
      payload.issues,
      { team: next.team, context },
      payload.filter_options,
    );
    const milestone =
      next.milestone !== "All" && validForContext.milestones.includes(next.milestone)
        ? next.milestone
        : "All";
    setGlobalFilters({ ...next, context, milestone });
  };

  const handleApplyIssueQueryFromScope = (query: string) => {
    setList("issues");
    setSummaryId(null);
    setActiveChart(null);
    setFacets((prev) => ({ ...prev, query }));
  };

  const handleToggleMilestone = (title: string) => {
    setList("issues");
    setGlobalFilters((prev) => ({
      ...prev,
      milestone: prev.milestone === title ? "All" : title,
    }));
  };

  const handleSetMilestone = (title: string) => {
    setGlobalFilters((prev) => ({ ...prev, milestone: title }));
  };

  const handleSelectSummary = (item: SummaryItem, isCurrentlyActive: boolean) => {
    setList("issues");
    setActiveChart(null);
    if (isCurrentlyActive) {
      setSummaryId(null);
      setFacets((prev) => keepSearchFacets(prev));
    } else {
      setSummaryId(item.itemId);
      setFacets((prev) => ({ ...item.facets, ...keepSearchFacets(prev) }));
    }
  };

  const handleFacetsChange = (next: IssueFacets) => {
    setSummaryId(null);
    setActiveChart(null);
    setFacets(next);
  };

  const handleRemoveSidebarFilter = (key: string) => {
    setGlobalFilters((prev) => {
      if (key === "team") return { ...prev, team: "All" };
      if (key === "context") return { ...prev, context: "All" };
      if (key === "milestone") return { ...prev, milestone: "All" };
      if (key === "date_range") {
        return {
          ...prev,
          startDate: defaultStartDate,
          endDate: defaultEndDate,
          preset: "all",
        };
      }
      return prev;
    });
  };

  const handleClearAll = () => {
    setSummaryId(null);
    setActiveChart(null);
    setFacets({});
    setRemindersOnly(false);
    setGlobalFilters({
      team: "All",
      context: "All",
      milestone: "All",
      startDate: defaultStartDate,
      endDate: defaultEndDate,
      preset: "all",
    });
  };

  const handleCloseIssue = useCallback(() => setOpenIssueId(null), []);
  const handleShowIssue = useCallback((issueId: number) => {
    setIssueTrail([]);
    setForwardTrail([]);
    setOpenIssueId(issueId);
  }, []);
  const handleReloadData = useCallback(() => void loadData(true), [loadData]);

  const handleIssueCreated = async (created: CreatedIssue) => {
    setNewIssueOpen(false);
    setCreatedNotice(null);
    // The issue is already in GitLab: a failing sync only leaves it out of the dashboard.
    const synced = await syncProject(created.project_id).then(
      (res) => res.success,
      () => false,
    );
    await loadData(true);
    setCreatedIssue({ ...created, syncFailed: !synced });
  };

  const handleAdminLogin = async (password: string) => {
    const res = await adminLogin(password);
    setIsAdmin(res.authenticated);
  };

  const handleAdminLogout = async () => {
    const res = await adminLogout();
    setIsAdmin(res.authenticated);
  };

  const ruleEditor = useRuleEditor({
    enabled: !IS_DEMO,
    isAdmin,
    activeTeamFilter: globalFilters.team,
    issues: payload?.issues ?? [],
    labelStyles: payload?.label_styles ?? {},
    onReloadDashboard: () => loadData(true),
  });

  const setup = useSetupNudge({ enabled: !IS_DEMO, payload });

  const handleProfileSwitched = () => {
    clearGitLabCache();
    setProfileKey((key) => key + 1);
    setOpenIssueId(null);
    setAdminModalOpen(false);
    ruleEditor.reset();
    fetchAdminStatus()
      .then((res) => setIsAdmin(res.authenticated))
      .catch(() => setIsAdmin(false));
    void loadData(false);
  };

  const loadErrorNames = Object.keys(ruleEditor.response?.load_errors ?? {});

  const openIssue = useMemo(
    () =>
      openIssueId === null ? null : (payload?.issues.find((i) => i.id === openIssueId) ?? null),
    [payload, openIssueId],
  );

  useEffect(() => {
    if (createdIssue === null || !payload) return;
    if (payload.issues.some((i) => i.id === createdIssue.id)) {
      setIssueTrail([]);
      setForwardTrail([]);
      setOpenIssueId(createdIssue.id);
    } else {
      setCreatedNotice(createdIssue);
    }
    setCreatedIssue(null);
  }, [payload, createdIssue]);

  useEffect(() => {
    if (payload && openIssueId !== null && !openIssue) setOpenIssueId(null);
  }, [payload, openIssueId, openIssue]);

  useEffect(() => {
    if (openIssueId === null) {
      setIssueTrail([]);
      setForwardTrail([]);
    }
  }, [openIssueId]);

  const previousIssue = useMemo(() => {
    for (let i = issueTrail.length - 1; i >= 0; i--) {
      const found = payload?.issues.find((issue) => issue.id === issueTrail[i]);
      if (found) return found;
    }
    return null;
  }, [payload, issueTrail]);

  const nextIssue = useMemo(() => {
    for (let i = forwardTrail.length - 1; i >= 0; i--) {
      const found = payload?.issues.find((issue) => issue.id === forwardTrail[i]);
      if (found) return found;
    }
    return null;
  }, [payload, forwardTrail]);

  // Opened from inside the drawer: remember the issue it replaces, so Back can return to it.
  const handleShowRelatedIssue = (issueId: number) => {
    if (openIssueId === null || issueId === openIssueId) return;
    setIssueTrail((trail) => [...trail, openIssueId].slice(-MAX_ISSUE_TRAIL));
    setForwardTrail([]);
    setOpenIssueId(issueId);
  };

  const handleBackIssue = () => {
    if (!previousIssue || openIssueId === null) return;
    setIssueTrail((trail) => trail.slice(0, trail.lastIndexOf(previousIssue.id)));
    setForwardTrail((trail) => [...trail, openIssueId].slice(-MAX_ISSUE_TRAIL));
    setOpenIssueId(previousIssue.id);
  };

  const handleForwardIssue = () => {
    if (!nextIssue || openIssueId === null) return;
    setForwardTrail((trail) => trail.slice(0, trail.lastIndexOf(nextIssue.id)));
    setIssueTrail((trail) => [...trail, openIssueId].slice(-MAX_ISSUE_TRAIL));
    setOpenIssueId(nextIssue.id);
  };

  useEffect(() => {
    if (!openIssue) setPane("list");
  }, [openIssue]);

  const activePane: KeyPane = panelActive ? "charts" : openIssue && pane === "drawer" ? "drawer" : "list";
  const keyContext: KeyContext =
    activePane === "charts" ? "panel" : activePane === "drawer" ? (zoneActive ? "zone" : "drawer") : "list";

  // A click moves the keyboard to where the user works: the drawer, or the page around the list and charts.
  const handlePanePointer = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(".issue-drawer")) setPane("drawer");
    else if (event.target.closest(".insights-main")) setPane("list");
  };
  const pendingKeys = useVimKeys({ enabled: shortcutsEnabled, context: keyContext });

  useCommandHandler((id) => {
    setKeyboardUsed(true);
    switch (id) {
      // The panes, left to right: charts, list, drawer. Focus leaves the pane it was in; at the ends nothing changes.
      case "pane.left":
      case "pane.right": {
        const leave = () => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        };
        if (id === "pane.left") {
          if (activePane === "drawer") {
            leave();
            setPane("list");
          } else if (activePane === "list") {
            leave();
            dispatchCommand("panel.enter");
          }
        } else if (activePane === "charts") {
          setPane("list");
          dispatchCommand("list.focus");
        } else if (activePane === "list" && openIssue) {
          leave();
          setPane("drawer");
        }
        return true;
      }
      case "view.table":
        setList("issues");
        setViewMode("table");
        return true;
      case "view.board":
        setList("issues");
        setViewMode("board");
        return true;
      case "view.issues":
      case "view.mergeRequests":
      case "view.todos":
        // The same as a click on the switch, which the static demo and an unloaded dashboard do not show.
        if (IS_DEMO || !payload) return false;
        setList(id === "view.issues" ? "issues" : id === "view.mergeRequests" ? "merge-requests" : "todos");
        // A click on the switch also moves the keys to the list pane.
        if (activePane === "drawer") {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          setPane("list");
        } else if (activePane === "charts") {
          setPane("list");
          dispatchCommand("list.focus");
        }
        return true;
      case "charts.toggle":
        setChartsVisible((visible) => !visible);
        return true;
      case "issue.new":
        if (IS_DEMO || !payload) return false;
        setNewIssueOpen(true);
        return true;
      case "help.toggle":
        setShortcutsOpen((open) => !open);
        return true;
      default:
        return false;
    }
  });

  useEffect(() => {
    if (reminders.items.length === 0) setRemindersOnly(false);
  }, [reminders.items.length]);

  const dueReminderCount = useMemo(
    () => dueReminders(reminders.items, reminders.today).length,
    [reminders.items, reminders.today],
  );

  const mergeRequests = payload?.merge_requests ?? NO_MERGE_REQUESTS;
  const mergeRequestsOfIssue = useMemo(() => mergeRequestsByIssue(mergeRequests), [mergeRequests]);
  const scopeActive = useMemo(
    () =>
      buildFacetChips(facets, globalFilters, defaultStartDate, defaultEndDate).some((chip) => chip.kind === "sidebar"),
    [facets, globalFilters, defaultStartDate, defaultEndDate],
  );

  const minePressed =
    me !== null &&
    (list === "issues" ? facets.assignee?.trim().toLowerCase() === me.username.toLowerCase() : mrFilters.mine);
  const handleToggleMine = () => {
    if (!me) return;
    if (list === "issues") {
      handleFacetsChange(minePressed ? withoutFacet(facets, "assignee") : { ...facets, assignee: me.username });
    } else {
      setMrFilters((filters) => ({ ...filters, mine: !filters.mine }));
    }
  };
  const listControls = IS_DEMO ? undefined : <ListControls list={list} onChangeList={setList} />;
  /** The account menu's "My ...": the list, narrowed to the user's own items (set, never toggled). */
  const handleShowMine = (target: ListId) => {
    setList(target);
    if (!me) return;
    if (target === "issues") handleFacetsChange({ ...facets, assignee: me.username });
    else if (target === "merge-requests") setMrFilters((filters) => ({ ...filters, mine: true }));
  };
  const accountMenu = IS_DEMO ? undefined : (
    <AccountMenu
      me={me}
      mineAvailable={Boolean(payload) && list !== "todos"}
      minePressed={minePressed}
      onToggleMine={handleToggleMine}
      onShowMine={handleShowMine}
    />
  );
  const otherList =
    payload && list === "merge-requests" ? (
      <MergeRequestPanel
        mergeRequests={mergeRequests}
        issues={payload.issues}
        filters={mrFilters}
        onChangeFilters={setMrFilters}
        sort={mrSort}
        onChangeSort={setMrSort}
        me={me}
        controls={listControls}
        scopeActive={scopeActive}
        onShowIssue={handleShowIssue}
        shortcutsEnabled={shortcutsEnabled}
        onNotify={notify}
      />
    ) : payload && list === "todos" ? (
      <TodoPanel
        key={profileKey}
        issues={payload.issues}
        doneIds={doneTodoIds.current}
        controls={listControls}
        onShowIssue={handleShowIssue}
        shortcutsEnabled={shortcutsEnabled}
        onNotify={notify}
      />
    ) : null;

  const activeMilestone = globalFilters.milestone !== "All" ? globalFilters.milestone : null;
  const hasCockpit =
    !loading &&
    !loadError &&
    Boolean(payload && payload.issues.length > 0 && scopedIssues.length > 0);

  return (
    <div
      className={`insights-app${ruleEditor.editMode ? " is-editing-rules" : ""}${openIssue ? " has-issue-drawer" : ""}`}
      data-key-pane={shortcutsEnabled && keyboardUsed ? activePane : undefined}
      onMouseDownCapture={handlePanePointer}
    >
      <TopBar
        theme={theme}
        colorTheme={colorTheme}
        valueMode={valueMode}
        isAdmin={isAdmin}
        editMode={ruleEditor.editMode}
        unlockPopoverOpen={ruleEditor.unlockPopoverOpen}
        syncStatus={payload?.sync_status}
        processingErrors={payload?.processing_errors}
        version={payload?.version}
        refreshing={refreshing}
        onRefreshData={() => void loadData(true)}
        onChangeValueMode={setValueMode}
        onChangeTheme={setTheme}
        onChangeColorTheme={setColorTheme}
        onOpenAdmin={() => setAdminModalOpen(true)}
        onNewIssue={() => setNewIssueOpen(true)}
        shortcutsEnabled={shortcutsEnabled}
        onChangeShortcuts={setShortcutsEnabled}
        onShowShortcuts={() => setShortcutsOpen(true)}
        onToggleEditMode={ruleEditor.toggleEditMode}
        onCloseUnlockPopover={() => ruleEditor.setUnlockPopoverOpen(false)}
        onLogin={handleAdminLogin}
        onUnlocked={ruleEditor.handleUnlocked}
        host={host}
        onProfileSwitched={handleProfileSwitched}
        reminderCount={reminders.items.length}
        dueReminderCount={dueReminderCount}
        remindersOnly={remindersOnly}
        onToggleReminders={() => setRemindersOnly((on) => !on)}
        accountMenu={accountMenu}
        scopeBar={
          payload && (
            <ScopeBar
              issues={payload.issues}
              filters={globalFilters}
              options={scopedFilterOptions}
              minDate={defaultStartDate}
              maxDate={defaultEndDate}
              matchedCount={scopedIssues.length}
              totalCount={payload.issues.length}
              onChangeFilters={handleChangeGlobalFilters}
              onApplyIssueQuery={handleApplyIssueQueryFromScope}
              editMode={ruleEditor.editMode}
              contextsPopoverOpen={ruleEditor.activePopover?.id === "contexts"}
              onEditContexts={(anchor) => ruleEditor.openPopover("contexts", anchor, "bottom")}
            />
          )
        }
      />

      {createdNotice && (
        <div className="setup-banner" role="status">
          <Info size={14} aria-hidden="true" />
          <span className="setup-banner-text">
            Issue #{createdNotice.iid} was created in GitLab but is not shown here
            {createdNotice.syncFailed
              ? " yet: the dashboard could not sync the project. It appears after the next sync."
              : ": your rules or scope leave it out."}{" "}
            <a href={createdNotice.web_url} target="_blank" rel="noopener noreferrer" className="issue-drawer-link">
              Open in GitLab
            </a>
          </span>
          <button
            type="button"
            className="insights-icon-btn rule-popover-close"
            aria-label="Dismiss"
            onClick={() => setCreatedNotice(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {!IS_DEMO && payload?.processing_errors && payload.processing_errors.length > 0 && (
        <ProcessingErrorBanner errors={payload.processing_errors} />
      )}

      {setup.nudge && !ruleEditor.editMode && (
        <SetupBanner
          count={setup.nudge.count}
          onSetup={() => ruleEditor.startSetup(setup.nudge?.section ?? "type")}
          onDismiss={setup.dismiss}
        />
      )}

      {!IS_DEMO && ruleEditor.editMode && (
        <EditModeBar
          loadState={ruleEditor.loadState}
          loadError={ruleEditor.loadError}
          chartsVisible={chartsVisible}
          ruleSets={ruleEditor.ruleSets}
          selected={ruleEditor.selected}
          defaultName={ruleEditor.defaultName}
          dirty={ruleEditor.dirty}
          saving={ruleEditor.saving}
          problemCount={ruleEditor.allProblems.length}
          problemCountBySection={ruleEditor.problemCountBySection}
          unplacedProblems={ruleEditor.unplacedProblems}
          loadErrors={ruleEditor.loadErrors}
          notice={ruleEditor.notice}
          activePopover={ruleEditor.activePopover}
          onRetryLoad={() => void ruleEditor.load(ruleEditor.selectedName)}
          onSelectRuleSet={ruleEditor.handleSelectRuleSet}
          onOpenPopover={ruleEditor.openPopover}
          onOpenBrokenFile={ruleEditor.openBrokenFile}
          onNewRuleSet={ruleEditor.openNewRuleSet}
          onExportYaml={() => void ruleEditor.handleExportYaml()}
          onImportYaml={ruleEditor.openImport}
          onDiscard={ruleEditor.handleDiscard}
          onSave={() => void ruleEditor.handleSave()}
          onDismissNotice={() => ruleEditor.setNotice(null)}
          onReloadLatest={() => {
            ruleEditor.setNotice(null);
            void ruleEditor.load(ruleEditor.selectedName);
          }}
          onLock={ruleEditor.exitEditMode}
        />
      )}

      {!IS_DEMO && newIssueOpen && payload && (
        <NewIssueDialog
          issues={payload.issues}
          onClose={() => setNewIssueOpen(false)}
          onCreated={(created) => void handleIssueCreated(created)}
        />
      )}

      {!IS_DEMO && (
        <AdminModal
          open={adminModalOpen}
          isAdmin={isAdmin}
          onClose={() => setAdminModalOpen(false)}
          onLogin={handleAdminLogin}
          onLogout={handleAdminLogout}
          onReloadDashboard={() => loadData(true)}
        />
      )}

      {!IS_DEMO &&
        ruleEditor.editMode &&
        ruleEditor.activePopover &&
        ruleEditor.draft &&
        ruleEditor.selected && (
          <RuleEditorPopover
            active={ruleEditor.activePopover}
            draft={ruleEditor.draft}
            selected={ruleEditor.selected}
            isDefault={ruleEditor.isDefault}
            hasDefault={ruleEditor.defaultName !== null}
            paletteDefaults={ruleEditor.paletteDefaults}
            theme={theme}
            otherTeamNames={ruleEditor.otherTeamNames}
            canEdit={ruleEditor.canEdit}
            dirty={ruleEditor.dirty}
            saving={ruleEditor.saving}
            deleting={ruleEditor.actions.busy}
            inventory={ruleEditor.inventory}
            suggestInventory={ruleEditor.suggestInventory}
            projectInventory={ruleEditor.projectInventory}
            claimedBy={ruleEditor.claimedBy}
            problems={ruleEditor.problems}
            impact={ruleEditor.preview.impact}
            onChange={ruleEditor.updateDraft}
            onChangeMixSubTab={ruleEditor.setMixSubTab}
            onGoToDefault={() =>
              ruleEditor.defaultName && ruleEditor.handleSelectRuleSet(ruleEditor.defaultName)
            }
            onDelete={() => void ruleEditor.actions.remove()}
            onLoadVersion={ruleEditor.handleLoadVersion}
            onYamlSaved={ruleEditor.handleYamlSaved}
            onSessionExpired={ruleEditor.handleSessionExpired}
            onReloadLatest={() => {
              ruleEditor.setNotice(null);
              void ruleEditor.load(ruleEditor.selectedName);
            }}
            onClose={ruleEditor.closePopover}
          />
        )}

      {!IS_DEMO && ruleEditor.editMode && ruleEditor.brokenFile !== null && (
        <BrokenFileEditor
          name={ruleEditor.brokenFile}
          canEdit={ruleEditor.canEdit}
          onSaved={ruleEditor.handleBrokenFileSaved}
          onSessionExpired={ruleEditor.handleSessionExpired}
          onClose={ruleEditor.closeBrokenFile}
        />
      )}

      {!IS_DEMO && ruleEditor.newRuleSetOpen && ruleEditor.selected && (
        <NewRuleSetDialog
          projects={ruleEditor.projectInventory}
          claimedBy={{
            ...ruleEditor.claimedBy,
            ...Object.fromEntries(
              ruleEditor.selected.rule.project_ids.map((id) => [
                id,
                ruleEditor.selected?.rule.team || ruleEditor.selected?.name || "",
              ]),
            ),
          }}
          sourceLabel={
            ruleEditor.isDefault
              ? "the default rules"
              : `the rules of ${ruleEditor.selected.rule.team}`
          }
          teamNames={ruleEditor.teamNames}
          busy={ruleEditor.actions.busy}
          problems={ruleEditor.actions.createProblems}
          error={ruleEditor.actions.createError}
          onCreate={(team, ids) => void ruleEditor.handleCreateRuleSet(team, ids)}
          onClose={() => ruleEditor.setNewRuleSetOpen(false)}
        />
      )}

      {!IS_DEMO && ruleEditor.importOpen && (
        <ImportRuleDialog
          existingNames={[
            ...ruleEditor.ruleSets.map((r) => r.name),
            ...loadErrorNames.map((file) => file.replace(/\.yaml$/, "")),
          ]}
          busy={ruleEditor.actions.busy}
          problems={ruleEditor.actions.importProblems}
          error={ruleEditor.actions.importError}
          onImport={(name, text) => void ruleEditor.handleImportYaml(name, text)}
          onSessionExpired={ruleEditor.handleSessionExpired}
          onClose={() => ruleEditor.setImportOpen(false)}
        />
      )}

      <main className={hasCockpit ? "insights-main analytics-cockpit" : "insights-main"}>
        {loading ? (
          <div className="insights-panel" style={{ padding: "2rem", textAlign: "center" }}>
            Loading analytics dataset...
          </div>
        ) : loadError ? (
          <div
            className="insights-panel"
            style={{
              padding: "1.5rem",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "1rem",
              borderColor: "var(--node-pink)",
            }}
          >
            <span>{loadError}</span>
            <button type="button" className="insights-btn-primary" onClick={() => void loadData(false)}>
              Retry
            </button>
          </div>
        ) : !payload || payload.issues.length === 0 ? (
          otherList ?? (
            <div className="insights-panel" style={{ padding: "2rem", textAlign: "center", color: "var(--muted)" }}>
              {listControls && <div className="list-empty-controls">{listControls}</div>}
              No analytics data available yet. Run the collector & processor or seed local data via Admin Ops.
            </div>
          )
        ) : scopedIssues.length === 0 ? (
          otherList ?? (
            <div className="insights-panel" style={{ padding: "1.5rem", textAlign: "center" }}>
              {listControls && <div className="list-empty-controls">{listControls}</div>}
              <p style={{ margin: "0 0 0.75rem", color: "var(--muted)" }}>
                No issues match the current filters.
              </p>
              <button type="button" className="insights-btn-secondary" onClick={handleClearAll}>
                Reset filters
              </button>
            </div>
          )
        ) : (
          <OverviewWorkspace
            chartsVisible={chartsVisible}
            viewMode={viewMode}
            issues={scopedIssues}
            timelineIssues={preMilestoneIssues}
            workflowStages={workflowStages}
            activeMilestone={activeMilestone}
            facets={facets}
            activeChart={activeChart}
            palette={activePalette}
            priorityOrder={priorityOrder}
            theme={theme}
            valueMode={valueMode}
            onSelectMilestone={handleToggleMilestone}
            shortcutsEnabled={shortcutsEnabled}
            onShowCharts={() => setChartsVisible(true)}
            onToggleCharts={() => setChartsVisible((v) => !v)}
            onPanelActiveChange={setPanelActive}
            onSetChartFilter={(chartId, nextFacets) => {
              setList("issues");
              setSummaryId(null);
              setActiveChart(chartId);
              setFacets(nextFacets);
            }}
            editMode={ruleEditor.editMode}
            activeRulePopover={ruleEditor.activePopover?.id ?? null}
            ruleProblemCounts={ruleEditor.problemCountBySection}
            onOpenRulePopover={ruleEditor.openPopover}
            issuePanel={
              otherList ?? (
              <IssuePanel
                listControls={listControls}
                mergeRequests={mergeRequestsOfIssue}
                dataVersion={payload?.generated_at}
                issues={scopedIssues}
                overviewStages={overviewStages}
                facets={facets}
                globalFilters={globalFilters}
                defaultStartDate={defaultStartDate}
                defaultEndDate={defaultEndDate}
                chartsVisible={chartsVisible}
                viewMode={viewMode}
                labelStyles={payload.label_styles}
                palette={activePalette}
                priorityOrder={priorityOrder}
                theme={theme}
                valueMode={valueMode}
                summaryBar={
                  <SummaryBar
                    groups={summaryGroups}
                    activeSummaryId={summaryId}
                    facets={facets}
                    onSelectSummary={handleSelectSummary}
                  />
                }
                onChangeViewMode={setViewMode}
                onChangeFacets={handleFacetsChange}
                onRemoveSidebarFilter={handleRemoveSidebarFilter}
                onSetMilestone={handleSetMilestone}
                onClearAll={handleClearAll}
                onShowIssue={handleShowIssue}
                onCloseIssue={handleCloseIssue}
                openIssue={openIssue}
                drawerFocused={activePane === "drawer"}
                shortcutsEnabled={shortcutsEnabled}
                onNotify={notify}
                allIssues={payload.issues}
                reminders={reminders}
                remindersOnly={remindersOnly}
                onChangeRemindersOnly={setRemindersOnly}
                onEditReminder={setReminderIssue}
                editMode={ruleEditor.editMode}
                stagesPopoverOpen={ruleEditor.activePopover?.id === "stages"}
                onEditStages={(anchor) => ruleEditor.openPopover("stages", anchor, "bottom")}
              />
              )
            }
          />
        )}
      </main>

      {openIssue && payload && (
        <IssueDrawer
          issue={openIssue}
          issues={payload.issues}
          labelStyles={payload.label_styles}
          palette={activePalette}
          onClose={handleCloseIssue}
          onShowIssue={handleShowRelatedIssue}
          onDataChanged={handleReloadData}
          previous={previousIssue}
          onBack={handleBackIssue}
          next={nextIssue}
          onForward={handleForwardIssue}
          shortcutsEnabled={shortcutsEnabled}
          onZoneChange={setZoneActive}
          pane={shortcutsEnabled ? activePane : "drawer"}
          onNotify={notify}
          reminder={reminders.byIssue.get(openIssue.id) ?? null}
          onEditReminder={() => setReminderIssue(openIssue)}
        />
      )}

      {reminderIssue && (
        <ReminderDialog
          issueId={reminderIssue.id}
          issueRef={issueReference(reminderIssue)}
          title={reminderIssue.title}
          existing={reminders.byIssue.get(reminderIssue.id)}
          onSave={reminders.set}
          onRemove={() => reminders.remove(reminderIssue.id)}
          onClose={() => setReminderIssue(null)}
        />
      )}

      {shortcutsOpen && (
        <ShortcutsDialog
          enabled={shortcutsEnabled}
          onChangeEnabled={setShortcutsEnabled}
          onClose={() => setShortcutsOpen(false)}
        />
      )}

      <WhichKey pending={pendingKeys} context={keyContext} />

      <div className="insights-toast-region" role="status">
        {toast && (
          <div className={`insights-toast${toast.tone === "error" ? " is-error" : ""}`}>
            {toast.text}
            {toast.action && (
              <button type="button" className="insights-toast-action" onClick={toast.action.run}>
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
