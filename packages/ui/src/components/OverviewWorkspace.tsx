import { BarChart3, ChevronLeft, ChevronRight, ChevronUp, Pencil, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildIssueTypeDonutData, buildPriorityDonutData } from "../lib/analytics";
import { keepSearchFacets } from "../lib/facets";
import { usePanelNav, type PanelId } from "../lib/usePanelNav";
import { buildUnscheduledMilestonesData } from "../lib/timeline";
import type {
  ActiveChartId,
  IssueFacets,
  IssueItem,
  IssueViewMode,
  SectionId,
  ThemeMode,
  ValueMode,
} from "../lib/types";
import type { RulePopoverId } from "./settings/useRuleEditor";
import { DailyVelocityChart } from "./charts/DailyVelocityChart";
import { PanelBadge } from "./charts/PanelBadge";
import { PriorityDonut } from "./charts/PriorityDonut";
import { QualitySignalsChart } from "./charts/QualitySignalsChart";
import { ReleaseTimeline } from "./charts/ReleaseTimeline";
import {
  UnscheduledMilestonesPanelBody,
  type UnscheduledMode,
} from "./charts/UnscheduledMilestonesChart";
import { WorkflowStateRow } from "./charts/WorkflowStateRow";

/** Panels that are not on screen while the charts are hidden. */
const CHART_PANELS: ReadonlySet<PanelId> = new Set(["mix", "workflow", "velocity", "quality", "unscheduled"]);

const CHARTS_REGION_ID = "analytics-charts";

interface OverviewWorkspaceProps {
  chartsVisible: boolean;
  viewMode: IssueViewMode;
  issues: IssueItem[];
  timelineIssues: IssueItem[];
  workflowStages: string[];
  activeMilestone: string | null;
  facets: IssueFacets;
  activeChart: ActiveChartId;
  palette: Record<string, string>;
  priorityOrder: string[];
  theme: ThemeMode;
  valueMode: ValueMode;
  onSelectMilestone: (title: string) => void;
  onSetChartFilter: (chartId: ActiveChartId, nextFacets: IssueFacets) => void;
  /** The keyboard shortcuts preference; the panel number badges and keys are off with it. */
  shortcutsEnabled?: boolean;
  /** Shows the charts; a number key of a chart panel does this while they are hidden. */
  onShowCharts?: () => void;
  /** Hides or shows the charts; the collapse handle and the tab of the hidden charts call it. */
  onToggleCharts: () => void;
  /** Reports whether a chart panel has the keyboard focus. */
  onPanelActiveChange?: (active: boolean) => void;
  editMode?: boolean;
  activeRulePopover?: RulePopoverId | null;
  ruleProblemCounts?: Partial<Record<SectionId, number>>;
  onOpenRulePopover?: (
    id: RulePopoverId,
    anchor: HTMLElement | null,
    placement?: "right" | "bottom",
  ) => void;
  issuePanel: ReactNode;
}

export function OverviewWorkspace({
  chartsVisible,
  viewMode,
  issues,
  timelineIssues,
  workflowStages,
  activeMilestone,
  facets,
  activeChart,
  palette,
  priorityOrder,
  theme,
  valueMode,
  onSelectMilestone,
  onSetChartFilter,
  shortcutsEnabled = true,
  onShowCharts,
  onToggleCharts,
  onPanelActiveChange,
  editMode = false,
  activeRulePopover = null,
  ruleProblemCounts,
  onOpenRulePopover,
  issuePanel,
}: OverviewWorkspaceProps) {
  const [isWideScreen, setIsWideScreen] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1360px)").matches
      : true,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1360px)");
    const onChange = (e: MediaQueryListEvent) => setIsWideScreen(e.matches);
    setIsWideScreen(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const keepQuery = (): IssueFacets => keepSearchFacets(facets);

  const openPriorityModel = useMemo(
    () => buildPriorityDonutData(issues, "opened", palette, priorityOrder, theme),
    [issues, palette, priorityOrder, theme],
  );

  const openTypeModel = useMemo(
    () => buildIssueTypeDonutData(issues, "opened", palette, theme),
    [issues, palette, theme],
  );

  const unscheduledModel = useMemo(
    () => buildUnscheduledMilestonesData(timelineIssues, palette, priorityOrder, theme),
    [timelineIssues, palette, priorityOrder, theme],
  );
  const [unscheduledMode, setUnscheduledMode] = useState<UnscheduledMode>("priority");
  const unscheduledPanelRef = useRef<HTMLDivElement | null>(null);
  const [unscheduledPopoverOpen, setUnscheduledPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLButtonElement | null>(null);

  const handlePrioritySlice = (priority: string) => {
    const isSame =
      activeChart === "open_donut" &&
      facets.state === "opened" &&
      facets.priority?.toLowerCase() === priority.toLowerCase();
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter("open_donut", { ...keepQuery(), state: "opened", priority });
    }
  };

  const handleTypeSlice = (issueType: string) => {
    const isSame =
      activeChart === "type_donut" &&
      facets.state === "opened" &&
      facets.issue_type?.toLowerCase() === issueType.toLowerCase();
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter("type_donut", { ...keepQuery(), state: "opened", issue_type: issueType });
    }
  };

  const handleOpenCenter = (chartId: "open_donut" | "type_donut") => {
    const isSame =
      activeChart === chartId &&
      facets.state === "opened" &&
      !facets.priority &&
      !facets.issue_type;
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter(chartId, { ...keepQuery(), state: "opened" });
    }
  };

  const handleQualitySignal = (signalCode: string) => {
    const isSame = activeChart === "quality_signal_chart" && facets.signal === signalCode;
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter("quality_signal_chart", { ...keepQuery(), signal: signalCode });
    }
  };

  const handleVelocityPoint = (isoDate: string, kind: "created" | "closed") => {
    const isSame =
      activeChart === "velocity_chart" && facets.day === isoDate && facets.day_kind === kind;
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter("velocity_chart", {
        ...keepQuery(),
        day: isoDate,
        day_kind: kind,
        state: kind === "closed" ? "closed" : "all",
      });
    }
  };

  const handleStageBar = (
    stage: string,
    priority: string,
    filterState: "opened" | "closed" | "all",
  ) => {
    const idx = Math.max(0, workflowStages.indexOf(stage));
    const chartId: ActiveChartId = `stage_bar_${idx}`;
    const isSame =
      activeChart?.startsWith("stage_bar_") &&
      facets.stage === stage &&
      facets.state === filterState &&
      facets.priority?.toLowerCase() === priority.toLowerCase();
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter(chartId, {
        ...keepQuery(),
        stage,
        state: filterState,
        priority,
      });
    }
  };

  const handleStageOnly = (stage: string, filterState: "opened" | "closed" | "all") => {
    const idx = Math.max(0, workflowStages.indexOf(stage));
    const chartId: ActiveChartId = `stage_bar_${idx}`;
    const isSame =
      activeChart?.startsWith("stage_bar_") &&
      facets.stage === stage &&
      facets.state === filterState &&
      !facets.priority;
    if (isSame) {
      onSetChartFilter(null, keepQuery());
    } else {
      onSetChartFilter(chartId, {
        ...keepQuery(),
        stage,
        state: filterState,
      });
    }
  };

  const shortcutHint = shortcutsEnabled ? " (g c)" : "";
  const renderHideHandle = (icon: ReactNode, placement: string) => (
    <button
      type="button"
      className={`charts-handle ${placement}`}
      aria-label="Hide charts"
      aria-expanded="true"
      aria-controls={CHARTS_REGION_ID}
      title={`Hide charts${shortcutHint}`}
      onClick={onToggleCharts}
    >
      {icon}
    </button>
  );

  const isStageBarActive = Boolean(activeChart && activeChart.startsWith("stage_bar_"));
  const isWideSplit = isWideScreen && viewMode === "table" && chartsVisible;
  const donutSize = isWideSplit ? 120 : 110;
  const createdLegendColor = palette.opened ?? "#4facfe";
  const closedLegendColor = palette.closed ?? "#56d4b0";

  const hasUnscheduledRows = unscheduledModel.rows.length > 0;
  const hasUnscheduledPanel = isWideSplit && hasUnscheduledRows;
  const popoverOpen = unscheduledPopoverOpen && hasUnscheduledRows && !isWideSplit;

  useEffect(() => {
    if (!hasUnscheduledRows || isWideSplit) setUnscheduledPopoverOpen(false);
  }, [hasUnscheduledRows, isWideSplit]);

  useEffect(() => {
    if (!popoverOpen) return;
    popoverRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setUnscheduledPopoverOpen(false);
        trayRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target) || trayRef.current?.contains(target)) return;
      setUnscheduledPopoverOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [popoverOpen]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  // The numbers follow the screen order of the layout the charts have once they are shown.
  const panelOrder: PanelId[] = [
    "releases",
    "mix",
    "workflow",
    "velocity",
    "quality",
    ...(hasUnscheduledRows && isWideScreen && viewMode === "table" ? (["unscheduled"] as const) : []),
  ];
  const { announcement } = usePanelNav({
    order: panelOrder,
    chartPanels: CHART_PANELS,
    chartsVisible,
    enabled: shortcutsEnabled,
    rootRef,
    onShowCharts: () => onShowCharts?.(),
    onActiveChange: onPanelActiveChange,
  });
  const badge = (id: PanelId) => (
    <PanelBadge number={shortcutsEnabled ? panelOrder.indexOf(id) + 1 || undefined : undefined} />
  );
  const panelProps = (id: PanelId, name: string) => ({
    "data-panel": id,
    tabIndex: -1,
    role: "group",
    "aria-label": name,
  });

  const renderUnscheduledBody = (headExtra?: ReactNode, panelBadge?: ReactNode) => (
    <UnscheduledMilestonesPanelBody
      model={unscheduledModel}
      mode={unscheduledMode}
      valueMode={valueMode}
      palette={palette}
      activeMilestone={activeMilestone}
      onChangeMode={setUnscheduledMode}
      onSelectMilestone={onSelectMilestone}
      headExtra={headExtra}
      panelBadge={panelBadge}
    />
  );

  const handleSelectUnscheduled = () => {
    if (!isWideSplit) {
      setUnscheduledPopoverOpen((open) => !open);
      return;
    }
    const el = unscheduledPanelRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  };

  const renderEditButton = (id: RulePopoverId, label: string, problems = 0) => {
    if (!editMode || !onOpenRulePopover) return null;
    const active = activeRulePopover === id;
    const placement = isWideSplit ? "right" : "bottom";
    return (
      <button
        type="button"
        data-rule-trigger={id}
        className={`panel-edit-btn${active ? " active" : ""}${problems > 0 ? " has-error" : ""}`}
        aria-expanded={active}
        aria-controls={active ? `rule-popover-${id}` : undefined}
        aria-label={label}
        onClick={(e) => onOpenRulePopover(id, e.currentTarget, placement)}
      >
        <Pencil size={11} aria-hidden="true" />
        <span>Edit</span>
        {problems > 0 && <span className="edit-bar-badge">{problems}</span>}
      </button>
    );
  };

  const mixProblems =
    (ruleProblemCounts?.priority ?? 0) + (ruleProblemCounts?.type ?? 0);
  const stagesProblems = ruleProblemCounts?.stages ?? 0;
  const qualityProblems = ruleProblemCounts?.quality ?? 0;

  const panelEditClass = (id: RulePopoverId) =>
    editMode
      ? `insights-panel edit-target${activeRulePopover === id ? " edit-active" : ""}`
      : "insights-panel";

  const renderChartCards = () => (
    <>
      <div className={panelEditClass("mix")} {...panelProps("mix", "Open mix")}>
        <div className="insights-panel-head">
          <span className="insights-panel-title">
            {badge("mix")}
            Open Mix
          </span>
          <div className="insights-panel-head-right">
            {!editMode && <span className="insights-panel-meta">Priority · Type</span>}
            {renderEditButton("mix", "Edit priority and issue type rules", mixProblems)}
          </div>
        </div>
        <div className="priority-mix-pair">
          <PriorityDonut
            model={openPriorityModel}
            centerCaption={"OPEN\nPRIORITY"}
            ariaLabel="Open issues by priority donut chart"
            emptyMessage="No open issues."
            centerTooltipSubject="open"
            size={donutSize}
            valueMode={valueMode}
            activeSlice={activeChart === "open_donut" ? (facets.priority ?? null) : null}
            isCenterSelected={
              activeChart === "open_donut" && facets.state === "opened" && !facets.priority
            }
            onSelectSlice={handlePrioritySlice}
            onSelectCenter={() => handleOpenCenter("open_donut")}
          />
          <PriorityDonut
            model={openTypeModel}
            centerCaption={"OPEN\nBY TYPE"}
            ariaLabel="Open issues by type donut chart"
            emptyMessage="No open issues."
            centerTooltipSubject="open"
            size={donutSize}
            valueMode={valueMode}
            activeSlice={activeChart === "type_donut" ? (facets.issue_type ?? null) : null}
            isCenterSelected={
              activeChart === "type_donut" && facets.state === "opened" && !facets.issue_type
            }
            onSelectSlice={handleTypeSlice}
            onSelectCenter={() => handleOpenCenter("type_donut")}
          />
        </div>
      </div>

      <div className={panelEditClass("stages")} {...panelProps("workflow", "Workflow state")}>
        <div className="insights-panel-head">
          <span className="insights-panel-title">
            {badge("workflow")}
            Workflow State
          </span>
          <div className="insights-panel-head-right">
            {!editMode && <span className="insights-panel-meta">Open · Closed</span>}
            {renderEditButton("stages", "Edit workflow stages", stagesProblems)}
          </div>
        </div>
        <WorkflowStateRow
          issues={issues}
          stages={workflowStages}
          palette={palette}
          priorityOrder={priorityOrder}
          theme={theme}
          valueMode={valueMode}
          activeStage={isStageBarActive ? (facets.stage ?? null) : null}
          activePriority={isStageBarActive ? (facets.priority ?? null) : null}
          isStageChartFilterActive={isStageBarActive}
          onSelectBar={handleStageBar}
          onSelectStage={handleStageOnly}
        />
      </div>

      <div className="insights-panel" {...panelProps("velocity", "Daily new versus closed")}>
        <div className="insights-panel-head">
          <span className="insights-panel-title">
            {badge("velocity")}
            Daily New vs. Closed
          </span>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.65rem",
              fontSize: "0.72rem",
              color: "var(--muted)",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.28rem" }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: createdLegendColor,
                }}
              />
              New
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.28rem" }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: closedLegendColor,
                }}
              />
              Closed
            </span>
          </div>
        </div>
        <DailyVelocityChart
          issues={issues}
          palette={palette}
          height={isWideSplit ? 112 : 104}
          activeDay={activeChart === "velocity_chart" ? (facets.day ?? null) : null}
          activeDayKind={activeChart === "velocity_chart" ? (facets.day_kind ?? null) : null}
          onSelectPoint={handleVelocityPoint}
        />
      </div>

      <div className={panelEditClass("quality")} {...panelProps("quality", "Issue quality signals")}>
        <div className="insights-panel-head">
          <span className="insights-panel-title">
            {badge("quality")}
            Issue Quality Signals
          </span>
          <div className="insights-panel-head-right">
            {!editMode && <span className="insights-panel-meta">Open Hints</span>}
            {renderEditButton("quality", "Edit quality check rules", qualityProblems)}
          </div>
        </div>
        <QualitySignalsChart
          issues={issues}
          palette={palette}
          valueMode={valueMode}
          activeSignal={activeChart === "quality_signal_chart" ? (facets.signal ?? null) : null}
          onSelectSignal={handleQualitySignal}
        />
      </div>

      {hasUnscheduledPanel && (
        <div
          className="insights-panel"
          ref={unscheduledPanelRef}
          onAnimationEnd={(e) => e.currentTarget.classList.remove("flash")}
          {...panelProps("unscheduled", "Unscheduled milestones")}
        >
          {renderUnscheduledBody(undefined, badge("unscheduled"))}
        </div>
      )}
    </>
  );

  return (
    <div ref={rootRef} className="analytics-cockpit-inner">
      <div className="settings-visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div className="insights-panel release-rail-panel" {...panelProps("releases", "Releases")}>
        <ReleaseTimeline
          issues={timelineIssues}
          palette={palette}
          highlightMilestone={activeMilestone}
          variant="compact"
          height={78}
          unscheduledCount={unscheduledModel.rows.length}
          unscheduledOpenCount={unscheduledModel.openIssueCount}
          isUnscheduledActive={unscheduledModel.rows.some((r) => r.title === activeMilestone)}
          onSelectMilestone={onSelectMilestone}
          onSelectUnscheduled={hasUnscheduledRows ? handleSelectUnscheduled : undefined}
          unscheduledExpanded={isWideSplit ? undefined : popoverOpen}
          unscheduledControlsId={isWideSplit ? undefined : "unscheduled-popover"}
          unscheduledTrayRef={trayRef}
          panelBadge={badge("releases")}
        />
        {popoverOpen && (
          <div
            id="unscheduled-popover"
            ref={popoverRef}
            className="insights-panel unscheduled-popover"
            role="dialog"
            aria-label="Unscheduled milestones"
            tabIndex={-1}
          >
            {renderUnscheduledBody(
              <button
                type="button"
                className="insights-icon-btn"
                aria-label="Close"
                onClick={() => {
                  setUnscheduledPopoverOpen(false);
                  trayRef.current?.focus();
                }}
                style={{ height: 22, width: 22, padding: 0 }}
              >
                <X size={12} />
              </button>,
            )}
          </div>
        )}
      </div>

      <div
        className={`analytics-workspace ${isWideSplit ? "wide-split" : "top-strip"}${chartsVisible ? "" : " charts-hidden"}`}
      >
        {isWideSplit ? (
          <>
            <aside id={CHARTS_REGION_ID} className="analytics-rail" aria-label="Analytics charts">
              {renderChartCards()}
            </aside>
            {renderHideHandle(<ChevronLeft size={14} aria-hidden="true" />, "charts-handle-rail")}
          </>
        ) : chartsVisible ? (
          <div className="analytics-strip-wrap">
            <div id={CHARTS_REGION_ID} className="analytics-bento-strip" aria-label="Analytics charts">
              {renderChartCards()}
            </div>
            {renderHideHandle(<ChevronUp size={14} aria-hidden="true" />, "charts-handle-strip")}
          </div>
        ) : (
          <button
            type="button"
            className="charts-tab"
            aria-label="Show charts"
            aria-expanded="false"
            title={`Show charts${shortcutHint}`}
            onClick={onToggleCharts}
          >
            <BarChart3 size={14} aria-hidden="true" />
            <span className="charts-tab-label">Charts</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}

        {issuePanel}
      </div>
    </div>
  );
}
