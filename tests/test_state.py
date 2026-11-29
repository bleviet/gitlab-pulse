"""Tests for the collector sync state manager."""

import json
from datetime import UTC, datetime
from pathlib import Path

from app.collector.state import StateManager

CURSOR = datetime(2026, 11, 1, 12, 0, 0, tzinfo=UTC)


def _manager(tmp_path: Path) -> StateManager:
    return StateManager(state_path=tmp_path / "state" / "sync_state.json")


def test_record_full_sync_round_trips_through_file(tmp_path: Path) -> None:
    at = datetime(2026, 11, 2, 8, 30, tzinfo=UTC)

    _manager(tmp_path).record_full_sync(at)

    assert _manager(tmp_path).state.last_full_sync_at == at


def test_naive_datetimes_load_as_utc(tmp_path: Path) -> None:
    state_file = tmp_path / "state" / "sync_state.json"
    state_file.parent.mkdir(parents=True)
    state_file.write_text(
        json.dumps(
            {
                "projects": {
                    "7": {
                        "project_id": 7,
                        "last_updated_at": "2026-11-01T12:00:00",
                        "last_sync_at": "2026-11-01T12:05:00.123456",
                        "issue_count": 3,
                    }
                },
                "last_full_sync_at": "2026-11-01T06:00:00",
            }
        ),
        encoding="utf-8",
    )

    state = StateManager(state_path=state_file).state

    assert state.last_full_sync_at == datetime(2026, 11, 1, 6, tzinfo=UTC)
    project = state.projects[7]
    assert project.last_updated_at == CURSOR
    assert project.last_sync_at is not None
    assert project.last_sync_at.tzinfo is not None
    assert project.last_sync_at.utcoffset() == CURSOR.utcoffset()


def test_update_project_stamps_utc_sync_time(tmp_path: Path) -> None:
    manager = _manager(tmp_path)

    manager.update_project(7, CURSOR, 3)

    last_sync_at = manager.state.projects[7].last_sync_at
    assert last_sync_at is not None
    assert last_sync_at.utcoffset() == CURSOR.utcoffset()


def test_record_project_error_keeps_cursor(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    manager.update_project(7, CURSOR, 3)

    manager.record_project_error(7, "403 Forbidden")

    project = _manager(tmp_path).state.projects[7]
    assert project.last_error == "403 Forbidden"
    assert project.last_updated_at == CURSOR
    assert project.issue_count == 3
    assert project.last_sync_at is not None


def test_record_project_error_creates_missing_project(tmp_path: Path) -> None:
    manager = _manager(tmp_path)

    manager.record_project_error(9, "boom")

    project = _manager(tmp_path).state.projects[9]
    assert project.last_error == "boom"
    assert project.last_updated_at is None
    assert manager.get_last_updated(9) is None


def test_update_project_clears_last_error(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    manager.record_project_error(7, "boom")

    manager.update_project(7, CURSOR, 3)

    assert _manager(tmp_path).state.projects[7].last_error is None


def test_get_tracked_projects_excludes_never_synced(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    manager.update_project(7, CURSOR, 3)
    manager.record_project_error(9, "boom")

    assert manager.get_tracked_projects() == [7]
