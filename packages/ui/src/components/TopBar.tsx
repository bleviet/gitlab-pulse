import { useEffect, useRef, type ReactNode } from "react";
import { BarChart3, Lock, LockOpen, Plus, Shield, X } from "lucide-react";
import { IS_DEMO } from "../lib/api";
import { assetUrl } from "../lib/assetUrl";
import { useHeightVar } from "../lib/useHeightVar";
import type { PulseHost } from "../lib/host";
import type { UiThemeId } from "../lib/uiThemes";
import type { ProcessingError, SyncStatus, ThemeMode, ValueMode } from "../lib/types";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { SyncFreshnessPill } from "./SyncFreshnessPill";
import { ThemePicker } from "./ThemePicker";
import { UnlockForm } from "./settings/UnlockForm";

interface TopBarProps {
  chartsVisible: boolean;
  theme: ThemeMode;
  colorTheme: UiThemeId;
  valueMode: ValueMode;
  isAdmin: boolean;
  editMode: boolean;
  unlockPopoverOpen: boolean;
  scopeBar?: ReactNode;
  host?: PulseHost | null;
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
  shortcutsEnabled?: boolean;
  onChangeShortcuts?: (enabled: boolean) => void;
  onShowShortcuts?: () => void;
  onToggleEditMode: () => void;
  onCloseUnlockPopover: () => void;
  onLogin: (password: string) => Promise<void>;
  onUnlocked: () => void;
  onProfileSwitched?: () => void;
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
  shortcutsEnabled,
  onChangeShortcuts,
  onShowShortcuts,
  onToggleEditMode,
  onCloseUnlockPopover,
  onLogin,
  onUnlocked,
  onProfileSwitched,
}: TopBarProps) {
  const unlockAnchorRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);

  // The bar wraps to several rows on narrow windows; the issue drawer starts below
  // whatever height it actually has.
  useHeightVar(barRef, "--topbar-height");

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
    <header ref={barRef} className="pulse-topbar">
      <div className="pulse-topbar-left">
        <div className="pulse-brand">
          <img
            src={assetUrl("static/logo.svg")}
            alt=""
            width={28}
            height={28}
            style={{ borderRadius: "7px", display: "block" }}
          />
          <span className="pulse-brand-title">
            <span className="pulse-brand-accent">GitLab</span>Pulse
          </span>
        </div>
        {host && <ProfileSwitcher host={host} onSwitched={() => onProfileSwitched?.()} />}
      </div>

      {scopeBar && <div className="pulse-topbar-center">{scopeBar}</div>}

      <div className="pulse-topbar-right">
        {IS_DEMO && (
          <a
            className="pulse-icon-btn"
            href="https://github.com/bleviet/gitlab-pulse#quick-start-synthetic-demo"
            target="_blank"
            rel="noopener noreferrer"
            title="Run GitLab Pulse locally with synthetic data"
          >
            Demo · synthetic data
          </a>
        )}

        {!IS_DEMO && (
          <button
            type="button"
            className="pulse-icon-btn"
            onClick={onNewIssue}
            title="Create an issue in GitLab"
          >
            <Plus size={14} aria-hidden="true" />
            <span>New issue</span>
          </button>
        )}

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

        <button
          type="button"
          className="pulse-icon-btn pulse-toggle-btn"
          aria-pressed={chartsVisible}
          onClick={onToggleCharts}
          title={chartsVisible ? "Hide analytics charts" : "Show analytics charts"}
        >
          <BarChart3 size={14} />
          <span>Charts</span>
        </button>

        <div className="pulse-segmented" role="group" aria-label="Show numbers as">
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
              className={`pulse-icon-btn pulse-toggle-btn${editMode ? " edit-unlocked" : ""}`}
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
                  <span className="pulse-panel-title">Unlock Editing</span>
                  <button
                    type="button"
                    className="pulse-icon-btn rule-popover-close"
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
            className="pulse-icon-btn"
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
