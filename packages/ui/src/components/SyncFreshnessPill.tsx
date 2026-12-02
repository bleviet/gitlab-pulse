import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { fetchSyncSchedulerStatus, getTransport } from "../lib/api";
import { freshnessOf } from "../lib/freshness";
import type { ProcessingError, SyncSchedulerStatus, SyncStatus } from "../lib/types";
import { SyncPopover } from "./SyncPopover";

const POLL_INTERVAL_MS = 30_000;

interface SyncFreshnessPillProps {
  syncStatus: SyncStatus;
  processingErrors?: ProcessingError[];
  version?: string;
  refreshing: boolean;
  isAdmin: boolean;
  onRefreshData: () => void;
  onOpenAdmin: () => void;
}

export function SyncFreshnessPill({
  syncStatus,
  processingErrors,
  version,
  refreshing,
  isAdmin,
  onRefreshData,
  onOpenAdmin,
}: SyncFreshnessPillProps) {
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scheduler, setScheduler] = useState<SyncSchedulerStatus | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const wasRunningRef = useRef(false);
  const onRefreshDataRef = useRef(onRefreshData);
  onRefreshDataRef.current = onRefreshData;

  useEffect(() => {
    let cancelled = false;
    const poll = async (finished = false) => {
      setNowMs(Date.now());
      try {
        const status = await fetchSyncSchedulerStatus();
        if (cancelled) return;
        const running = status.running && !finished;
        if (wasRunningRef.current && !running) onRefreshDataRef.current();
        wasRunningRef.current = running;
        setScheduler({ ...status, running });
      } catch {
        // keep the last known scheduler status
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    // A host pushes sync events, so the pill need not wait for the next poll.
    const unsubscribe = getTransport().subscribeHostEvents?.((event) => {
      if (event.type !== "sync") return;
      if (event.state === "started") {
        wasRunningRef.current = true;
        setScheduler((prev) => (prev ? { ...prev, running: true } : prev));
      } else if (event.state === "completed" || event.state === "failed") {
        // The host reloads the data on completion itself; skip the poll's running -> idle reload.
        // It emits the event before the scheduler clears its running flag, so do not trust that flag here.
        wasRunningRef.current = false;
        void poll(true);
      }
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const { tone, label } = freshnessOf(syncStatus, nowMs, scheduler?.running ?? false);

  return (
    <div ref={anchorRef} className="sync-pill-anchor">
      <button
        type="button"
        className="insights-icon-btn sync-pill"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Data freshness: ${label}`}
        title="Data freshness and sync details"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`scope-status-dot ${tone}`} aria-hidden="true" />
        <span>{label}</span>
        {(tone === "syncing" || refreshing) && (
          <RefreshCw size={12} className="insights-spin" aria-hidden="true" />
        )}
      </button>

      {open && (
        <SyncPopover
          syncStatus={syncStatus}
          processingErrors={processingErrors}
          scheduler={scheduler}
          nowMs={nowMs}
          version={version}
          refreshing={refreshing}
          isAdmin={isAdmin}
          onClose={() => setOpen(false)}
          onRefreshData={onRefreshData}
          onOpenAdmin={onOpenAdmin}
        />
      )}
    </div>
  );
}
