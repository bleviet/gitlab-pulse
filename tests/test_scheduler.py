"""Tests for the in-app periodic sync scheduler."""

import asyncio
import json
import logging
import threading
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.dashboard.scheduler import SyncScheduler, scheduler_from_env
from app.dashboard.schemas import AdminJobResponse
from app.dashboard.server import create_app
from app.dashboard.service import DashboardService

COLLECTOR = "app/collector/orchestrator.py"
PROCESSOR = "app/processor/main.py"
START = datetime(2025, 1, 1, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SYNC_INTERVAL_MINUTES", raising=False)
    monkeypatch.delenv("FULL_SYNC_INTERVAL_HOURS", raising=False)


@pytest.fixture
def service(tmp_path: Path) -> DashboardService:
    return DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state" / "sync_state.json",
        rules_path=tmp_path / "rules",
    )


class _FullSyncStore:
    """Stands in for the collector persisting ``last_full_sync_at``."""

    def __init__(self, clock: "_Clock") -> None:
        self._clock = clock
        self.value: datetime | None = None

    def __call__(self) -> datetime | None:
        return self.value

    def record(self) -> None:
        self.value = self._clock()


class _Runner:
    def __init__(
        self,
        failing: frozenset[str] = frozenset(),
        store: _FullSyncStore | None = None,
    ) -> None:
        self.calls: list[tuple[str, tuple[str, ...]]] = []
        self.failing = failing
        self.store = store

    async def __call__(
        self,
        script_path: str,
        step: str,
        service: DashboardService,
        args: Sequence[str] = (),
    ) -> AdminJobResponse:
        self.calls.append((script_path, tuple(args)))
        ok = script_path not in self.failing
        if ok and self.store is not None and "--full-sync" in args:
            self.store.record()
        return AdminJobResponse(
            step=step,
            returncode=0 if ok else 1,
            stdout="",
            stderr="" if ok else "boom: something broke",
            success=ok,
        )


class _Clock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> datetime:
        return self.now


def _scheduler(
    service: DashboardService,
    runner: _Runner,
    clock: _Clock | None = None,
    full_seconds: float | None = 3600,
) -> SyncScheduler:
    return SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=full_seconds,
        last_full_sync=runner.store or (lambda: None),
        runner=runner,
        clock=clock or _Clock(),
    )


def test_run_once_runs_collector_then_processor(service: DashboardService) -> None:
    runner = _Runner()
    scheduler = _scheduler(service, runner)

    asyncio.run(scheduler.run_once(full_sync=False))
    asyncio.run(scheduler.run_once(full_sync=True))

    assert runner.calls == [
        (COLLECTOR, ()),
        (PROCESSOR, ()),
        (COLLECTOR, ("--full-sync",)),
        (PROCESSOR, ()),
    ]
    assert scheduler.status().last_success is True


def test_processor_skipped_when_collector_fails(
    service: DashboardService, caplog: pytest.LogCaptureFixture
) -> None:
    runner = _Runner(failing=frozenset({COLLECTOR}))
    scheduler = _scheduler(service, runner)

    with caplog.at_level(logging.ERROR):
        asyncio.run(scheduler.run_once(full_sync=True))

    assert runner.calls == [(COLLECTOR, ("--full-sync",))]
    status = scheduler.status()
    assert status.last_success is False
    assert status.last_full_sync_at is None
    assert status.running is False
    assert "boom: something broke" in caplog.text


def test_run_forever_alternates_full_and_incremental(
    service: DashboardService,
) -> None:
    clock = _Clock()
    store = _FullSyncStore(clock)
    runner = _Runner(store=store)
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        clock.now += timedelta(seconds=1800)
        if len(sleeps) == 4:
            raise asyncio.CancelledError

    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=3600,
        last_full_sync=store,
        runner=runner,
        clock=clock,
        sleep=fake_sleep,
    )

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(scheduler.run_forever())

    collector_args = [args for path, args in runner.calls if path == COLLECTOR]
    assert collector_args == [("--full-sync",), (), ("--full-sync",), ()]
    assert sleeps == [60, 60, 60, 60]


def test_run_forever_survives_unexpected_exception(
    service: DashboardService, caplog: pytest.LogCaptureFixture
) -> None:
    calls = 0

    async def flaky(
        script_path: str,
        step: str,
        service: DashboardService,
        args: Sequence[str] = (),
    ) -> AdminJobResponse:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("unexpected")
        return AdminJobResponse(
            step=step, returncode=0, stdout="", stderr="", success=True
        )

    sleeps = 0

    async def fake_sleep(seconds: float) -> None:
        nonlocal sleeps
        sleeps += 1
        if sleeps == 2:
            raise asyncio.CancelledError

    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=None,
        runner=flaky,
        sleep=fake_sleep,
    )

    with caplog.at_level(logging.ERROR), pytest.raises(asyncio.CancelledError):
        asyncio.run(scheduler.run_forever())

    assert "failed unexpectedly" in caplog.text
    assert calls == 3
    assert scheduler.status().last_success is True


def test_full_sync_disabled_runs_full_only_first(service: DashboardService) -> None:
    clock = _Clock()
    store = _FullSyncStore(clock)
    runner = _Runner(store=store)
    sleeps = 0

    async def fake_sleep(seconds: float) -> None:
        nonlocal sleeps
        sleeps += 1
        clock.now += timedelta(days=30)
        if sleeps == 3:
            raise asyncio.CancelledError

    scheduler = SyncScheduler(
        service,
        60,
        None,
        last_full_sync=store,
        runner=runner,
        clock=clock,
        sleep=fake_sleep,
    )
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(scheduler.run_forever())

    collector_args = [args for path, args in runner.calls if path == COLLECTOR]
    assert collector_args == [("--full-sync",), (), ()]


def test_recent_persisted_full_sync_starts_incremental(
    service: DashboardService,
) -> None:
    runner = _Runner()
    clock = _Clock()
    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=3600,
        last_full_sync=lambda: START - timedelta(minutes=10),
        runner=runner,
        clock=clock,
    )

    assert scheduler._next_is_full() is False


def test_missing_persisted_full_sync_starts_full(service: DashboardService) -> None:
    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=3600,
        last_full_sync=lambda: None,
        runner=_Runner(),
        clock=_Clock(),
    )

    assert scheduler._next_is_full() is True


def test_elapsed_persisted_full_sync_starts_full(service: DashboardService) -> None:
    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=3600,
        last_full_sync=lambda: START - timedelta(hours=2),
        runner=_Runner(),
        clock=_Clock(),
    )

    assert scheduler._next_is_full() is True


def test_status_reports_persisted_full_sync(service: DashboardService) -> None:
    recorded = START - timedelta(minutes=10)
    scheduler = SyncScheduler(
        service,
        interval_seconds=60,
        full_sync_interval_seconds=3600,
        last_full_sync=lambda: recorded,
        runner=_Runner(),
        clock=_Clock(),
    )

    assert scheduler.status().last_full_sync_at == recorded


def test_env_scheduler_reads_full_sync_from_state_file(
    service: DashboardService, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "5")
    state_file = tmp_path / "state" / "sync_state.json"
    state_file.parent.mkdir(parents=True)
    state_file.write_text(
        json.dumps({"last_full_sync_at": "2025-01-01T00:00:00Z"}), encoding="utf-8"
    )

    scheduler = scheduler_from_env(service)

    assert scheduler is not None
    assert scheduler.status().last_full_sync_at == START


def test_env_disabled_by_default(
    service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert scheduler_from_env(service) is None
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "")
    assert scheduler_from_env(service) is None
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "0")
    assert scheduler_from_env(service) is None
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "-5")
    assert scheduler_from_env(service) is None


def test_env_enabled_with_defaults_and_overrides(
    service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "15")
    scheduler = scheduler_from_env(service)
    assert scheduler is not None
    status = scheduler.status()
    assert status.enabled is True
    assert status.interval_minutes == 15
    assert status.full_sync_interval_hours == 24

    monkeypatch.setenv("FULL_SYNC_INTERVAL_HOURS", "6")
    scheduler = scheduler_from_env(service)
    assert scheduler is not None
    assert scheduler.status().full_sync_interval_hours == 6

    monkeypatch.setenv("FULL_SYNC_INTERVAL_HOURS", "0")
    scheduler = scheduler_from_env(service)
    assert scheduler is not None
    assert scheduler.status().full_sync_interval_hours is None


@pytest.mark.parametrize(
    "name", ["SYNC_INTERVAL_MINUTES", "FULL_SYNC_INTERVAL_HOURS"]
)
def test_env_rejects_non_numeric(
    service: DashboardService, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    monkeypatch.setenv("SYNC_INTERVAL_MINUTES", "10")
    monkeypatch.setenv(name, "often")
    with pytest.raises(ValueError, match=name):
        scheduler_from_env(service)


def test_status_endpoint_disabled(service: DashboardService, tmp_path: Path) -> None:
    client = TestClient(create_app(service=service, frontend_dist=tmp_path / "none"))
    res = client.get("/api/sync/status")
    assert res.status_code == 200
    body = res.json()
    assert body["enabled"] is False
    assert body["running"] is False
    assert body["next_run_at"] is None


def test_status_endpoint_enabled(service: DashboardService, tmp_path: Path) -> None:
    clock = _Clock()
    runner = _Runner(store=_FullSyncStore(clock))
    scheduler = _scheduler(service, runner, clock)
    asyncio.run(scheduler.run_once(full_sync=True))
    client = TestClient(
        create_app(
            service=service, frontend_dist=tmp_path / "none", scheduler=scheduler
        )
    )

    body = client.get("/api/sync/status").json()

    assert body["enabled"] is True
    assert body["interval_minutes"] == 1
    assert body["full_sync_interval_hours"] == 1
    assert body["last_success"] is True
    assert body["last_full_sync_at"].startswith("2025-01-01T00:00:00")
    assert body["running"] is False


def test_lifespan_starts_and_cancels_scheduler_task(
    service: DashboardService, tmp_path: Path
) -> None:
    started = threading.Event()
    cancelled = threading.Event()

    class _Blocking(SyncScheduler):
        async def run_forever(self) -> None:
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise

    scheduler = _Blocking(service, 60, None, runner=_Runner())
    app = create_app(
        service=service, frontend_dist=tmp_path / "none", scheduler=scheduler
    )

    with TestClient(app):
        assert started.wait(timeout=5)
        assert not cancelled.is_set()

    assert cancelled.is_set()


def test_lifespan_without_scheduler_starts_nothing(
    service: DashboardService, tmp_path: Path
) -> None:
    app = create_app(service=service, frontend_dist=tmp_path / "none")
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
