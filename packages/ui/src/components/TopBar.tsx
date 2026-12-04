import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, Bell, Lock, LockOpen, Plus, Shield, X } from "lucide-react";
import { IS_DEMO } from "../lib/api";
import { assetUrl } from "../lib/assetUrl";
import { shouldWrapTopBar } from "../lib/topBarWrap";
import { useHeightVar } from "../lib/useHeightVar";
import type { InsightsHost } from "../lib/host";
import type { UiThemeId } from "../lib/uiThemes";
import type { IssueItem, ProcessingError, SyncStatus, ThemeMode, ValueMode } from "../lib/types";
import { MyWorkPanel } from "./MyWorkPanel";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { SyncFreshnessPill } from "./SyncFreshnessPill";
import { ThemePicker } from "./ThemePicker";
import { UnlockForm } from "./settings/UnlockForm";

/** Viewport width (px) up to which the bar always uses its two-row layout. */
const NARROW_VIEWPORT_PX = 960;

const isNarrowViewport = (): boolean =>
  typeof window !== "undefined" && window.innerWidth <= NARROW_VIEWPORT_PX;

interface TopBarProps {
  chartsVisible: boolean;
  theme: ThemeMode;
  colorTheme: UiThemeId;
  valueMode: ValueMode;
  isAdmin: boolean;
  editMode: boolean;
  unlockPopoverOpen: boolean;
  scopeBar?: ReactNode;
  host?: InsightsHost | null;
  syncStatus?: SyncStatus;
  processingErrors?: ProcessingError[];
  version?: string;
  refreshing: boolean;
  onRefreshData: () => void;
  onToggleCharts: () => void;
  onChangeValueMode: (mode: ValueMode) => void;
  onChangeTheme: (mode: ThemeMode) => void;
  onChangeColorTheme: (themeId: UiThemeId) => void;
  onOpenAdmin: () => void;
  onNewIssue: () => void;
  /** The dashboard's issues and the drawer opener, for "My work". */
  issues: IssueItem[];
  onShowIssue: (issueId: number) => void;
  /** Changes when the host's profile does, so "My work" starts over: what it read belongs to the old one. */
  myWorkKey?: number;
  shortcutsEnabled?: boolean;
  onChangeShortcuts?: (enabled: boolean) => void;
  onShowShortcuts?: () => void;
  onToggleEditMode: () => void;
  onCloseUnlockPopover: () => void;
  onLogin: (password: string) => Promise<void>;
  onUnlocked: () => void;
  onProfileSwitched?: () => void;
  /** How many reminders exist and how many are due; the bell is shown only when there is one. */
  reminderCount?: number;
  dueReminderCount?: number;
  remindersOnly?: boolean;
  onToggleReminders?: () => void;
}

export function TopBar({
  chartsVisible,
  theme,
  colorTheme,
  valueMode,
  isAdmin,
  editMode,
  unlockPopoverOpen,
  scopeBar,
  host,
  syncStatus,
  processingErrors,
  version,
  refreshing,
  onRefreshData,
  onToggleCharts,
  onChangeValueMode,
  onChangeTheme,
  onChangeColorTheme,
  onOpenAdmin,
  onNewIssue,
  issues,
  onShowIssue,
  myWorkKey = 0,
  shortcutsEnabled,
  onChangeShortcuts,
  onShowShortcuts,
  onToggleEditMode,
  onCloseUnlockPopover,
  onLogin,
  onUnlocked,
  onProfileSwitched,
  reminderCount = 0,
  dueReminderCount = 0,
  remindersOnly = false,
  onToggleReminders,
}: TopBarProps) {
  const unlockAnchorRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const leftRef = useRef<HTMLDivElement | null>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const [wrapped, setWrapped] = useState(isNarrowViewport);

  // The bar wraps to several rows on narrow windows; the issue drawer starts below
  // whatever height it actually has.
  useHeightVar(barRef, "--topbar-height");

  // Wrap whenever the single-row content does not fit (long scope search, large root
  // font), not only below a viewport width: media queries cannot see the root font size.
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => {
      const left = leftRef.current;
      const right = rightRef.current;
      if (isNarrowViewport() || !left || !right) {
        setWrapped(isNarrowViewport());
        return;
      }
      // Measure the one-row layout; the class is restored before anything is painted.
      const wasWrapped = bar.classList.contains("is-wrapped");
      bar.classList.remove("is-wrapped");
      const style = getComputedStyle(bar);
      const gap = parseFloat(style.columnGap) || 0;
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const content = centerRef.current?.firstElementChild;
      const centerWidth = content instanceof HTMLElement ? content.offsetWidth : 0;
      const required =
        left.offsetWidth + right.offsetWidth + centerWidth + (content ? 2 : 1) * gap + padding;
      const available = bar.clientWidth;
      if (wasWrapped) bar.classList.add("is-wrapped");
      setWrapped(shouldWrapTopBar(required, available, wasWrapped));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    [bar, leftRef.current, rightRef.current, centerRef.current?.firstElementChild].forEach(
      (element) => element && observer.observe(element),
    );
    let active = true;
    void document.fonts?.ready.then(() => active && measure());
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [scopeBar]);

  useEffect(() => {
    if (!unlockPopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (unlockAnchorRef.current && !unlockAnchorRef.current.contains(e.target as Node)) {
        onCloseUnlockPopover();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseUnlockPopover();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [unlockPopoverOpen, onCloseUnlockPopover]);

  return (
    <header ref={barRef} className={`insights-topbar${wrapped ? " is-wrapped" : ""}`}>
      <div ref={leftRef} className="insights-topbar-left">
        <div className="insights-brand">
          <img
            src={assetUrl("static/logo.svg")}
            alt=""
            width={28}
            height={28}
            style={{ borderRadius: "7px", display: "block" }}
          />
          <span className="insights-brand-title">
            Insights <span className="insights-brand-accent">for GitLab</span>
          </span>
        </div>
        {host && <ProfileSwitcher host={host} onSwitched={() => onProfileSwitched?.()} />}
      </div>

      {scopeBar && <div ref={centerRef} className="insights-topbar-center">{scopeBar}</div>}

      <div ref={rightRef} className="insights-topbar-right">
        {IS_DEMO && (
          <a
            className="insights-icon-btn"
            href="https://github.com/bleviet/insights-for-gitlab#quick-start-synthetic-demo"
            target="_blank"
            rel="noopener noreferrer"
            title="Run Insights for GitLab locally with synthetic data"
          >
            Demo · synthetic data
          </a>
        )}

        {!IS_DEMO && (
          <button
            type="button"
            className="insights-icon-btn"
            onClick={onNewIssue}
            title="Create an issue in GitLab"
          >
            <Plus size={14} aria-hidden="true" />
            <span>New issue</span>
          </button>
        )}

        {!IS_DEMO && <MyWorkPanel key={myWorkKey} issues={issues} onShowIssue={onShowIssue} />}

        {!IS_DEMO && syncStatus && (
          <SyncFreshnessPill
            syncStatus={syncStatus}
            processingErrors={processingErrors}
            version={version}
            refreshing={refreshing}
            isAdmin={isAdmin}
            onRefreshData={onRefreshData}
            onOpenAdmin={onOpenAdmin}
          />
        )}

        {reminderCount > 0 && (
          <button
            type="button"
            className="insights-icon-btn insights-toggle-btn topbar-reminders-btn"
            aria-pressed={remindersOnly}
            aria-label={dueReminderCount > 0 ? `Reminders, ${dueReminderCount} due` : `Reminders, ${reminderCount} set`}
            title={remindersOnly ? "Show all issues" : "Show only issues with a reminder"}
            onClick={onToggleReminders}
          >
            <Bell size={14} aria-hidden="true" />
            {/* Due reminders stand out; otherwise a neutral count of all reminders. */}
            <span className={`topbar-reminders-count${dueReminderCount > 0 ? " topbar-reminders-count-due" : ""}`}>
              {dueReminderCount > 0 ? dueReminderCount : reminderCount}
            </span>
          </button>
        )}

        <button
          type="button"
          className="insights-icon-btn insights-toggle-btn"
          aria-pressed={chartsVisible}
          onClick={onToggleCharts}
          title={chartsVisible ? "Hide analytics charts" : "Show analytics charts"}
        >
          <BarChart3 size={14} />
          <span>Charts</span>
        </button>

        <div className="insights-segmented" role="group" aria-label="Show numbers as">
          <button
            type="button"
            aria-pressed={valueMode === "count"}
            title="Show counts"
            onClick={() => onChangeValueMode("count")}
          >
            #
          </button>
          <button
            type="button"
            aria-pressed={valueMode === "percent"}
            title="Show percentages"
            onClick={() => onChangeValueMode("percent")}
          >
            %
          </button>
        </div>

        <ThemePicker
          mode={theme}
          colorTheme={colorTheme}
          onChangeMode={onChangeTheme}
          onChangeColorTheme={onChangeColorTheme}
          shortcutsEnabled={shortcutsEnabled}
          onChangeShortcuts={onChangeShortcuts}
          onShowShortcuts={onShowShortcuts}
        />

        {!IS_DEMO && (
          <div ref={unlockAnchorRef} className="topbar-unlock-anchor">
            <button
              type="button"
              className={`insights-icon-btn insights-toggle-btn${editMode ? " edit-unlocked" : ""}`}
              aria-pressed={editMode}
              aria-expanded={unlockPopoverOpen ? true : undefined}
              aria-label={editMode ? "Lock rules" : "Unlock rules to edit"}
              onClick={onToggleEditMode}
              title={
                editMode
                  ? "Rules unlocked — click to lock"
                  : "Unlock to edit rules directly on the dashboard"
              }
            >
              {editMode ? <LockOpen size={14} /> : <Lock size={14} />}
              <span>{editMode ? "Unlocked" : "Edit"}</span>
            </button>

            {unlockPopoverOpen && (
              <div
                className="scope-popover topbar-unlock-popover"
                role="dialog"
                aria-label="Unlock rule editing"
              >
                <div className="scope-popover-head">
                  <span className="insights-panel-title">Unlock Editing</span>
                  <button
                    type="button"
                    className="insights-icon-btn rule-popover-close"
                    aria-label="Close"
                    onClick={onCloseUnlockPopover}
                  >
                    <X size={12} />
                  </button>
                </div>
                <p className="settings-hint">
                  Enter the admin password to edit rules directly on the dashboard.
                </p>
                <UnlockForm onLogin={onLogin} onDone={onUnlocked} />
              </div>
            )}
          </div>
        )}

        {!IS_DEMO && (
          <button
            type="button"
            className="insights-icon-btn"
            aria-label="Open admin operations"
            onClick={onOpenAdmin}
            title="Admin operations"
          >
            <Shield size={15} color={isAdmin ? "var(--accent)" : undefined} />
            <span>{isAdmin ? "Admin" : "Ops"}</span>
          </button>
        )}
      </div>
    </header>
  );
}
