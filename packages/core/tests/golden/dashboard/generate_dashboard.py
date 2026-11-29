"""Generate golden fixtures for the dashboard payload builder.

Run from the repository root:

    uv run python packages/core/tests/golden/dashboard/generate_dashboard.py

Each fixture holds synthetic multi-project RawIssue and RawLabel dicts, rule
YAML texts, a frozen "now", an optional sync state, and the
``DashboardPayload`` the real ``Processor`` + ``DashboardService`` produce for
them. ``parity.test.ts`` feeds the same inputs to ``buildDashboardPayload``.

The pipeline is the production one: issues and labels are written as the
collector's per-project Parquet files, ``Processor.process_all`` writes
``issues_valid.parquet``, and ``DashboardService`` builds the payload. Only
the clock (``datetime.now`` in the enricher and the service) and the package
version are fixed. Nothing is read from ``data/``.
"""

from __future__ import annotations

import json
import logging
import math
import re
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pandas as pd

from app.dashboard.service import DashboardService
from app.processor.main import Processor
from app.shared.schemas import RawIssue, RawLabel

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures"

NOW = datetime(2025, 3, 1, 12, 0, 0, tzinfo=UTC)
NOW_ISO = "2025-03-01T12:00:00.000Z"
VERSION = "9.9.9-test"


class FrozenEnricherDatetime(datetime):
    """``datetime`` whose naive ``now()`` returns the fixed reference time."""

    @classmethod
    def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
        return datetime(2025, 3, 1, 12, 0, 0)


class FrozenServiceDatetime(datetime):
    """``datetime`` whose ``now(UTC)`` returns the fixed reference time."""

    @classmethod
    def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
        return NOW


def ago(days: float = 0, hours: float = 0) -> str:
    """ISO timestamp (UTC, ``Z``) the given time before NOW."""
    return (NOW - timedelta(days=days, hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def issue(id: int, **overrides: Any) -> dict[str, Any]:
    """A RawIssue dict with defaults; ``overrides`` replace fields."""
    base: dict[str, Any] = {
        "id": id,
        "iid": id % 1000,
        "project_id": 101,
        "title": f"Issue {id}",
        "state": "opened",
        "created_at": ago(60),
        "updated_at": ago(5),
        "closed_at": None,
        "labels": [],
        "description": None,
        "work_item_type": "ISSUE",
        "parent_id": None,
        "child_ids": [],
        "web_url": f"https://gitlab.example.com/g/p/-/issues/{id}",
        "assignee": "dev",
        "milestone": None,
        "milestone_id": None,
        "milestone_due_date": None,
        "milestone_start_date": None,
    }
    base.update(overrides)
    return base


def closed(id: int, **overrides: Any) -> dict[str, Any]:
    """A closed issue created 60 days ago and closed 10 days ago."""
    fields: dict[str, Any] = {
        "state": "closed",
        "closed_at": ago(10),
        "updated_at": ago(10),
    }
    fields.update(overrides)
    return issue(id, **fields)


def label(id: int, project_id: int, name: str, color: str, text_color: str | None) -> dict[str, Any]:
    return {
        "id": id,
        "name": name,
        "color": color,
        "description": None,
        "project_id": project_id,
        "text_color": text_color,
    }


# --- normalization ---------------------------------------------------------


def clean(value: Any) -> Any:
    """Replace NaN floats by None so the fixture is strict JSON."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, float) and math.isnan(value):
        return None
    return value


# --- running the Python pipeline -------------------------------------------


def write_issues(processed: Path, issues: list[dict[str, Any]]) -> None:
    """Write ``issues_<project_id>.parquet`` files as the collector persists them."""
    by_project: dict[int, list[dict[str, Any]]] = {}
    for item in issues:
        by_project.setdefault(item["project_id"], []).append(item)
    for project_id, project_issues in by_project.items():
        df = pd.DataFrame([RawIssue.model_validate(i).model_dump() for i in project_issues])
        for col in ["created_at", "updated_at", "closed_at",
                    "milestone_due_date", "milestone_start_date"]:
            df[col] = pd.to_datetime(df[col], utc=True)
        df.to_parquet(processed / f"issues_{project_id}.parquet", engine="pyarrow")


def write_labels(processed: Path, labels: list[dict[str, Any]]) -> None:
    """Write ``labels_<project_id>.parquet`` files."""
    by_project: dict[int, list[dict[str, Any]]] = {}
    for item in labels:
        by_project.setdefault(item["project_id"], []).append(item)
    for project_id, project_labels in by_project.items():
        df = pd.DataFrame([RawLabel.model_validate(i).model_dump() for i in project_labels])
        df.to_parquet(processed / f"labels_{project_id}.parquet", engine="pyarrow")


class FailureLog(logging.Handler):
    """Collects the project ids the processor reports as failed."""

    def __init__(self) -> None:
        super().__init__()
        self.project_ids: list[int] = []

    def emit(self, record: logging.LogRecord) -> None:
        match = re.match(r"Failed to process project (\d+):", record.getMessage())
        if match:
            self.project_ids.append(int(match.group(1)))


def python_fixture(
    name: str,
    rules: list[dict[str, str]],
    issues: list[dict[str, Any]],
    labels: list[dict[str, Any]],
    sync_state: dict[str, Any] | None,
) -> dict[str, Any]:
    """Run Processor + DashboardService on the inputs and capture the payload."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        processed = root / "processed"
        rules_dir = root / "rules"
        state_file = root / "state" / "sync_state.json"
        processed.mkdir()
        rules_dir.mkdir()
        state_file.parent.mkdir()
        for rule_file in rules:
            (rules_dir / rule_file["name"]).write_text(rule_file["text"], encoding="utf-8")
        if sync_state is not None:
            state_file.write_text(json.dumps(sync_state), encoding="utf-8")
        write_issues(processed, issues)
        write_labels(processed, labels)

        failures = FailureLog()
        logger = logging.getLogger("app.processor.main")
        logger.addHandler(failures)
        try:
            with patch("app.processor.enricher.datetime", FrozenEnricherDatetime):
                Processor(data_path=root, rules_path=rules_dir).process_all()
        finally:
            logger.removeHandler(failures)

        service = DashboardService(
            analytics_path=root / "analytics",
            processed_path=processed,
            state_path=state_file,
            rules_path=rules_dir,
        )
        with (
            patch("app.dashboard.service.datetime", FrozenServiceDatetime),
            patch("app.dashboard.service._app_version", lambda: VERSION),
        ):
            payload = service.get_dashboard_payload()

    return {
        "name": name,
        "now": NOW_ISO,
        "version": VERSION,
        "rules": rules,
        "issues": issues,
        "labels": labels,
        "sync_state": sync_state,
        "expected_failed_projects": sorted(failures.project_ids),
        "expected_payload": clean(payload.model_dump(mode="json")),
    }


# --- rules -----------------------------------------------------------------

RULE_GLOBAL = """
project_ids: []
team: default
classification:
  type:
    Bug:
      labels: ["type::bug"]
      title: ["contains:crash", "regex:(?i)\\\\bfix\\\\b"]
    Feature:
      labels: ["type::feature"]
    Task:
      labels: ["type::task"]
    Epic:
      labels: ["type::epic"]
  impact:
    Critical:
      labels: ["impact::critical"]
    High:
      labels: ["impact::high"]
  priority:
    P1:
      labels: ["priority::1"]
    P2:
      labels: ["priority::2"]
    P3:
      labels: ["priority::3"]
contexts:
  rules:
    - name: ProjectA
      labels: ["contains:project::A"]
    - name: ProjectB
      labels: ["contains:project::B"]
workflow:
  stages:
    - name: Design
      labels: ["workflow::design"]
      type: active
      description: Global design stage
    - name: Review
      labels: ["workflow::review"]
      type: waiting
      description: Peer review
    - name: Shipped
      labels: ["workflow::shipped"]
      type: completed
colors:
  primary: "#123456"
  weird: 12
  global:
    Bug: "#aa0000"
    not_a_color: 7
  Light:
    P1: "#cc0044"
    task: "#112233"
  dark:
    p1: "#ff0055"
    epic: "#445566"
"""

RULE_ALPHA = """
project_ids: [101]
team: alpha
classification:
  type:
    Bug:
      labels: ["type::bug"]
      title: ["contains:crash"]
    Feature:
      labels: ["type::feature"]
  impact:
    High:
      labels: ["impact::high"]
  priority:
    Urgent:
      labels: ["priority::urgent"]
    Normal:
      labels: ["priority::normal"]
contexts:
  require_assignment: true
  rules:
    - name: Web
      labels: ["exact:area::web"]
    - name: Api
      labels: ["contains:area::api"]
      title: ["contains:endpoint"]
workflow:
  stages:
    - name: Design
      labels: ["stage::design"]
      type: active
      description: Alpha design stage
    - name: QA
      labels: ["stage::qa"]
      type: waiting
      description: QA queue
validation:
  stale_threshold_days: 14
colors:
  global:
    bug: "#000001"
"""

RULE_BETA_LEGACY = """
project_ids: [202, 203]
team: beta
label_mappings:
  type:
    "kind::defect": Bug
    "kind::story": Feature
  severity:
    "sev::1": Critical
    "sev::2": High
  priority:
    "prio::1": P1
title_patterns:
  type:
    Bug: [crash]
"""

RULE_FAILING = """
project_ids: [404]
team: failing
classification:
  priority:
    P1:
      labels: ["p1"]
validation:
  required_labels:
    Bug: ["contains:x"]
"""

RULE_DEFAULT_TEAM_SCOPED = """
project_ids: [202]
team: default
classification:
  type:
    Bug:
      labels: ["kind::defect"]
workflow:
  stages:
    - name: Triage
      labels: ["triage"]
      type: waiting
colors:
  global:
    bug: "#abcdef"
"""

RULE_PLATFORM_GLOBAL = """
project_ids: []
team: Platform
classification:
  priority:
    High:
      labels: ["prio::high"]
workflow:
  stages:
    - name: First
      labels: ["first"]
colors:
  global:
    bug: "#222222"
"""

RULE_BROKEN = """
team: broken
classification:
  type:
    Bug: not-a-mapping
"""

RULE_FINDINGS = """
project_ids: [505]
team: findings
classification:
  type:
    Bug:
      labels: ["type::bug"]
    Task:
      labels: ["type::task"]
contexts:
  require_assignment: true
  rules:
    - name: Web
      labels: ["exact:area::web"]
    - name: Api
      labels: ["exact:area::api"]
validation:
  max_cycle_time_days: 30
  required_labels:
    Bug: ["contains:impact::"]
  required_fields:
    Bug: [milestone, assignee]
"""

STATE_FULL: dict[str, Any] = {
    "projects": {
        "202": {
            "project_id": 202,
            "last_updated_at": "2025-02-28T09:00:00Z",
            "last_sync_at": "2025-02-28T12:00:00Z",
            "issue_count": 4,
            "last_error": "403 Forbidden",
        },
        "101": {
            "project_id": 101,
            "last_updated_at": "2025-03-01T09:00:00",
            "last_sync_at": "2025-03-01T11:30:00",
            "issue_count": 7,
        },
        "303": {"project_id": 303},
    },
    "last_full_sync_at": "2025-02-27T06:00:00+00:00",
}

STATE_EMPTY: dict[str, Any] = {"projects": {}}
STATE_NEVER_SYNCED: dict[str, Any] = {
    "projects": {"101": {"project_id": 101, "issue_count": 3}},
    "last_full_sync_at": "2025-02-27T06:00:00Z",
}

# --- scenarios -------------------------------------------------------------


def issues_alpha() -> list[dict[str, Any]]:
    return [
        # Two contexts, padded title and assignee, offset timestamps, date-only
        # milestone due date, parent of issue 1004.
        issue(1001, title="  Crash on save  ", assignee=" ann ",
              labels=["type::bug", "impact::high", "priority::urgent", "area::web",
                      "area::api::x", "stage::design"],
              created_at="2025-01-01T00:30:00+02:00", updated_at=ago(3),
              milestone="M1", milestone_id=11, milestone_due_date="2025-03-15",
              milestone_start_date="2025-02-01T00:00:00+02:00",
              child_ids=[4], work_item_type="EPIC",
              web_url=None),
        # Mixed type labels, unassigned, no milestone.
        issue(1002, labels=["type::bug", "type::feature", "priority::normal", "area::web"],
              assignee=None),
        # Orphan: no context matches (require_assignment).
        issue(1003, labels=["type::feature"], assignee="None"),
        closed(1004, labels=["type::feature", "area::api"], parent_id=1, milestone="M1",
               milestone_id=11, assignee="bob", work_item_type="TASK"),
        # Context from the title, stale (older than the 14 day threshold).
        issue(1005, title="endpoint rework", labels=["stage::qa", "impact::high", "", "nan"],
              updated_at=ago(60), assignee="carol", milestone="M2", milestone_id=12,
              milestone_due_date=ago(-20)),
    ]


def issues_beta() -> list[dict[str, Any]]:
    return [
        issue(2001, project_id=202, labels=["kind::defect", "sev::1", "prio::1"],
              assignee="dave", milestone="Release 1", milestone_id=21),
        issue(2002, project_id=202, title="Crash in parser", labels=["sev::2"],
              assignee=" nan ", updated_at=ago(40)),
        closed(2003, project_id=202, labels=["kind::story", "prio::9"], assignee="erin",
               milestone="Release 1", milestone_id=21, created_at=ago(120),
               closed_at=ago(15)),
        issue(2004, project_id=203, labels=["kind::story"], assignee="<NA>"),
    ]


def issues_global() -> list[dict[str, Any]]:
    return [
        issue(3001, project_id=303, title="Fix login", assignee="fay",
              labels=["type::task", "impact::critical", "priority::1", "project::A",
                      "workflow::design"]),
        issue(3002, project_id=303, labels=["type::epic", "priority::5", "project::A",
                                              "project::B", "workflow::review"],
              assignee="gus", milestone="M1", milestone_id=11),
        closed(3003, project_id=303, labels=["type::bug", "workflow::shipped"],
               assignee="hal", milestone="Backlog polish", milestone_id=31,
               milestone_due_date="2025-02-01T00:00:00Z"),
        issue(3004, project_id=303, title="Plain", labels=["misc"], assignee=None,
              created_at="2024-11-30T23:59:59Z", updated_at=ago(1, 5)),
    ]


def issues_failing() -> list[dict[str, Any]]:
    return [issue(4001, project_id=404, labels=["p1"]), issue(4002, project_id=404)]


LABELS = [
    label(1, 101, "area::web", "#00ff00", "#000000"),
    label(2, 101, "type::bug", "#ff0000", None),
    label(3, 101, "type::bug", "#cc0000", "#ffffff"),
    label(4, 202, "kind::defect", "#8888ff", "#050811"),
    label(5, 303, "area::web", "#0000ff", "#ffffff"),
    label(6, 303, "project::A", "#4facfe", "#050811"),
    # labels_1000.parquet sorts before labels_101.parquet, so project 101 wins.
    label(7, 1000, "area::web", "#111111", "#eeeeee"),
]


def scenario_multi_project() -> list[dict[str, Any]]:
    rules = [
        {"name": "10_global.yaml", "text": RULE_GLOBAL},
        {"name": "20_alpha.yaml", "text": RULE_ALPHA},
        {"name": "30_beta.yaml", "text": RULE_BETA_LEGACY},
        {"name": "40_failing.yaml", "text": RULE_FAILING},
        {"name": "50_broken.yaml", "text": RULE_BROKEN},
    ]
    all_issues = issues_alpha() + issues_beta() + issues_global() + issues_failing()
    return [
        python_fixture("multi_project", rules, all_issues, LABELS, STATE_FULL),
        # Project 404's rule raises in the validator: its issues are skipped.
        python_fixture("project_failure_isolated", rules,
                       issues_alpha() + issues_failing(), LABELS[:3], STATE_EMPTY),
        python_fixture("only_global_rule", rules[:1], all_issues, [], STATE_NEVER_SYNCED),
    ]


def scenario_default_rule_resolution() -> list[dict[str, Any]]:
    issues = [
        issue(5001, project_id=101, labels=["kind::defect", "triage"]),
        issue(5002, project_id=202, labels=["kind::defect", "triage"]),
        issue(5003, project_id=303, labels=["kind::defect", "prio::high"]),
    ]
    alpha = {"name": "20_alpha.yaml", "text": RULE_ALPHA}
    return [
        # No global rule: the team "default" rule leads colors and stages.
        python_fixture(
            "default_by_team_name",
            [alpha, {"name": "30_scoped_default.yaml", "text": RULE_DEFAULT_TEAM_SCOPED}],
            issues, [], None,
        ),
        # No global rule and none named "default": the first rule is the default.
        python_fixture("default_first_rule", [alpha], issues, [], None),
        # Renamed global rule still provides colors and leads the stages.
        python_fixture(
            "renamed_global_rule",
            [alpha, {"name": "30_platform.yaml", "text": RULE_PLATFORM_GLOBAL}],
            issues, [], None,
        ),
        # No rule files at all: the built-in empty rule applies.
        python_fixture("no_rules", [], issues, LABELS[:2], None),
    ]


def scenario_empty_and_orphans() -> list[dict[str, Any]]:
    orphans = [
        issue(6001, labels=["type::feature"], title="nothing here"),
        issue(6002, labels=["misc"], title="still nothing"),
    ]
    rules = [
        {"name": "10_global.yaml", "text": RULE_GLOBAL},
        {"name": "20_alpha.yaml", "text": RULE_ALPHA},
    ]
    return [
        # Empty-dataset branch: no issues, but labels, stages, and palettes remain.
        python_fixture("empty_dataset", rules, [], LABELS, STATE_FULL),
        # Every issue is an orphan; Python returns them twice and the payload dedupes.
        python_fixture("only_orphans", rules[1:], orphans, [], STATE_EMPTY),
    ]


def scenario_quality_findings() -> list[dict[str, Any]]:
    kwargs: dict[str, Any] = {"project_id": 505}
    issues = [
        # Missing label and field findings, one hint each despite two contexts.
        issue(7001, labels=["type::bug", "area::web", "area::api"], **kwargs),
        # Conflicting labels: covered by the mixed classification hint only.
        issue(7002, labels=["type::bug", "type::task", "impact::high", "area::web"],
              milestone="M1", milestone_id=1, **kwargs),
        issue(7003, labels=["type::task", "area::api"], work_item_type="TASK",
              parent_id=99, **kwargs),
        # Closed issues: cycle time over the limit is flagged, 20 days is not.
        closed(7004, labels=["type::bug", "area::web"], created_at=ago(100),
               closed_at=ago(5), **kwargs),
        closed(7005, labels=["type::task", "area::web"], created_at=ago(30),
               closed_at=ago(10), **kwargs),
        # No context: MISSING_CONTEXT, open and closed.
        issue(7006, labels=["type::bug", "impact::low"], milestone="M1",
              milestone_id=1, **kwargs),
        closed(7007, labels=["type::bug"], **kwargs),
    ]
    rules = [{"name": "10_findings.yaml", "text": RULE_FINDINGS}]
    return [python_fixture("quality_findings", rules, issues, [], STATE_EMPTY)]


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for old in FIXTURES.glob("*.json"):
        old.unlink()

    fixtures: list[dict[str, Any]] = []
    for build in (
        scenario_multi_project,
        scenario_default_rule_resolution,
        scenario_empty_and_orphans,
        scenario_quality_findings,
    ):
        fixtures.extend(build())

    for fixture in fixtures:
        path = FIXTURES / f"{fixture['name']}.json"
        path.write_text(
            json.dumps(fixture, indent=1, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        payload = fixture["expected_payload"]
        print(
            f"{fixture['name']}: issues={len(payload['issues'])} "
            f"failed_projects={fixture['expected_failed_projects']} "
            f"sync={payload['sync_status']['status']!r}"
        )


if __name__ == "__main__":
    main()
