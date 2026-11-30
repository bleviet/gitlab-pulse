"""Generate golden fixtures from the Python Layer 2 processor.

Run from the repository root:

    uv run python packages/core/tests/golden/generate.py

Each fixture holds synthetic RawIssue dicts, rule YAML texts, a frozen "now",
and the rows the real ``process_issues`` returns for them. The TypeScript
parity test (``parity.test.ts``) runs ``processIssues`` on the same inputs
and compares normalized rows. ``regex_cases.json`` records how Python's
``re.search`` treats a table of patterns, for ``regex.test.ts``.

The datasets are hand-written and deterministic; nothing is read from
``data/``.
"""

from __future__ import annotations

import json
import math
import re
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import pandas as pd

from app.processor.main import process_issues
from app.processor.rule_loader import RuleLoader, load_rule_file
from app.shared.schemas import RawIssue

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures"
REPO = HERE.parents[3]

NOW = datetime(2025, 3, 1, 12, 0, 0, tzinfo=UTC)
NOW_ISO = "2025-03-01T12:00:00.000Z"


class FrozenDatetime(datetime):
    """``datetime`` whose ``now()`` returns the fixed, naive reference time."""

    @classmethod
    def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
        return datetime(2025, 3, 1, 12, 0, 0)


def ago(days: float = 0, hours: float = 0) -> str:
    """ISO timestamp (UTC, ``Z``) the given time before NOW."""
    return (NOW - timedelta(days=days, hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def issue(id: int, **overrides: Any) -> dict[str, Any]:
    """A RawIssue dict with defaults; ``overrides`` replace fields."""
    base: dict[str, Any] = {
        "id": id,
        "iid": id,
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
        "assignee": None,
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


# --- normalization ---------------------------------------------------------


def norm(value: Any) -> Any:
    """JSON-safe value: NaN/NaT/NA to None, timestamps to UTC ISO, arrays to lists."""
    if isinstance(value, (list, tuple, np.ndarray)):
        return [norm(v) for v in value]
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    if isinstance(value, pd.Timestamp):
        ts = value.tz_localize("UTC") if value.tzinfo is None else value.tz_convert("UTC")
        return ts.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ts.microsecond // 1000:03d}Z"
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    return value


def rows_of(df: pd.DataFrame) -> list[dict[str, Any]]:
    return [
        {str(k): norm(v) for k, v in record.items()}
        for record in df.to_dict(orient="records")
    ]


# --- running the Python processor -----------------------------------------


def issues_frame(issues: list[dict[str, Any]]) -> pd.DataFrame:
    """Build the frame as the collector persists it, then reload from Parquet."""
    if not issues:
        return pd.DataFrame()
    df = pd.DataFrame([RawIssue.model_validate(i).model_dump() for i in issues])
    for col in ["created_at", "updated_at", "closed_at",
                "milestone_due_date", "milestone_start_date"]:
        df[col] = pd.to_datetime(df[col], utc=True)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "issues.parquet"
        df.to_parquet(path, engine="pyarrow")
        return pd.read_parquet(path)


def python_fixture(
    name: str,
    rules: list[dict[str, str]],
    issues: list[dict[str, Any]],
    project_id: int = 101,
) -> dict[str, Any]:
    """Run RuleLoader + process_issues for one project and capture the result."""
    with tempfile.TemporaryDirectory() as tmp:
        for rule_file in rules:
            (Path(tmp) / rule_file["name"]).write_text(rule_file["text"], encoding="utf-8")
        loader = RuleLoader(Path(tmp))
        rule = loader.get_rule(project_id) or loader.get_default_rule()
        load_errors = sorted(loader.load_errors)

    fixture: dict[str, Any] = {
        "name": name,
        "now": NOW_ISO,
        "project_id": project_id,
        "rules": rules,
        "load_errors": load_errors,
        "issues": issues,
    }
    try:
        with patch("app.processor.enricher.datetime", FrozenDatetime):
            valid_df, quality_df = process_issues(issues_frame(issues), rule)
    except Exception as exc:  # noqa: BLE001 - the error type is part of the fixture
        fixture["expected_error"] = type(exc).__name__
        fixture["expected_valid"] = []
        fixture["expected_quality"] = []
        return fixture

    fixture["expected_error"] = None
    fixture["expected_valid"] = rows_of(valid_df)
    fixture["expected_quality"] = rows_of(quality_df)
    return fixture


# --- scenarios -------------------------------------------------------------

DEFAULT_RULES = (REPO / "app/config/rules/default.yaml").read_text(encoding="utf-8")


def scenario_default_template() -> list[dict[str, Any]]:
    issues = [
        issue(1, title="Crash when saving", labels=["type::bug", "impact::high", "priority::1", "project::A"],
              assignee="ann"),
        issue(2, title="Add dark mode", labels=["type::feature", "priority::3", "project::B", "workflow::review"]),
        # Bug is checked before Feature, so the title word wins over the label.
        issue(3, title="Fix typo in feature list", labels=["type::feature", "project::A"]),
        # Two context labels explode into two rows.
        issue(4, title="Refactor config", labels=["type::task", "project::A", "project::B",
                                                   "workflow::implementation"]),
        # Conflicting type labels.
        issue(5, title="Mixed signals", labels=["type::bug", "type::feature"]),
        # No type, no context.
        issue(6, title="Plain issue", labels=["misc"]),
        # Unknown priority label is not classified.
        issue(7, title="Epic work", labels=["type::epic", "priority::9", "severity::critical", "project::A"]),
        # Stage labels: first stage in rule order wins.
        issue(8, title="Staged", labels=["status::coding", "workflow::architecture", "type::task"]),
        closed(9, title="Release prep", labels=["type::task", "workflow::done", "project::B"]),
        closed(10, title="Old bug", labels=["type::bug", "workflow::review"],
               created_at=ago(200), closed_at=ago(100), updated_at=ago(100)),
        issue(11, title="Stale one", labels=["type::task", "workflow::test"], updated_at=ago(45)),
        issue(12, title="Empty labels"),
        # Title words are whole-word and case-insensitive.
        issue(13, title="Padding in prefix and fixture", labels=["type::feature"]),
        issue(14, title="Fix login"),
        issue(15, title="App CRASHES on start"),
        issue(16, title="Refactoring the cache", labels=["type::feature"]),
        issue(17, title="Update docs and clean up"),
    ]
    return [python_fixture("default_template", [{"name": "default.yaml", "text": DEFAULT_RULES}], issues)]


REGEX_RULE = r"""
team: regex-team
classification:
  type:
    Go:
      title: ["regex:(?i)\\bgo\\b"]
    Ticket:
      labels: ["regex:^ticket-(?P<num>\\d+)$"]
      title: ["regex:^#\\d+:"]
    Docs:
      labels: ["exact:docs"]
      title: ["contains:README"]
    Plain:
      labels: ["plain"]
  impact:
    Wide:
      title: ["regex:(?s)start.*end"]
    Lines:
      title: ["regex:(?m)^second$"]
    Dollar:
      title: ["regex:foo$"]
    Repeat:
      title: ["regex:(?P<c>[ab])(?P=c)"]
    Word:
      title: ["regex:^\\w+$"]
  priority:
    High:
      labels: ["regex:^prio-[1-2]$"]
    Low:
      labels: ["regex:^prio-[3-9]$"]
contexts:
  require_assignment: true
  rules:
    - name: Sprint
      labels: ["regex:^sprint-\\d+$"]
    - name: Security
      labels: ["contains:security", "exact:cve"]
      title: ["regex:(?i)vulnerab"]
    - name: Broken
      labels: ["regex:(unclosed"]
workflow:
  stages:
    - name: Iteration
      labels: ["regex:^iteration-\\d+$"]
      type: active
    - name: Verify
      labels: ["regex:^iteration-\\d+::verify$", "regex:^qa::.+$"]
      type: waiting
"""


def scenario_regex_matchers() -> list[dict[str, Any]]:
    issues = [
        issue(1, title="Let's GO now", labels=["sprint-12"]),
        issue(2, title="Göttingen go", labels=["ticket-42", "iteration-3"]),
        issue(3, title="gö is not a word boundary", labels=["docs", "security"]),
        issue(4, title="#17: numbered", labels=["prio-2", "cve"]),
        issue(5, title="start\nmiddle\nend", labels=["prio-7", "qa::smoke"]),
        issue(6, title="first\nsecond\nthird", labels=["plain", "iteration-4::verify"]),
        issue(7, title="ends with foo", labels=["Docs", "sprint-x"]),
        issue(8, title="ends with foo\n", labels=["prio-1"]),
        issue(9, title="aab bba", labels=["ticket-x", "sprint-7", "iteration-9"]),
        issue(10, title="Zażółć gęślą jaźń", labels=["exact:docs"]),
        issue(11, title="Read the README please", labels=["security-review"]),
        issue(12, title="Vulnerability found", labels=[]),
        issue(13, title="٣٤٥", labels=["sprint-٣"]),
        closed(14, title="go closed", labels=["sprint-1", "iteration-1"]),
    ]
    return [python_fixture("regex_matchers", [{"name": "regex.yaml", "text": REGEX_RULE}], issues)]


LEGACY_RULE = """
project_ids: [101]
team: legacy-team
label_mappings:
  type:
    "type::bug": Bug
    "type::feature": Feature
    "type::task": Task
  severity:
    "sev::1": Critical
    "sev::2": High
  impact:
    "impact::low": Low
  priority:
    "prio::urgent": Urgent
    "prio::normal": Normal
title_patterns:
  type:
    Bug: [crash, "regex-ish.*"]
    Chore: [cleanup, deps]
contexts:
  patterns:
    - prefix: "area::web"
      alias: Web
    - prefix: "area::api"
      alias: API
validation:
  required_labels:
    Bug: ["contains:impact::", "sev::1"]
  required_fields:
    Bug: [assignee, milestone]
    Task: [description]
  stale_threshold_days: 10
  max_cycle_time_days: 20
"""

SEVERITY_ALIAS_RULE = """
team: alias-team
classification:
  type:
    Bug:
      labels: ["bug"]
  severity:
    Blocker:
      labels: ["sev::blocker"]
    Minor:
      labels: ["sev::minor"]
"""


def scenario_legacy() -> list[dict[str, Any]]:
    issues = [
        issue(1, title="Crash on start", labels=["sev::1", "area::web", "prio::urgent"], assignee="ann"),
        issue(2, title="Fix deps cleanup", labels=["type::task", "area::api", "area::web"]),
        issue(3, title="Feature", labels=["type::feature", "impact::low", "prio::normal"]),
        issue(4, title="Regex-ish text", labels=["type::bug", "impact::low", "sev::1"],
              milestone="M1", milestone_id=5, milestone_due_date="2025-04-01",
              milestone_start_date="2025-03-01"),
        issue(5, title="Plain task", labels=["type::task"], description="has a body"),
        closed(6, title="Old crash", labels=["sev::2"], created_at=ago(100), closed_at=ago(5)),
        issue(7, title="Open with close date", labels=["type::bug", "sev::1", "impact::x"],
              created_at=ago(120), closed_at=ago(3), assignee="bob", milestone="M2"),
    ]
    alias_issues = [
        issue(1, title="Blocked", labels=["sev::blocker", "bug"]),
        issue(2, title="Minor", labels=["sev::minor"]),
        issue(3, title="None"),
    ]
    return [
        python_fixture("legacy_format", [{"name": "legacy.yaml", "text": LEGACY_RULE}], issues),
        python_fixture("severity_alias", [{"name": "alias.yaml", "text": SEVERITY_ALIAS_RULE}], alias_issues),
    ]


ORPHAN_RULE = """
team: orphan-team
classification:
  type:
    Bug:
      labels: ["type::bug"]
contexts:
  require_assignment: true
  rules:
    - name: Alpha
      labels: ["contains:alpha"]
    - name: Beta
      labels: ["exact:beta", "contains:alpha"]
      title: ["contains:beta-title"]
"""

OPTIONAL_CONTEXT_RULE = ORPHAN_RULE.replace("require_assignment: true", "require_assignment: false")


def scenario_contexts() -> list[dict[str, Any]]:
    issues = [
        issue(1, labels=["type::bug", "alpha-1"]),
        issue(2, labels=["type::bug", "beta"], title="beta-title thing"),
        issue(3, labels=["type::bug", "alpha-1", "alpha-2", "beta"]),
        issue(4, labels=["type::bug"], title="orphan one"),
        issue(5, labels=["unrelated"], title="orphan two"),
        closed(6, labels=["alpha-1"]),
        closed(7, labels=[], title="closed orphan"),
    ]
    only_orphans = [
        issue(1, labels=["x"], title="nothing"),
        issue(2, labels=["type::bug"], title="still nothing"),
    ]
    return [
        python_fixture("contexts_orphans", [{"name": "orphans.yaml", "text": ORPHAN_RULE}], issues),
        python_fixture("contexts_optional", [{"name": "optional.yaml", "text": OPTIONAL_CONTEXT_RULE}], issues),
        # Every issue is an orphan: the Python processor returns them twice.
        python_fixture("contexts_all_orphans", [{"name": "orphans.yaml", "text": ORPHAN_RULE}], only_orphans),
    ]


WORKFLOW_RULE = """
team: flow-team
classification:
  type:
    Bug:
      labels: ["type::bug"]
workflow:
  stages:
    - name: Design
      labels: ["stage::design"]
      type: active
      description: Designing
    - name: Build
      labels: ["stage::build", "stage::wip"]
      type: active
    - name: Review
      labels: ["stage::review"]
    - name: Shipped
      labels: ["stage::shipped"]
      type: completed
"""

NO_STAGES_RULE = """
team: nostage-team
classification:
  type:
    Bug:
      labels: ["type::bug"]
"""


def scenario_workflow() -> list[dict[str, Any]]:
    issues = [
        issue(1, labels=["type::bug"], updated_at=ago(2, 3)),
        issue(2, labels=["stage::design"], updated_at=ago(7)),
        issue(3, labels=["stage::build", "stage::design"], updated_at=ago(0, 1)),
        issue(4, labels=["stage::wip"], updated_at=ago(40)),
        issue(5, labels=["stage::review"], updated_at=ago(-3)),
        issue(6, labels=["stage::shipped"], updated_at=ago(1)),
        # Closed issues are "Done" after the last stage, whatever their labels.
        closed(7, labels=["stage::design"]),
        closed(8, labels=["stage::review"]),
        closed(9, labels=[]),
    ]
    only_closed = [closed(1, labels=["stage::build"]), closed(2, labels=["stage::design"])]
    return [
        python_fixture("workflow_stages", [{"name": "flow.yaml", "text": WORKFLOW_RULE}], issues),
        # Without stages, closed issues stay in Backlog.
        python_fixture("workflow_none", [{"name": "nostage.yaml", "text": NO_STAGES_RULE}], issues),
        python_fixture("workflow_all_closed", [{"name": "flow.yaml", "text": WORKFLOW_RULE}], only_closed),
    ]


VALIDATION_RULE = """
team: qa-team
classification:
  type:
    Bug:
      labels: ["type::bug"]
    Task:
      labels: ["type::task"]
    Feature:
      labels: ["type::feature"]
    Epic:
      labels: ["type::epic"]
  impact:
    High:
      labels: ["impact::high"]
validation:
  required_labels:
    Bug: ["contains:impact::", "regex:^area::[a-z]+$"]
    Epic: ["exact:roadmap"]
  required_fields:
    Bug: [assignee, impact, milestone_id, nonexistent_column]
    Task: [description, milestone]
    Epic: [assignee]
  stale_threshold_days: 14
  max_cycle_time_days: 30
"""


def scenario_validation() -> list[dict[str, Any]]:
    issues = [
        issue(1, labels=["type::bug"], title="Bug missing everything"),
        issue(2, labels=["type::bug", "impact::high", "area::core"], assignee="ann", milestone_id=3),
        issue(3, labels=["type::task"], description="", milestone="M1"),
        issue(4, labels=["type::task"], description="text", milestone="M1"),
        issue(5, labels=["type::bug", "type::feature", "impact::high", "area::x"], assignee="a", milestone_id=1),
        issue(6, labels=["type::bugfix-ish"], title="prefix match counts as type label too"),
        issue(7, labels=["type::task", "type::bug"], work_item_type="TASK", parent_id=999),
        issue(8, work_item_type="TASK", parent_id=2, labels=["type::task"], description="d", milestone="M"),
        issue(9, work_item_type="TASK", parent_id=None, labels=["type::task"], description="d", milestone="M"),
        issue(10, work_item_type="TASK", parent_id=11, labels=["type::task"], description="d", milestone="M"),
        closed(11, labels=["type::bug"], work_item_type="ISSUE"),
        # Open issue that has a closed_at: its cycle time is checked like a closed issue's.
        issue(12, labels=["type::feature"], created_at=ago(100), closed_at=ago(10)),
        issue(13, labels=["type::feature"], created_at=ago(100), closed_at=ago(80)),
        # Closed with a long cycle time is flagged; other checks skip closed issues.
        closed(14, labels=["type::bug"], created_at=ago(300), closed_at=ago(5)),
        issue(15, labels=["type::epic"], assignee=""),
        issue(16, labels=["type::epic", "roadmap"], assignee="x"),
    ]
    all_parents = [
        issue(1, work_item_type="TASK", parent_id=77, labels=["type::task"], description="d", milestone="M"),
        issue(2, work_item_type="TASK", parent_id=1, labels=["type::task"], description="d", milestone="M"),
    ]
    only_closed = [closed(1), closed(2, labels=["type::bug"])]
    # Real-shaped hierarchy: global ids differ from IIDs and parent_id is an IID.
    iid_parents = [
        issue(900001, iid=1, labels=["type::task"], description="d", milestone="M"),
        issue(900002, iid=2, work_item_type="TASK", parent_id=1, labels=["type::task"], description="d", milestone="M"),
        issue(900003, iid=3, work_item_type="TASK", parent_id=99999, labels=["type::task"], description="d", milestone="M"),
        issue(900004, iid=4, work_item_type="TASK", parent_id=900001, labels=["type::task"], description="d", milestone="M"),
        issue(900005, iid=1, project_id=202, work_item_type="TASK", parent_id=2, labels=["type::task"], description="d", milestone="M"),
    ]
    return [
        python_fixture("validation_rules", [{"name": "qa.yaml", "text": VALIDATION_RULE}], issues),
        # Without a parentless issue the parent_id column is int, not float.
        python_fixture("validation_int_parent", [{"name": "qa.yaml", "text": VALIDATION_RULE}], all_parents),
        python_fixture("validation_iid_parent", [{"name": "qa.yaml", "text": VALIDATION_RULE}], iid_parents),
        python_fixture("validation_all_closed", [{"name": "qa.yaml", "text": VALIDATION_RULE}], only_closed),
    ]


MATH_RULE = """
team: math-team
classification:
  type:
    Bug:
      labels: ["bug"]
validation:
  stale_threshold_days: 30
  max_cycle_time_days: 90
"""


def scenario_metrics() -> list[dict[str, Any]]:
    issues = [
        # updated exactly 30 days ago: not stale (strictly greater than threshold).
        issue(1, labels=["bug"], updated_at=ago(30)),
        issue(2, labels=["bug"], updated_at=ago(30, 1)),
        issue(3, labels=["bug"], updated_at=ago(31)),
        issue(4, labels=["bug"], updated_at=ago(29, 23)),
        # Closed issues are never stale, whatever their age.
        closed(5, labels=["bug"], updated_at=ago(200), created_at=ago(300), closed_at=ago(200)),
        # created in the future: negative days floor toward -infinity.
        issue(6, labels=["bug"], created_at=ago(-1, -3), updated_at=ago(-1, -3)),
        issue(7, labels=["bug"], created_at=ago(0, 1), updated_at=ago(0, 1)),
        # Offsets and fractions in timestamps are normalized to UTC.
        issue(8, labels=["bug"], created_at="2025-01-01T03:00:00+02:00",
              updated_at="2025-02-27T12:00:00.123456+00:00"),
        issue(9, labels=["bug"], created_at="2025-01-01T00:00:00", updated_at="2025-02-01T00:00:00"),
        closed(10, labels=["bug"], created_at="2025-01-01T00:00:00Z", closed_at="2025-01-03T23:59:59Z",
               updated_at="2025-01-04T00:00:00Z"),
        closed(11, labels=["bug"], created_at="2025-01-01T00:00:00Z", closed_at="2025-01-01T00:00:00Z",
               updated_at="2025-01-04T00:00:00Z"),
        issue(12, labels=["bug"], milestone="M1", milestone_id=9, milestone_due_date="2025-03-15",
              milestone_start_date="2025-03-01T09:30:00+01:00"),
    ]
    return [python_fixture("metrics_math", [{"name": "math.yaml", "text": MATH_RULE}], issues)]


SCOPED_A = """
project_ids: [101]
team: team-a
classification:
  type:
    Bug:
      labels: ["bug"]
"""
SCOPED_B = """
project_ids: [202, 203]
team: team-b
classification:
  type:
    Defect:
      labels: ["bug"]
"""
SCOPED_DEFAULT = """
team: global
classification:
  type:
    Issue:
      labels: ["bug"]
"""
SCOPED_DEFAULT_2 = """
team: ignored-second-default
classification:
  type:
    Other:
      labels: ["bug"]
"""
BROKEN_RULE = """
team: broken
classification:
  type:
    Bug: not-a-mapping
"""


def scenario_scoping() -> list[dict[str, Any]]:
    rules = [
        {"name": "b_team.yaml", "text": SCOPED_B},
        {"name": "a_team.yaml", "text": SCOPED_A},
        {"name": "y_default.yaml", "text": SCOPED_DEFAULT},
        {"name": "z_default.yaml", "text": SCOPED_DEFAULT_2},
        {"name": "broken.yaml", "text": BROKEN_RULE},
        {"name": "not_a_rule.txt", "text": "team: ignored"},
    ]
    out = []
    for project_id in (101, 202, 203, 999):
        issues = [issue(1, project_id=project_id, labels=["bug"]), issue(2, project_id=project_id)]
        out.append(python_fixture(f"scoping_p{project_id}", rules, issues, project_id=project_id))
    # Only project-specific rules: an unconfigured project gets the empty default rule.
    only_scoped = [{"name": "a_team.yaml", "text": SCOPED_A}]
    out.append(python_fixture("scoping_no_default", only_scoped,
                              [issue(1, project_id=555, labels=["bug"])], project_id=555))
    return out


CONTEXT_ONLY_RULE = """
team: ctx-only
contexts:
  rules:
    - name: Web
      labels: ["contains:web"]
workflow:
  stages:
    - name: Doing
      labels: ["doing"]
"""

REQUIRED_WITHOUT_TYPE_RULE = """
classification:
  priority:
    P1:
      labels: ["p1"]
validation:
  required_labels:
    Bug: ["contains:x"]
"""

PRIORITY_ORDER_RULE = """
classification:
  priority:
    Urgent:
      labels: ["u"]
    Normal:
      labels: ["n"]
    Low:
      labels: ["l"]
  type: {}
"""


def scenario_edge_rules() -> list[dict[str, Any]]:
    issues = [
        issue(1, labels=["web", "doing"]),
        issue(2, labels=["other"]),
        closed(3, labels=["web", "doing"]),
    ]
    prio_issues = [
        issue(1, labels=["l"]),
        issue(2, labels=["u", "l"]),
        issue(3, labels=["n"]),
        issue(4, labels=["x"]),
    ]
    return [
        # No classification: no issue_type/impact/priority/team columns.
        python_fixture("rule_without_classification", [{"name": "ctx.yaml", "text": CONTEXT_ONLY_RULE}], issues),
        python_fixture("rule_empty_file", [{"name": "empty.yaml", "text": ""}], issues),
        python_fixture("rule_no_files", [], issues),
        # required_labels without classification.type raises KeyError in Python.
        python_fixture("rule_required_without_type", [{"name": "bad.yaml", "text": REQUIRED_WITHOUT_TYPE_RULE}], issues),
        python_fixture("priority_rank_order", [{"name": "prio.yaml", "text": PRIORITY_ORDER_RULE}], prio_issues),
        python_fixture("no_issues", [{"name": "default.yaml", "text": DEFAULT_RULES}], []),
    ]


INT_CYCLE_RULE = """
team: cycle-team
classification:
  type:
    Bug:
      labels: ["bug"]
contexts:
  rules:
    - name: All
      labels: ["contains:bug"]
validation:
  max_cycle_time_days: 30
"""


def scenario_cycle_time_dtype() -> list[dict[str, Any]]:
    # Every row has a cycle time, so the rebuilt frame keeps an int column.
    all_closed_at = [issue(1, labels=["bug"], created_at=ago(100), closed_at=ago(10)),
                     issue(2, labels=["bug"], created_at=ago(90), closed_at=ago(10))]
    # A row without a cycle time turns the rebuilt column into floats.
    mixed = all_closed_at + [issue(3, labels=["bug"])]
    rules = [{"name": "cycle.yaml", "text": INT_CYCLE_RULE}]
    return [
        python_fixture("cycle_time_int_rebuilt", rules, all_closed_at),
        python_fixture("cycle_time_float_rebuilt", rules, mixed),
    ]


# --- regex cases ------------------------------------------------------------

REGEX_PATTERNS = [
    # Patterns from app/config/rules/default.yaml (including the commented examples).
    r"(?i)\bgo\b", r"(?i)vulnerability", r"^iteration-\d+$", r"^sprint-\d+$",
    r"^iteration-\d+::verify$", r"^qa::.+$",
    # Flags.
    r"(?i)abc", r"(?m)^b$", r"(?s)a.b", r"(?im)^FOO$", r"(?is)A.B", r"(?ims)^a.b$", r"(?u)\w+",
    r"(?i)(?m)^foo", r"(?i)ß", r"(?i)straße",
    # Groups and backreferences.
    r"(?P<w>ab)(?P=w)", r"(?P<n>\d+)-(?P=n)", r"(a)\1", r"(a)(b)\2\1", r"(?:ab)+c", r"(?#note)abc",
    r"(?=a)ab", r"(?!b)a", r"(?<=a)b", r"(?<!a)b", r"(a|b)+", r"(a)(?:\1)", r"(a)\10",
    # Anchors and escapes.
    r"\Afoo", r"bar\Z", r"foo$", r"^foo", r"^foo$", r"a.b", r".", r"\bfoo\b", r"\Bfoo", r"foo\B", r"\b",
    r"\d+", r"\D", r"\w+", r"\W", r"\s", r"\S+", r"\t", r"\n", r"\.", r"a\-b", r"a\ b", r"\/", r"\:", r"\_",
    r"\x41", r"é", r"\U0001F600", r"\0", r"\101", r"\a", r"\f", r"\v", r"\r",
    r"é", r"\é", r"日本", r"[日本]+",
    # Classes.
    r"[a-z]+", r"(?i)[a-z]+", r"[^a-z]", r"[\w-]+", r"[\d.]+", r"[\s]", r"[\b]", r"[\a]", r"[]a]", r"[^]a]",
    r"[a\]]", r"[a[b]", r"[\x41-\x43]", r"[\101]", r"[-a]", r"[a-]", r"[\D]", r"[\S]", r"[.*+?]", r"[^\n]",
    # Quantifiers.
    r"a{2}", r"a{2,}", r"a{,2}", r"a{2,3}", r"a{,}", r"a{", r"a{x}", r"a{}", r"}x", r"x]", r"{x", r"a*?", r"a+?b",
    r"a??", r"a{1,2}?", r"x*", r"\d{2,}", r"(ab){2}",
    # Unsupported constructs: Python accepts these but they have no safe JS translation.
    r"(?x) a b", r"(?x)a  #c", r"(?i:a)b", r"a(?i)b", r"(?-i:a)", r"a(?s:.)", r"a*+", r"a++", r"a?+", r"a{2}+",
    r"(?>a)", r"(?(1)a|b)", r"(a)?(?(1)b|c)", r"\N{DIGIT ONE}", r"(?a)\w", r"(?L)a", r"[\W]", r"[^\W_]",
    r"[\A]", r"\Z+", r"(?i)(?-i:a)",
    # Invalid in Python as well (re.error), or in JavaScript semantics only.
    r"(", r")", r"[", r"*a", r"a**", r"+", "\\", r"(?P<1>a)", r"(?P<n>a)(?P<n>b)", r"a{3,2}", r"\p{L}", r"\z",
    r"\G", r"(?<n>a)", r"(?P=nope)", r"\1", r"(?P<n>a)\k<n>", r"\8", r"[\8]", r"\777", r"\xZ", r"\u12", r"\q",
    r"(?z)", r"(?", r"[z-a]", r"[\w-.]", r"[\w-z]", r"(?P>n)", r"(?P<n",
]

REGEX_TEXTS = [
    "", "a", "abc", "ABC", "foo", "FOO", "foo\n", "\nfoo", "foo\nbar", "bar\nfoo\n", "a\nb", "a\rb", "a b",
    "go", "Go go GO", "gö", "göt go", "let's go!", "go-go", "vulnerability", "Vulnerability found",
    "iteration-42", "iteration-42::verify", "iteration-x", "sprint-7", "sprint-٣", "qa::smoke", "qa::", "xqa::a",
    "ab", "abab", "abb", "aab", "aa", "a1", "1-1", "12-12", "12-13", "abc123", "123", "٣٤٥", "x٣",
    "é", "É", "ß", "STRASSE", "straße", "日本語", "_", "a_b", "a-b", "a b", "a.b", "a+b", "A", "AB", "a}",
    "{x", "x]", "[", "]", "tab\there", "a b", "\x07", "\x08", "😀", "ab\n", "\t", "ſ", "K", "K",
    "ticket-42", "#17: numbered", "start\nmiddle\nend", "xyz 123", "ça va", "Ünïcödé wörds",
]


def search_result(pattern: str, text: str) -> bool | str:
    try:
        return re.search(pattern, text) is not None
    except re.error:
        return "error"
    except (OverflowError, RecursionError, ValueError):
        return "error"


def regex_cases() -> dict[str, Any]:
    cases = []
    for pattern in REGEX_PATTERNS:
        results = [search_result(pattern, text) for text in REGEX_TEXTS]
        cases.append({"pattern": pattern, "results": results})
    return {"texts": REGEX_TEXTS, "cases": cases}


# --- rule dumps ---------------------------------------------------------------


def ordered(value: Any) -> Any:
    """Dicts as ``[[key, value], ...]`` so key order survives JSON round trips."""
    if isinstance(value, dict):
        return [[k, ordered(v)] for k, v in value.items()]
    if isinstance(value, list):
        return [ordered(v) for v in value]
    return value


def rule_dumps(fixtures: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What ``load_rule_file`` produces for every rule text used by a fixture."""
    texts = {f["text"] for fx in fixtures for f in fx["rules"]}
    dumps = []
    for text in sorted(texts):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rule.yaml"
            path.write_text(text, encoding="utf-8")
            try:
                rule = ordered(load_rule_file(path).model_dump())
            except Exception:  # noqa: BLE001 - a rejected file is the expected result
                rule = None
        dumps.append({"text": text, "rule": rule})
    return dumps


# --- main -------------------------------------------------------------------


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for old in FIXTURES.glob("*.json"):
        old.unlink()

    fixtures: list[dict[str, Any]] = []
    for build in (
        scenario_default_template,
        scenario_regex_matchers,
        scenario_legacy,
        scenario_contexts,
        scenario_workflow,
        scenario_validation,
        scenario_metrics,
        scenario_scoping,
        scenario_edge_rules,
        scenario_cycle_time_dtype,
    ):
        fixtures.extend(build())

    for fixture in fixtures:
        path = FIXTURES / f"{fixture['name']}.json"
        path.write_text(json.dumps(fixture, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")

    (HERE / "rule_dumps.json").write_text(
        json.dumps(rule_dumps(fixtures), indent=1, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (HERE / "regex_cases.json").write_text(
        json.dumps(regex_cases(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    for fixture in fixtures:
        err = fixture["expected_error"]
        print(
            f"{fixture['name']}: valid={len(fixture['expected_valid'])} "
            f"quality={len(fixture['expected_quality'])}"
            + (f" ERROR={err}" if err else "")
            + (f" load_errors={fixture['load_errors']}" if fixture["load_errors"] else "")
        )


if __name__ == "__main__":
    main()
