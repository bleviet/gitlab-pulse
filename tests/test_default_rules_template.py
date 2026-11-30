"""Tests for how the shipped rules template classifies issues by title."""

from pathlib import Path

import pandas as pd
import pytest

from app.processor.enricher import apply_classification
from app.processor.rule_loader import load_rule_file

TEMPLATE = (
    Path(__file__).resolve().parents[1] / "app" / "config" / "rules" / "default.yaml"
)


def _issue_type(title: str, labels: list[str] | None = None) -> str | None:
    df = pd.DataFrame({"title": [title], "labels": [labels or []]})
    result = apply_classification(df, load_rule_file(TEMPLATE))
    value = result.loc[0, "issue_type"]
    return None if pd.isna(value) else str(value)


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("fix login", "Bug"),
        ("Fixes the login", "Bug"),
        ("FIXED crash on save", "Bug"),
        ("Crashes on start", "Bug"),
        ("Bug in export", "Bug"),
        ("Error when saving", "Bug"),
        ("New feature: export", "Feature"),
        ("Enhancement for search", "Feature"),
        ("Refactoring the cache", "Task"),
        ("Task: rotate keys", "Task"),
    ],
)
def test_title_words_classify_whole_words_case_insensitively(
    title: str, expected: str
) -> None:
    assert _issue_type(title) == expected


@pytest.mark.parametrize(
    "title",
    [
        "Padding in prefix",
        "Adjust padding in the suffix and fixture",
        "Debugging output",
        "Terror of the deep",
        "Featured items",
        "Multitasking support",
        "Add dark mode",
        "Update docs",
        "Clean up",
    ],
)
def test_title_words_inside_other_words_do_not_match(title: str) -> None:
    assert _issue_type(title) is None


def test_label_only_issue_keeps_its_label_type() -> None:
    assert _issue_type("Padding in prefix", ["type::feature"]) == "Feature"


def test_title_word_of_an_earlier_row_wins_over_a_later_row_label() -> None:
    assert _issue_type("Fix login", ["type::feature"]) == "Bug"
