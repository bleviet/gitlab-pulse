import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { formatShare } from "../../lib/analytics";
import { buildMilestoneTimelineData, buildMonthTicks } from "../../lib/timeline";
import type { IssueItem } from "../../lib/types";
import { ChartTooltip, type TooltipState } from "./ChartTooltip";

interface ReleaseTimelineProps {
  issues: IssueItem[];
  palette: Record<string, string>;
  highlightMilestone: string | null;
  variant: "compact" | "analytics";
  height?: number;
  unscheduledCount: number;
  unscheduledOpenCount: number;
  isUnscheduledActive: boolean;
  onSelectMilestone: (title: string) => void;
  onSelectUnscheduled?: () => void;
  unscheduledExpanded?: boolean;
  unscheduledControlsId?: string;
  unscheduledTrayRef?: RefObject<HTMLButtonElement | null>;
  /** The panel's number key badge, shown before the title. */
  panelBadge?: ReactNode;
}

const TRAY_WIDTH = 120;
const TRAY_WIDTH_COMPACT = 56;
const TRAY_GAP = 12;
const TRAY_COMPACT_BELOW = 520;
const CONTROL_CHAR_WIDTH = 5.6;
const TICK_LABEL_HALF_WIDTH = 16;
const CONTROL_GAP = 4;
const DRAG_THRESHOLD_PX = 4;
const KEY_PAN_MS = 30 * 86_400_000;

interface EdgeControl {
  label: string;
  ariaLabel: string;
  side: "start" | "end";
  onActivate: () => void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startOffsetMs: number;
  msPerPx: number;
  moved: boolean;
}

interface UnscheduledTrayProps {
  count: number;
  openCount: number;
  color: string;
  isActive: boolean;
  compact: boolean;
  top: number;
  height: number;
  onSelect?: () => void;
  expanded?: boolean;
  controlsId?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

function UnscheduledTray({
  count,
  openCount,
  color,
  isActive,
  compact,
  top,
  height,
  onSelect,
  expanded,
  controlsId,
  buttonRef,
}: UnscheduledTrayProps) {
  const style: CSSProperties = {
    position: "absolute",
    top,
    right: 0,
    width: compact ? TRAY_WIDTH_COMPACT : TRAY_WIDTH,
    height,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: compact ? "center" : "flex-start",
    gap: compact ? "0.3rem" : "0.45rem",
    padding: compact ? "0 0.3rem" : "0 0.5rem",
    border: isActive ? `1px solid ${color}` : "1px dashed var(--line-strong)",
    borderRadius: 10,
    background: "var(--surface)",
    textAlign: "left",
    font: "inherit",
    cursor: onSelect ? "pointer" : "default",
  };
  const openLabel = `${openCount} open ${openCount === 1 ? "issue" : "issues"}`;
  const content = (
    <>
      <span
        aria-hidden="true"
        style={{
          width: 14,
          height: 14,
          flexShrink: 0,
          boxSizing: "border-box",
          borderRadius: "50%",
          border: `1.5px dashed ${color}`,
        }}
      />
      {compact ? (
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "0.74rem",
            fontWeight: 600,
            color: "var(--heading)",
          }}
        >
          {count}
        </span>
      ) : (
        <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
          <span
            style={{
              fontSize: "0.74rem",
              fontWeight: 600,
              color: "var(--heading)",
              whiteSpace: "nowrap",
            }}
          >
            {count} unscheduled
          </span>
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.64rem",
              color: "var(--muted)",
              whiteSpace: "nowrap",
            }}
          >
            {openLabel}
          </span>
        </span>
      )}
    </>
  );
  if (onSelect) {
    return (
      <button
        ref={buttonRef}
        type="button"
        data-panel-item=""
        aria-label={`Show ${count} unscheduled milestones, ${openLabel}`}
        aria-haspopup={controlsId ? "dialog" : undefined}
        aria-expanded={controlsId ? Boolean(expanded) : undefined}
        aria-controls={controlsId}
        onClick={onSelect}
        style={style}
      >
        {content}
      </button>
    );
  }
  return <div style={style}>{content}</div>;
}

export function ReleaseTimeline({
  issues,
  palette,
  highlightMilestone,
  variant,
  height: heightProp,
  unscheduledCount,
  unscheduledOpenCount,
  isUnscheduledActive,
  onSelectMilestone,
  onSelectUnscheduled,
  unscheduledExpanded,
  unscheduledControlsId,
  unscheduledTrayRef,
  panelBadge,
}: ReleaseTimelineProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(900);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [offsetMs, setOffsetMs] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);

  const model = useMemo(
    () => buildMilestoneTimelineData(issues, palette, highlightMilestone, undefined, showAll, offsetMs),
    [issues, palette, highlightMilestone, showAll, offsetMs],
  );
  const hasModel = model !== null;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth || 900);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setWidth(Math.round(entry.contentRect.width));
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasModel]);

  const height = heightProp ?? (variant === "compact" ? 76 : 136);
  const isSlim = height <= 90;
  const padX = 32;
  const bandTop = isSlim ? 15 : 22;
  const bandBottom = height - (isSlim ? 22 : 26);
  const railY = (bandTop + bandBottom) / 2;
  const offsetDelta = (bandBottom - bandTop) * 0.21;

  const showTray = unscheduledCount > 0;
  const trayCompact = width < TRAY_COMPACT_BELOW;
  const trayWidth = trayCompact ? TRAY_WIDTH_COMPACT : TRAY_WIDTH;
  const scaleWidth = showTray ? width - trayWidth - TRAY_GAP : width;
  const trayActive = isUnscheduledActive || Boolean(unscheduledExpanded);
  const unscheduledColor = palette.ms_unscheduled ?? palette.neutral ?? "#7a8fa8";

  const ticks = useMemo(() => {
    if (!model) return [];
    const count = Math.max(3, Math.min(7, Math.floor(scaleWidth / 145)));
    return buildMonthTicks(model.minTimeMs, model.maxTimeMs, count);
  }, [model, scaleWidth]);

  if (!model) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.65rem",
          width: "100%",
        }}
      >
        {variant === "compact" && (
          <span
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "0.66rem",
              fontWeight: 700,
              letterSpacing: "0.14em",
              color: "var(--muted)",
              flexShrink: 0,
              userSelect: "none",
            }}
          >
            {panelBadge}
            RELEASES
          </span>
        )}
        <div
          ref={wrapRef}
          style={{
            position: "relative",
            flex: 1,
            minWidth: 0,
            height: `${height}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--muted)",
            fontSize: "0.82rem",
          }}
        >
          <span style={{ paddingRight: unscheduledCount > 0 ? trayWidth + TRAY_GAP : 0 }}>
            {unscheduledCount > 0 ? "No milestones with a due date." : "No milestones to display."}
          </span>
          {unscheduledCount > 0 && (
            <UnscheduledTray
              count={unscheduledCount}
              openCount={unscheduledOpenCount}
              color={unscheduledColor}
              isActive={trayActive}
            compact={trayCompact}
            expanded={unscheduledExpanded}
            controlsId={unscheduledControlsId}
            buttonRef={unscheduledTrayRef}
              top={bandTop}
              height={bandBottom - bandTop}
              onSelect={onSelectUnscheduled}
            />
          )}
        </div>
      </div>
    );
  }

  const span = Math.max(model.maxTimeMs - model.minTimeMs, 1);
  const xFor = (ms: number): number =>
    padX + ((ms - model.minTimeMs) / span) * Math.max(scaleWidth - padX * 2, 40);

  const nowX = xFor(model.nowTimeMs);
  const nowVisible = model.nowTimeMs >= model.minTimeMs && model.nowTimeMs <= model.maxTimeMs;
  const canPan = !showAll;
  const clampOffset = (ms: number): number => Math.min(Math.max(ms, model.minOffsetMs), model.maxOffsetMs);
  const viewOffsetMs = canPan ? clampOffset(offsetMs) : 0;
  const msPerPx = span / Math.max(scaleWidth - padX * 2, 40);

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    suppressClickRef.current = false;
    if (!canPan || e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startOffsetMs: viewOffsetMs,
      msPerPx,
      moved: false,
    };
  };
  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    if ((e.buttons & 1) === 0) {
      dragRef.current = null;
      setDragging(false);
      return;
    }
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) <= DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      suppressClickRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      setTooltip(null);
    }
    setOffsetMs(clampOffset(drag.startOffsetMs - dx * drag.msPerPx));
  };
  const endDrag = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    // The click that ends the drag comes right after pointerup; later clicks (keyboard panel) are real ones.
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };
  const handleKeyDown = (e: ReactKeyboardEvent<SVGSVGElement>): void => {
    if (!canPan) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      setOffsetMs(clampOffset(viewOffsetMs + (e.key === "ArrowLeft" ? -KEY_PAN_MS : KEY_PAN_MS)));
    } else if (e.key === "Home") {
      e.preventDefault();
      setOffsetMs(0);
    }
  };
  const selectMilestone = (title: string): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onSelectMilestone(title);
  };
  const nowColor = palette.now_marker ?? "#dd2476";
  const highlightRing = palette.ms_highlight ?? "#f4a44a";

  const controls: EdgeControl[] = [];
  if (showAll) {
    if (model.outOfWindowCount > 0) {
      controls.push({
        label: "1 year ›",
        ariaLabel: "Show one-year window",
        side: "end",
        onActivate: () => setShowAll(false),
      });
    }
  } else {
    const todaySide = viewOffsetMs === 0 ? null : viewOffsetMs < 0 ? "end" : "start";
    if (todaySide) {
      controls.push({
        label: todaySide === "end" ? "Today ›" : "‹ Today",
        ariaLabel: "Return to today",
        side: todaySide,
        onActivate: () => setOffsetMs(0),
      });
    }
    const showAllEverything = (): void => {
      setOffsetMs(0);
      setShowAll(true);
    };
    if (model.hiddenEarlierCount > 0 && todaySide !== "start") {
      controls.push({
        label: `‹ ${model.hiddenEarlierCount} earlier`,
        ariaLabel: `Show ${model.hiddenEarlierCount} earlier releases`,
        side: "start",
        onActivate: showAllEverything,
      });
    }
    if (model.hiddenLaterCount > 0 && todaySide !== "end") {
      controls.push({
        label: `${model.hiddenLaterCount} later ›`,
        ariaLabel: `Show ${model.hiddenLaterCount} later releases`,
        side: "end",
        onActivate: showAllEverything,
      });
    }
  }
  const collidesWithControl = (tx: number): boolean =>
    controls.some((c) => {
      const w = c.label.length * CONTROL_CHAR_WIDTH + CONTROL_GAP + TICK_LABEL_HALF_WIDTH;
      return c.side === "start" ? tx < w : tx > scaleWidth - w;
    });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.65rem",
        width: "100%",
      }}
    >
      {variant === "compact" && (
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "0.66rem",
            fontWeight: 700,
            letterSpacing: "0.14em",
            color: "var(--muted)",
            flexShrink: 0,
            userSelect: "none",
          }}
        >
          {panelBadge}
          RELEASES
        </span>
      )}
      <div ref={wrapRef} style={{ position: "relative", flex: 1, minWidth: 0 }}>
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-label={
            canPan
              ? "Milestone release timeline. Drag or use the arrow keys to move through time; Home returns to today."
              : "Milestone release timeline"
          }
          role="img"
          tabIndex={canPan ? 0 : undefined}
          className="release-timeline-svg"
          style={{
            display: "block",
            overflow: "visible",
            cursor: canPan ? (dragging ? "grabbing" : "grab") : undefined,
            touchAction: "pan-y",
            userSelect: "none",
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={handleKeyDown}
        >
          {/* Background track band */}
          <rect
            x={0}
            y={bandTop}
            width={scaleWidth}
            height={bandBottom - bandTop}
            rx={8}
            fill="var(--chart-grid)"
          />
          {/* Vertical month grid ticks */}
          {ticks.map((tick, idx) => {
            const tx = xFor(tick.ms);
            const hideLabel = Math.abs(tx - nowX) < 32 || collidesWithControl(tx);
            return (
              <g key={idx}>
                <line
                  x1={tx}
                  y1={bandTop}
                  x2={tx}
                  y2={bandBottom}
                  stroke="var(--chart-grid)"
                  strokeWidth={1}
                />
                {!hideLabel && (
                  <text
                    x={tx}
                    y={height - 4}
                    textAnchor="middle"
                    fill="var(--muted)"
                    fontSize={9}
                    fontFamily="var(--font-mono)"
                  >
                    {tick.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Center rail */}
          <line
            x1={0}
            y1={railY}
            x2={scaleWidth}
            y2={railY}
            stroke="var(--chart-axis)"
            strokeWidth={3}
          />

          {/* NOW vertical line */}
          {nowVisible && (
            <>
              <line
                x1={nowX}
                y1={bandTop}
                x2={nowX}
                y2={bandBottom}
                stroke={nowColor}
                strokeWidth={2}
              />
              <text
                x={nowX}
                y={height - 4}
                textAnchor="middle"
                fill={nowColor}
                fontSize={9}
                fontWeight={700}
                fontFamily="var(--font-mono)"
              >
                NOW
              </text>
            </>
          )}

          {/* Milestone markers */}
          {model.points.map((pt) => {
            const cx = xFor(pt.plotTimeMs);
            const cy = railY - pt.laneY * offsetDelta;
            const baseR = isSlim ? 5.5 : 6.5;
            const r = pt.isHighlighted ? baseR + 2 : baseR;
            const labelY = pt.laneY > 0 ? cy - r - 4 : cy + r + 9;
            return (
              <g
                key={pt.title}
                data-panel-item=""
                tabIndex={0}
                role="button"
                aria-label={`Milestone ${pt.title}, ${pt.status}, ${pt.closedCount} of ${pt.totalCount} closed`}
                aria-pressed={pt.isHighlighted}
                style={{
                  cursor: "pointer",
                  opacity: pt.isDimmed ? 0.28 : 1,
                  transition: "opacity 0.16s ease",
                }}
                onClick={() => selectMilestone(pt.title)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectMilestone(pt.title);
                  }
                }}
                onMouseEnter={(e) => {
                  if (dragRef.current?.moved) return;
                  setTooltip({
                    x: e.clientX,
                    y: e.clientY,
                    content: (
                      <div>
                        <strong>{pt.title}</strong>
                        <div>Due: {pt.dueDateLabel}</div>
                        <div>
                          Issues: {pt.closedCount}/{pt.totalCount} closed ({formatShare(pt.closedCount, pt.totalCount)})
                        </div>
                        <div>Status: {pt.status}</div>
                      </div>
                    ),
                  });
                }}
                onMouseMove={(e) =>
                  setTooltip((prev) => (prev && !dragRef.current?.moved ? { ...prev, x: e.clientX, y: e.clientY } : null))
                }
                onMouseLeave={() => setTooltip(null)}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={r + 4}
                  fill="transparent"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={pt.color}
                  stroke={pt.isHighlighted ? highlightRing : "var(--bg-card)"}
                  strokeWidth={pt.isHighlighted ? 3 : 2}
                />
                <text
                  x={cx}
                  y={labelY}
                  textAnchor="middle"
                  fill="var(--text)"
                  fontSize={variant === "compact" ? 9.5 : 10}
                  fontWeight={pt.isHighlighted ? 700 : 600}
                >
                  {pt.title}
                </text>
              </g>
            );
          })}
          {controls.map((c) => (
            <text
              key={c.side}
              data-panel-item=""
              x={c.side === "start" ? 0 : scaleWidth}
              y={height - 4}
              textAnchor={c.side}
              fill="var(--muted)"
              fontSize={9}
              fontFamily="var(--font-mono)"
              tabIndex={0}
              role="button"
              aria-label={c.ariaLabel}
              style={{ cursor: "pointer" }}
              onClick={c.onActivate}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  c.onActivate();
                }
              }}
            >
              {c.label}
            </text>
          ))}
        </svg>
        {showTray && (
          <UnscheduledTray
            count={unscheduledCount}
            openCount={unscheduledOpenCount}
            color={unscheduledColor}
            isActive={trayActive}
              compact={trayCompact}
              expanded={unscheduledExpanded}
              controlsId={unscheduledControlsId}
              buttonRef={unscheduledTrayRef}
            top={bandTop}
            height={bandBottom - bandTop}
            onSelect={onSelectUnscheduled}
          />
        )}
        <ChartTooltip tooltip={tooltip} />
      </div>
    </div>
  );
}
