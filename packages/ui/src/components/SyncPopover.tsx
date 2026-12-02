import { X } from "lucide-react";
import { formatAge } from "../lib/freshness";
import type { ProcessingError, SyncSchedulerStatus, SyncStatus } from "../lib/types";

interface SyncPopoverProps {
  syncStatus: SyncStatus;
  processingErrors?: ProcessingError[];
  scheduler: SyncSchedulerStatus | null;
  nowMs: number;
  version?: string;
  refreshing: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onRefreshData: () => void;
  onOpenAdmin: () => void;
}

function describeTime(iso: string | null | undefined, nowMs: number): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) return "Never";
  return `${formatAge(Math.max(0, nowMs - ms))} (${new Date(ms).toLocaleString()})`;
}

function describeScheduler(scheduler: SyncSchedulerStatus | null, nowMs: number): string {
  if (!scheduler) return "Auto-sync status unavailable";
  if (!scheduler.enabled) return "Auto-sync off";
  const base = `Auto-sync every ${scheduler.interval_minutes} min`;
  const nextMs = scheduler.next_run_at ? Date.parse(scheduler.next_run_at) : NaN;
  if (Number.isNaN(nextMs)) return base;
  const minutes = Math.max(1, Math.ceil((nextMs - nowMs) / 60_000));
  return `${base} · next in ${minutes}m`;
}

export function SyncPopover({
  syncStatus,
  processingErrors = [],
  scheduler,
  nowMs,
  version,
  refreshing,
  isAdmin,
  onClose,
  onRefreshData,
  onOpenAdmin,
}: SyncPopoverProps) {
  const projects = syncStatus.projects ?? [];
  const lastFullSync = syncStatus.last_full_sync_at ?? scheduler?.last_full_sync_at;

  return (
    <div className="scope-popover sync-popover" role="dialog" aria-label="Data freshness">
      <div className="scope-popover-head">
        <span className="insights-panel-title">Data Freshness</span>
        <button
          type="button"
          className="insights-icon-btn rule-popover-close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={12} />
        </button>
      </div>

      <dl className="sync-popover-facts">
        <dt>Last sync</dt>
        <dd>
          {syncStatus.last_sync_at
            ? describeTime(syncStatus.last_sync_at, nowMs)
            : syncStatus.last_sync}
        </dd>
        <dt>Last full check</dt>
        <dd>{describeTime(lastFullSync, nowMs)}</dd>
        <dt>Scheduler</dt>
        <dd>{describeScheduler(scheduler, nowMs)}</dd>
      </dl>

      {projects.length > 0 && (
        <table className="sync-popover-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Issues</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => (
              <tr key={project.project_id}>
                <td>
                  #{project.project_id}
                  {project.last_error && (
                    <div className="sync-popover-error">{project.last_error}</div>
                  )}
                  {processingErrors
                    .filter((error) => error.project_id === project.project_id)
                    .map((error) => (
                      <div key={error.message} className="sync-popover-error">
                        Not shown: {error.message}
                      </div>
                    ))}
                </td>
                <td>{project.issue_count}</td>
                <td>
                  {project.last_updated_at
                    ? formatAge(Math.max(0, nowMs - Date.parse(project.last_updated_at)))
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="sync-popover-actions">
        <button
          type="button"
          className="insights-btn-secondary"
          disabled={refreshing}
          onClick={onRefreshData}
        >
          Reload data
        </button>
        {isAdmin && (
          <button
            type="button"
            className="insights-btn-secondary"
            onClick={() => {
              onClose();
              onOpenAdmin();
            }}
          >
            Admin operations
          </button>
        )}
      </div>

      {version && <div className="sync-popover-version">v{version}</div>}
    </div>
  );
}
