"""Print what the Python ``RuleStore`` reports for a rules directory.

Run from the repository root:

    uv run python packages/core/tests/golden/preview/check_store.py <rules_dir> [<template_dir>]

Used by ``store.test.ts`` to check that files written by the TypeScript
``RuleStore`` (including ``.history`` snapshots) are listed and readable by the
Python store, and by ``generate.py`` to record the Python view of its fixtures.
"""

import json
import sys
import tempfile
from pathlib import Path
from typing import Any

from app.processor.rule_store import RuleStore


def python_state(store: RuleStore) -> dict[str, Any]:
    """Revisions and versions a Python ``RuleStore`` reports."""
    rule_sets, errors = store.list_rule_sets()
    versions = {s.name: store.list_versions(s.name) for s in rule_sets}
    return {
        "revisions": {s.name: s.revision for s in rule_sets},
        "teams": {s.name: s.rule.team for s in rule_sets},
        "errors": sorted(errors),
        "source": store.source,
        "versions": {
            name: [
                {
                    "id": v.id,
                    "kind": v.kind,
                    "saved_at": v.saved_at.isoformat() if v.saved_at else None,
                    "team": store.read_version(name, v.id).team,
                }
                for v in items
            ]
            for name, items in versions.items()
        },
    }


def main() -> None:
    user = Path(sys.argv[1])
    with tempfile.TemporaryDirectory() as empty:
        template = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(empty)
        print(json.dumps(python_state(RuleStore(user_path=user, template_path=template))))


if __name__ == "__main__":
    main()
