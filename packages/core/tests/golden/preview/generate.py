"""Generate golden fixtures for the rule store and the impact preview.

Run from the repository root:

    uv run python packages/core/tests/golden/preview/generate.py

Writes into this directory:

- ``fixtures/preview_*.json``: synthetic issues per project, rule files, a draft,
  and the ``ImpactSummary`` the real ``summarize_impact`` returns (or the
  exception it raises), for ``preview.test.ts``.
- ``store_compat.json``: the files a real Python ``RuleStore`` leaves on disk
  after a series of writes, with the revisions and versions it reports, for the
  cross-compatibility test in ``store.test.ts``.
- ``dump_cases.json``: ``dump_rule`` output for rules with awkward strings.
- ``validate_cases.json`` and ``parse_cases.json``: ``validate_rule_set`` and
  ``parse_rule_yaml`` results.

The datasets are hand-written and deterministic; nothing is read from ``data/``.
"""

from __future__ import annotations

import json
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import generate as base  # noqa: E402
from check_store import python_state  # noqa: E402

from app.processor.preview import summarize_impact  # noqa: E402
from app.processor.rule_loader import (  # noqa: E402
    ConfigurationConflictError,
    DomainRule,
    load_rule_file,
)
from app.processor.rule_store import (  # noqa: E402
    RuleStore,
    RuleYamlParseError,
    dump_rule,
    effective_default_name,
    parse_rule_yaml,
    validate_rule_set,
)

FIXTURES = HERE / "fixtures"

TODAY_YAML = """
project_ids: []
team: "default"
classification:
  type:
    Bug:
      labels: ["type::bug"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
    - name: "Testing"
      labels: ["workflow::test"]
contexts:
  rules:
    - name: "A"
      labels: ["contains:project::A"]
    - name: "B"
      labels: ["contains:project::B"]
validation:
  stale_threshold_days: 30
"""

P2_YAML = (
    'project_ids: [2]\nclassification:\n  type:\n    Mine:\n      labels: ["only::mine"]\n'
)


def issue(id: int, state: str, labels: list[str], title: str, days: int, project: int = 1) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "project_id": project,
        "title": title,
        "labels": labels,
        "created_at": base.ago(60),
        "updated_at": base.ago(days),
        "assignee": "someone",
    }
    if state == "closed":
        fields["state"] = "closed"
        fields["closed_at"] = base.ago(0)
    return base.issue(id, **fields)


ROWS = [
    issue(1, "opened", ["type::bug", "workflow::review"], "Crash on start", 20),
    issue(2, "opened", ["kind::defect"], "Odd defect", 20),
    issue(
        3,
        "opened",
        ["workflow::review", "workflow::test", "project::A", "project::B"],
        "Multi",
        20,
    ),
    issue(4, "closed", ["type::bug"], "Old bug", 20),
]


def preview_fixture(
    name: str,
    rules: list[dict[str, str]],
    projects: dict[int, list[dict[str, Any]]],
    edit: str,
    draft_text: str,
) -> dict[str, Any]:
    """Run ``summarize_impact`` the way ``rules_api.preview_rule`` does."""
    fixture: dict[str, Any] = {
        "name": name,
        "now": base.NOW_ISO,
        "rules": rules,
        "issues_by_project": {str(pid): issues for pid, issues in projects.items()},
        "edit": edit,
        "draft_text": draft_text,
    }
    with tempfile.TemporaryDirectory() as tmp:
        processed = Path(tmp) / "processed"
        processed.mkdir()
        for pid, issues in projects.items():
            base.issues_frame(issues).to_parquet(processed / f"issues_{pid}.parquet")
        rules_dir = Path(tmp) / "rules"
        rules_dir.mkdir()
        for rule_file in rules:
            (rules_dir / rule_file["name"]).write_text(rule_file["text"], encoding="utf-8")
        others: dict[str, DomainRule] = {}
        saved: DomainRule | None = None
        for path in sorted(rules_dir.glob("*.yaml")):
            if path.stem == edit:
                saved = load_rule_file(path)
            else:
                others[path.stem] = load_rule_file(path)
        draft = parse_rule_yaml(draft_text)
        fixture["effective_default"] = effective_default_name({**others, edit: draft})
        try:
            with patch("app.processor.enricher.datetime", base.FrozenDatetime):
                impact = summarize_impact(processed, rules_dir, edit, draft, others, saved)
        except ConfigurationConflictError as exc:
            fixture["expected_error"] = type(exc).__name__
            fixture["expected"] = None
            return fixture
    fixture["expected_error"] = None
    fixture["expected"] = impact.model_dump(mode="json")
    return fixture


def default_rule(text: str = TODAY_YAML) -> list[dict[str, str]]:
    return [{"name": "default.yaml", "text": text.strip() + "\n"}]


def with_edit(old: str, new: str, text: str = TODAY_YAML) -> str:
    assert old in text
    return text.strip().replace(old, new) + "\n"


def preview_fixtures() -> list[dict[str, Any]]:
    rules = default_rule()
    p1 = {1: ROWS}
    out: list[dict[str, Any]] = []

    out.append(
        preview_fixture(
            "preview_add_label",
            rules,
            p1,
            "default",
            with_edit('labels: ["type::bug"]', 'labels: ["type::bug", "kind::defect"]'),
        )
    )
    reversed_stages = with_edit(
        '    - name: "Review"\n      labels: ["workflow::review"]\n    - name: "Testing"\n'
        '      labels: ["workflow::test"]',
        '    - name: "Testing"\n      labels: ["workflow::test"]\n    - name: "Review"\n'
        '      labels: ["workflow::review"]',
    )
    out.append(preview_fixture("preview_reorder_stages", rules, p1, "default", reversed_stages))
    out.append(
        preview_fixture(
            "preview_lower_stale",
            rules,
            p1,
            "default",
            with_edit("stale_threshold_days: 30", "stale_threshold_days: 10"),
        )
    )
    out.append(preview_fixture("preview_contexts_explode", rules, p1, "default", TODAY_YAML))
    out.append(
        preview_fixture(
            "preview_default_skips_claimed",
            [*rules, {"name": "x.yaml", "text": "project_ids: [2]\nteam: x\n"}],
            {
                1: ROWS,
                2: [issue(20, "opened", [], "Other", 1, 2)],
                3: [issue(30, "opened", [], "Third", 1, 3)],
            },
            "default",
            TODAY_YAML,
        )
    )
    out.append(
        preview_fixture(
            "preview_explicit_ids",
            rules,
            {1: ROWS, 2: [issue(20, "opened", [], "Other", 1, 2)]},
            "default",
            with_edit("project_ids: []", "project_ids: [2, 99]"),
        )
    )
    out.append(
        preview_fixture(
            "preview_before_project_rule",
            [*rules, {"name": "p2.yaml", "text": P2_YAML}],
            {1: ROWS, 2: [issue(20, "opened", ["only::mine"], "Other", 1, 2)]},
            "default",
            with_edit("project_ids: []", "project_ids: [2]"),
        )
    )
    patterns = with_edit(
        'Bug:\n      labels: ["type::bug"]',
        'Bug:\n      labels: ["type::bug", "exact:none", "regex:^workflow::", "regex:(?i)TYPE::"]\n'
        '      title: ["contains:Crash", "regex:^Old", "contains:zzz", "regex:(?P<w>o)(?P=w)"]',
    ).replace(
        "validation:\n", 'validation:\n  required_labels:\n    Bug: ["contains:kind"]\n'
    )
    out.append(preview_fixture("preview_pattern_counts", rules, p1, "default", patterns))
    many = [f"lbl{i:03d}" for i in range(120)]
    out.append(
        preview_fixture(
            "preview_unmapped_capped",
            rules,
            {
                1: [
                    *ROWS,
                    issue(5, "opened", many, "Many", 1),
                    issue(6, "opened", ["kind::defect"], "Dup", 1),
                ]
            },
            "default",
            TODAY_YAML,
        )
    )
    out.append(
        preview_fixture(
            "preview_unchanged_rows_omitted",
            rules,
            p1,
            "default",
            TODAY_YAML.strip()
            .replace(
                '    Bug:\n      labels: ["type::bug"]',
                '    Bug:\n      labels: ["type::bug"]\n    Feature:\n      labels: ["type::feature"]',
            )
            .replace(
                '      labels: ["workflow::test"]',
                '      labels: ["workflow::test"]\n    - name: "Empty"\n      labels: ["nope"]',
            )
            .replace(
                '    - name: "B"',
                '    - name: "Unused"\n      labels: ["nope"]\n    - name: "B"',
            )
            + "\n",
        )
    )
    out.append(
        preview_fixture(
            "preview_default_after_other_default",
            [*rules, {"name": "a_team.yaml", "text": "team: a_team\n"}],
            p1,
            "default",
            TODAY_YAML,
        )
    )
    out.append(
        preview_fixture(
            "preview_default_before_other_default",
            [*rules, {"name": "z_team.yaml", "text": "team: z_team\n"}],
            p1,
            "default",
            TODAY_YAML,
        )
    )
    out.append(
        preview_fixture(
            "preview_removed_project_falls_back",
            [*rules, {"name": "p2.yaml", "text": P2_YAML}],
            {1: ROWS, 2: [issue(20, "opened", ["only::mine"], "Other", 1, 2)]},
            "p2",
            P2_YAML.replace("[2]", "[99]"),
        )
    )
    out.append(
        preview_fixture(
            "preview_removed_project_no_default",
            [{"name": "p2.yaml", "text": P2_YAML}],
            {2: [issue(20, "opened", ["only::mine"], "Other", 1, 2)]},
            "p2",
            P2_YAML.replace("[2]", "[99]"),
        )
    )
    out.append(
        preview_fixture(
            "preview_default_draft_also_removes_project",
            [*rules, {"name": "p2.yaml", "text": P2_YAML}],
            {1: ROWS, 2: [issue(20, "opened", ["only::mine"], "Other", 1, 2)]},
            "p2",
            P2_YAML.replace("project_ids: [2]\n", "project_ids: []\n"),
        )
    )
    out.append(
        preview_fixture(
            "preview_adding_project",
            [*rules, {"name": "p2.yaml", "text": "project_ids: [99]\n"}],
            {1: ROWS, 2: [issue(20, "opened", ["only::mine"], "Other", 1, 2)]},
            "p2",
            "project_ids: [99, 2]\n",
        )
    )
    out.append(
        preview_fixture(
            "preview_default_template",
            [{"name": "default.yaml", "text": base.DEFAULT_RULES}],
            {
                101: [
                    base.issue(1, title="Crash when saving", labels=["type::bug", "priority::1", "project::A"],
                               assignee="ann"),
                    base.issue(2, title="Add dark mode", labels=["type::feature", "project::B"]),
                    base.issue(3, title="Refactor", labels=["type::task", "project::A", "project::B"]),
                    base.issue(4, title="Plain", labels=["misc"]),
                    base.closed(5, title="Done thing", labels=["type::task", "project::A"]),
                ],
                102: [base.issue(10, project_id=102, title="Stale", labels=["type::bug", "project::A"],
                                 updated_at=base.ago(60))],
            },
            "default",
            base.DEFAULT_RULES.replace('priority::1', 'priority::urgent'),
        )
    )
    out.append(
        preview_fixture(
            "preview_no_issues",
            rules,
            {},
            "default",
            TODAY_YAML,
        )
    )
    out.append(
        preview_fixture(
            "preview_conflicting_rule_files",
            [
                {"name": "a.yaml", "text": "project_ids: [1]\nteam: a\n"},
                {"name": "b.yaml", "text": "project_ids: [1]\nteam: b\n"},
            ],
            p1,
            "c",
            "project_ids: [1]\nteam: c\n",
        )
    )
    return out


# --- store compatibility ------------------------------------------------------

TEMPLATE_DEFAULT = """\
# Template comment kept in the template only.
project_ids: []
team: "default"
classification:
  priority:
    P2:
      labels: ["priority::2"]
    P1:
      labels: ["priority::1"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"
colors:
  light:
    bug: "#fff"
"""


class StepClock(datetime):
    """``datetime`` whose ``now()`` advances by a fixed step on every call."""

    ticks = 0

    @classmethod
    def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
        StepClock.ticks += 1
        return datetime(2026, 1, 2, 3, 4, 5, 123456, tzinfo=UTC) + timedelta(
            seconds=StepClock.ticks, microseconds=StepClock.ticks * 111
        )


def tree(root: Path) -> dict[str, str]:
    return {
        path.relative_to(root).as_posix(): path.read_text(encoding="utf-8")
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


def store_compat() -> dict[str, Any]:
    StepClock.ticks = 0
    with tempfile.TemporaryDirectory() as tmp:
        template = Path(tmp) / "template"
        user = Path(tmp) / "user"
        template.mkdir()
        (template / "default.yaml").write_text(TEMPLATE_DEFAULT, encoding="utf-8")
        (template / "other.yaml").write_text("project_ids: [5]\nteam: other\n", encoding="utf-8")
        store = RuleStore(user_path=user, template_path=template)

        def revision(name: str) -> str:
            return next(s.revision for s in store.list_rule_sets()[0] if s.name == name)

        with patch("app.processor.rule_store.datetime", StepClock):
            before = python_state(store)
            rule = store.list_rule_sets()[0][0].rule
            stored = store.write("default", rule.model_copy(update={"team": "v1 é"}), revision("default"))
            store.write_text(
                "default",
                "# my comment\nteam: v2\nproject_ids: []\n",
                stored.revision,
            )
            store.create(
                "new-team",
                DomainRule(
                    team="New: team",
                    project_ids=[9],
                    colors={"light": {"bug": "#abc"}},
                ),
            )
            store.write_text("other", "project_ids: [5]\nteam: edited", revision("other"))
            store.delete("other", revision("other"))
            after = python_state(store)
        return {
            "template_files": tree(template),
            "initial": before,
            "user_files": tree(user),
            "final": after,
        }


# --- dump / validate / parse --------------------------------------------------

TRICKY = [
    "yes", "No", "123", "1.5", "1:30", "null", "~", "", "2001-01-01", "0x1f",
    "1_000", "=", "<<", "!tag", "&anchor", "*alias", "---", "...", "- dash", "-",
    "?", "? q", "a: b", "a:b", "a #c", "#c", "[x]", "{x}", "a,b", "'quoted'",
    '"dq"', "it's", "back\\slash", "tab\there", "line1\nline2", "trail ", "  lead",
    "a  double  space", "x" * 100, "word " * 30, "word '" * 30, "tab\t" + "word " * 30,
    "ünïcode wörds ü", "日本語", "😀 emoji", "\u0085 nel", "﻿ bom", "%percent",
    "@at", "`tick", "|pipe", ">gt", "key: value with colon: inside",
    "regex:^foo(?P<x>\\d+)$", "contains:ä", "a nbsp", "\x07 bell", " ",
    " trailing\n", "\n", "a\n\nb", "x \ny", "long " * 20 + "\nsecond line " * 10,
    "True", "off", "Null", "+1", "-.inf", ".5", "1e3", "0o7", "007", "08",
]

KEY_CASES = ["yes", "", "multi\nline", "k" * 130, "a: b", "- x", "plain key", "ü", "1", "true"]


def yaml_json(data: Any) -> str:
    """JSON text that is also a YAML document: YAML line breaks stay escaped."""
    text = json.dumps(data, ensure_ascii=False)
    for char in ("\x85", "\u2028", "\u2029", "\ufeff"):
        text = text.replace(char, f"\\u{ord(char):04x}")
    return text


def tricky_rule_text(strings: list[str]) -> str:
    data: dict[str, Any] = {
        "project_ids": [3, 1],
        "team": strings[0],
        "classification": {
            "type": {
                value: {"labels": [value, f"contains:{value}"], "title": [f"exact:{value}"]}
                for value in strings
            },
            **{key: {"V": {"labels": ["x"]}} for key in KEY_CASES},
        },
        "contexts": {
            "require_assignment": True,
            "rules": [{"name": value, "labels": [value], "title": []} for value in strings],
        },
        "workflow": {
            "stages": [
                {"name": value, "labels": [], "type": "active", "description": value}
                for value in strings
            ]
        },
        "validation": {
            "required_labels": {value: [value] for value in strings},
            "required_fields": {"Bug": ["assignee"], "": []},
            "stale_threshold_days": 7,
            "max_cycle_time_days": 365,
        },
        "colors": {
            "light": {"bug": "#fff"},
            "dark": {"bug": "#1A7a62"},
            "primary": "#ff512f",
            "n": 5,
            "flag": True,
            "nothing": None,
            "ratio": 1.5,
            "list": ["a", 1, {"x": "y"}, [], {}],
            "empty": {},
            "emptylist": [],
            "nested": {"deep": {"deeper": ["a b", "yes"]}},
            **{f"key {value}": value for value in strings[:20]},
        },
    }
    return yaml_json(data)


def dump_cases() -> list[dict[str, Any]]:
    texts = {
        "empty": "",
        "default_template": base.DEFAULT_RULES,
        "regex_rule": base.REGEX_RULE,
        "legacy": base.LEGACY_RULE,
        "severity_alias": base.SEVERITY_ALIAS_RULE,
        "orphans": base.ORPHAN_RULE,
        "workflow": base.WORKFLOW_RULE,
        "tricky_all": tricky_rule_text(TRICKY),
    }
    for index, value in enumerate(TRICKY):
        texts[f"tricky_{index}"] = tricky_rule_text([value])
    repo_rules = Path(__file__).resolve().parents[5] / "app" / "config" / "rules"
    for path in sorted(repo_rules.glob("*.yaml")):
        texts[f"repo_{path.stem}"] = path.read_text(encoding="utf-8")
    cases = []
    for name, text in texts.items():
        rule = parse_rule_yaml(text)
        cases.append({"name": name, "text": text, "dumped": dump_rule(rule)})
    return cases


def rule_json(**fields: Any) -> str:
    return yaml_json(fields)


def validate_cases() -> list[dict[str, Any]]:
    cases: list[tuple[str, str, dict[str, str]]] = [
        (
            "each_check",
            rule_json(
                project_ids=[7],
                classification={"type": {" ": {"labels": ["regex:("]}}},
                workflow={
                    "stages": [
                        {"name": "", "labels": ["contains:"]},
                        {"name": "A", "type": "bogus"},
                        {"name": "A"},
                    ]
                },
                validation={
                    "stale_threshold_days": 0,
                    "max_cycle_time_days": 0,
                    "required_labels": {"Bug": ["exact:"]},
                },
            ),
            {"b": rule_json(project_ids=[7, 8])},
        ),
        (
            "contexts",
            rule_json(
                contexts={
                    "rules": [
                        {"name": "X", "labels": ["regex:["], "title": ["contains:"]},
                        {"name": "X"},
                        {"name": " "},
                    ]
                }
            ),
            {},
        ),
        ("two_defaults", rule_json(), {"other": rule_json()}),
        ("two_defaults_three", rule_json(), {"a": rule_json(), "b": rule_json(), "c": rule_json(project_ids=[1])}),
        ("blank_team", rule_json(team="  ", project_ids=[1]), {}),
        ("blank_team_unicode_space", rule_json(team="　\x1c", project_ids=[1]), {}),
        ("shared_projects", rule_json(project_ids=[3, 1, 2, 3]), {"x": rule_json(project_ids=[2, 3, 9])}),
        ("clean_regex", rule_json(classification={"type": {"Go": {"title": ["regex:(?i)\\bgo\\b", "regex:^a(?P<n>b)(?P=n)$"]}}}), {}),
        ("blank_patterns", rule_json(classification={"type": {"A": {"labels": ["", "  ", "contains: ", "exact:\t", "regex: "]}}}), {}),
        (
            "colours_ok",
            rule_json(
                colors={
                    "light": {"bug": "#fff"},
                    "Dark": {"bug": "#1A7a62"},
                    "global": {"task": "#abc"},
                    "primary": "#ff512f",
                }
            ),
            {},
        ),
        (
            "colours_bad",
            rule_json(
                colors={
                    "light": {"bug": "red", "task": "#12345"},
                    "dark": {"bug": 5},
                    "global": {"epic": "#ggg"},
                    "primary": "blue",
                    "neutral": 7,
                    "listed": ["#fff"],
                }
            ),
            {},
        ),
        ("colours_group_scalar", rule_json(colors={"light": "#fff", " GLOBAL ": ["x"]}), {}),
        ("colour_newline", rule_json(colors={"primary": "#fff\n"}), {}),
    ]
    out = []
    for name, text, others in cases:
        rule = parse_rule_yaml(text)
        problems = validate_rule_set(rule, {k: parse_rule_yaml(v) for k, v in others.items()})
        out.append(
            {
                "name": name,
                "text": text,
                "others": others,
                "problems": [{"path": p.path, "message": p.message} for p in problems],
            }
        )
    return out


def parse_cases() -> list[dict[str, Any]]:
    texts = [
        "",
        "# only a comment\n",
        "[1, 2]",
        "- a\n- b\n",
        "just a scalar",
        "5",
        "team: 5",
        "classification: 5",
        "classification:\n  type:\n    Bug: 5",
        "contexts:\n  rules:\n    - labels: [a]",
        "workflow:\n  stages:\n    - labels: [a]",
        "validation:\n  stale_threshold_days: x",
        "team: ok\n",
        "a: [unclosed",
        "a: b: c",
        "---\nteam: a\n---\nteam: b\n",
    ]
    out = []
    for text in texts:
        try:
            rule = parse_rule_yaml(text)
            out.append({"text": text, "error": None, "team": rule.team})
        except RuleYamlParseError as exc:
            out.append({"text": text, "error": str(exc), "team": None})
    return out


def write(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


def main() -> None:
    FIXTURES.mkdir(exist_ok=True)
    for old in FIXTURES.glob("*.json"):
        old.unlink()
    for fixture in preview_fixtures():
        write(FIXTURES / f"{fixture['name']}.json", fixture)
        expected = fixture["expected"]
        print(
            f"{fixture['name']}: "
            + (f"ERROR={fixture['expected_error']}" if expected is None else f"projects={expected['project_ids']}")
        )
    write(HERE / "store_compat.json", store_compat())
    write(HERE / "dump_cases.json", dump_cases())
    write(HERE / "validate_cases.json", validate_cases())
    write(HERE / "parse_cases.json", parse_cases())


if __name__ == "__main__":
    main()
