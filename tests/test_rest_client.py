"""Tests for the Layer 1 REST client."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.collector.rest_client import RestClient


class _StubIssues:
    def __init__(self) -> None:
        self.params: dict[str, Any] = {}

    def list(self, **params: Any) -> list[Any]:
        self.params = params
        return []


class _StubProject:
    def __init__(self, issues: _StubIssues) -> None:
        self.issues = issues


class _StubProjects:
    def __init__(self, issues: _StubIssues) -> None:
        self._issues = issues

    def get(self, project_id: int) -> _StubProject:
        return _StubProject(self._issues)


class _StubGitlab:
    def __init__(self, issues: _StubIssues) -> None:
        self.projects = _StubProjects(issues)


def test_fetch_issues_passes_cursor_unchanged(tmp_path: Path) -> None:
    """GitLab's updated_after is inclusive, so a same-second issue is fetched."""
    client = RestClient(private_token="test-token", raw_data_path=tmp_path)
    issues = _StubIssues()
    client.gl = _StubGitlab(issues)  # type: ignore[assignment]
    cursor = datetime(2026, 11, 1, 12, 0, 0, tzinfo=UTC)

    client.fetch_issues(project_id=7, updated_after=cursor, persist_raw=False)

    assert issues.params["updated_after"] == cursor.isoformat()
