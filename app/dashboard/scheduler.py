"""Optional in-app scheduler that runs the collector and processor periodically."""

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta

from app.dashboard.admin import run_pipeline_step
from app.dashboard.data_loader import read_sync_state
from app.dashboard.schemas import AdminJobResponse, SyncSchedulerStatus
from app.dashboard.service import DashboardService

logger = logging.getLogger(__name__)

SYNC_INTERVAL_ENV = "SYNC_INTERVAL_MINUTES"
FULL_SYNC_INTERVAL_ENV = "FULL_SYNC_INTERVAL_HOURS"
_DEFAULT_FULL_SYNC_HOURS = 24.0
_STDERR_TAIL_CHARS = 500

StepRunner = Callable[
    [str, str, DashboardService, Sequence[str]], Awaitable[AdminJobResponse]
]


def _utc_now() -> datetime:
    return datetime.now(UTC)


class SyncScheduler:
    """Run the collector, then the processor, on a fixed delay between runs."""

    def __init__(
        self,
        service: DashboardService,
        interval_seconds: float,
        full_sync_interval_seconds: float | None,
        last_full_sync: Callable[[], datetime | None] = lambda: None,
        runner: StepRunner = run_pipeline_step,
        clock: Callable[[], datetime] = _utc_now,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        """Create a scheduler.

        Args:
            service: Dashboard service passed to each pipeline step
            interval_seconds: Delay between the end of one run and the next
            full_sync_interval_seconds: Minimum time between full syncs, or None
                to run a full sync only when none has been recorded
            last_full_sync: Returns the persisted time of the last full sync,
                or None if there has been none
            runner: Pipeline step runner; the default shares the admin pipeline lock
            clock: Source of the current tz-aware UTC time
            sleep: Awaitable sleep function
        """
        self._service = service
        self._interval = interval_seconds
        self._full_interval = full_sync_interval_seconds
        self._last_full_sync = last_full_sync
        self._runner = runner
        self._clock = clock
        self._sleep = sleep
        self._running = False
        self._last_started_at: datetime | None = None
        self._last_finished_at: datetime | None = None
        self._last_success: bool | None = None
        self._next_run_at: datetime | None = None

    def status(self) -> SyncSchedulerStatus:
        """Return the current scheduler state."""
        return SyncSchedulerStatus(
            enabled=True,
            interval_minutes=self._interval / 60,
            full_sync_interval_hours=(
                None if self._full_interval is None else self._full_interval / 3600
            ),
            running=self._running,
            last_started_at=self._last_started_at,
            last_finished_at=self._last_finished_at,
            last_success=self._last_success,
            last_full_sync_at=self._last_full_sync(),
            next_run_at=self._next_run_at,
        )

    async def _run_step(
        self, script_path: str, step: str, args: Sequence[str] = ()
    ) -> bool:
        job = await self._runner(script_path, step, self._service, args)
        if not job.success:
            logger.error(
                "Scheduled %s failed (returncode %s): %s",
                step,
                job.returncode,
                job.stderr[-_STDERR_TAIL_CHARS:],
            )
        return job.success

    async def run_once(self, full_sync: bool) -> None:
        """Run the collector and, if it succeeded, the processor.

        Step failures are logged and recorded in the status, not raised.

        Args:
            full_sync: Pass ``--full-sync`` to the collector
        """
        self._running = True
        self._next_run_at = None
        self._last_started_at = self._clock()
        success = False
        try:
            success = await self._run_step(
                "app/collector/orchestrator.py",
                "Collector (L1)",
                ["--full-sync"] if full_sync else [],
            ) and await self._run_step("app/processor/main.py", "Processor (L2)")
        finally:
            self._running = False
            self._last_finished_at = self._clock()
            self._last_success = success

    def _next_is_full(self) -> bool:
        last_full_sync = self._last_full_sync()
        if last_full_sync is None:
            return True
        if self._full_interval is None:
            return False
        elapsed = self._clock() - last_full_sync
        return elapsed >= timedelta(seconds=self._full_interval)

    async def run_forever(self) -> None:
        """Run the pipeline repeatedly until cancelled.

        The first run is full only when no full sync was recorded or the
        full-sync interval has elapsed since the recorded one. Later runs are
        full once that interval has elapsed again. The interval is slept after
        each run finishes, so runs never overlap.
        """
        while True:
            try:
                await self.run_once(full_sync=self._next_is_full())
            except Exception:
                logger.exception("Scheduled sync run failed unexpectedly")
            self._next_run_at = self._clock() + timedelta(seconds=self._interval)
            await self._sleep(self._interval)


def _read_float_env(name: str, default: float | None) -> float | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number, got {raw!r}.") from exc


def scheduler_from_env(service: DashboardService) -> SyncScheduler | None:
    """Build a scheduler from environment variables.

    ``SYNC_INTERVAL_MINUTES`` enables the scheduler; unset, empty, or a value of
    zero or less disables it. ``FULL_SYNC_INTERVAL_HOURS`` defaults to 24; a
    value of zero or less disables periodic full syncs.

    Args:
        service: Dashboard service the scheduler runs pipeline steps for

    Returns:
        The scheduler, or None when it is disabled

    Raises:
        ValueError: If either variable is set to a non-numeric value
    """
    minutes = _read_float_env(SYNC_INTERVAL_ENV, None)
    full_hours = _read_float_env(FULL_SYNC_INTERVAL_ENV, _DEFAULT_FULL_SYNC_HOURS)
    if minutes is None or minutes <= 0:
        return None
    state_path = service.state_path

    def last_full_sync() -> datetime | None:
        state = read_sync_state(state_path)
        return state.last_full_sync_at if state is not None else None

    return SyncScheduler(
        service,
        interval_seconds=minutes * 60,
        full_sync_interval_seconds=(
            full_hours * 3600 if full_hours is not None and full_hours > 0 else None
        ),
        last_full_sync=last_full_sync,
    )
