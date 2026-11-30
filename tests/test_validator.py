"""Unit tests for Layer 2 Validator."""

import pandas as pd
import pytest

from app.dashboard.utils import compute_quality_summary
from app.processor.enricher import apply_classification, enrich_metrics
from app.processor.rule_loader import DomainRule, LabelMappings, ValidationConfig
from app.processor.validator import ErrorCodes, validate_issues


@pytest.fixture
def sample_rule() -> DomainRule:
    """Create a sample domain rule for testing."""
    return DomainRule(
        project_ids=[101],
        team="test-team",
        label_mappings=LabelMappings(
            type={
                "type::bug": "Bug",
                "type::feature": "Feature",
                "type::task": "Task",
            },
            impact={
                "impact::high": "High",
                "impact::low": "Low",
            },
        ),
        validation=ValidationConfig(
            required_labels={"Bug": ["contains:impact::"]},
            stale_threshold_days=30,
        ),
    )


@pytest.fixture
def sample_issues_df() -> pd.DataFrame:
    """Create a sample DataFrame with test issues."""
    return pd.DataFrame([
        {
            "id": 1,
            "iid": 1,
            "project_id": 101,
            "title": "Perfect bug",
            "state": "opened",
            "created_at": pd.Timestamp("2024-01-01", tz="UTC"),
            "updated_at": pd.Timestamp("2024-01-15", tz="UTC"),
            "closed_at": None,
            "labels": ["type::bug", "impact::high"],
            "work_item_type": "ISSUE",
            "parent_id": None,
        },
        {
            "id": 2,
            "iid": 2,
            "project_id": 101,
            "title": "Bug missing impact",
            "state": "opened",
            "created_at": pd.Timestamp("2024-01-01", tz="UTC"),
            "updated_at": pd.Timestamp("2024-01-15", tz="UTC"),
            "closed_at": None,
            "labels": ["type::bug"],  # Missing impact
            "work_item_type": "ISSUE",
            "parent_id": None,
        },
        {
            "id": 3,
            "iid": 3,
            "project_id": 101,
            "title": "Feature (valid)",
            "state": "closed",
            "created_at": pd.Timestamp("2024-01-01", tz="UTC"),
            "updated_at": pd.Timestamp("2024-01-10", tz="UTC"),
            "closed_at": pd.Timestamp("2024-01-08", tz="UTC"),
            "labels": ["type::feature"],
            "work_item_type": "ISSUE",
            "parent_id": None,
        },
        {
            "id": 4,
            "iid": 4,
            "project_id": 101,
            "title": "Conflicting labels",
            "state": "opened",
            "created_at": pd.Timestamp("2024-01-01", tz="UTC"),
            "updated_at": pd.Timestamp("2024-01-15", tz="UTC"),
            "closed_at": None,
            "labels": ["type::bug", "type::feature"],  # Conflict!
            "work_item_type": "ISSUE",
            "parent_id": None,
        },
    ])


class TestEnricher:
    """Tests for the enricher module."""

    def test_enrich_metrics_adds_age_days(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that age_days is calculated correctly."""
        result = enrich_metrics(sample_issues_df, sample_rule)
        assert "age_days" in result.columns
        assert result["age_days"].notna().all()

    def test_enrich_metrics_adds_cycle_time(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that cycle_time is calculated for closed issues."""
        result = enrich_metrics(sample_issues_df, sample_rule)
        assert "cycle_time" in result.columns
        # Only closed issue (id=3) should have cycle_time
        closed_row = result[result["id"] == 3]
        assert closed_row["cycle_time"].notna().all()


    def test_apply_label_mappings(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that classification rules are applied correctly."""
        result = apply_classification(sample_issues_df, sample_rule)
        assert "issue_type" in result.columns
        assert "team" in result.columns

        # Check specific mappings
        bug_row = result[result["id"] == 1]
        assert bug_row["issue_type"].iloc[0] == "Bug"
        assert bug_row["impact"].iloc[0] == "High"

    def test_legacy_severity_classification_migrates_to_impact(
        self, sample_issues_df: pd.DataFrame
    ) -> None:
        """Legacy classification.severity YAML rules map into the impact column."""
        legacy_rule = DomainRule.model_validate(
            {
                "team": "legacy",
                "classification": {
                    "severity": {"High": {"labels": ["impact::high"]}},
                },
            }
        )
        assert "impact" in legacy_rule.classification
        assert "severity" not in legacy_rule.classification
        result = apply_classification(sample_issues_df, legacy_rule)
        assert result[result["id"] == 1]["impact"].iloc[0] == "High"


class TestValidator:
    """Tests for the validator module."""

    def test_validate_perfect_bug_passes(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that a properly labeled bug passes validation."""
        enriched = enrich_metrics(sample_issues_df, sample_rule)
        enriched = apply_classification(enriched, sample_rule)

        result = validate_issues(enriched, sample_rule)

        # Issue 1 (perfect bug) should be valid
        assert 1 in result.valid_df["id"].values

    def test_validate_missing_impact_fails(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that a bug without impact is flagged while staying in the valid dataset."""
        enriched = enrich_metrics(sample_issues_df, sample_rule)
        enriched = apply_classification(enriched, sample_rule)

        result = validate_issues(enriched, sample_rule)

        # Issue 2 (missing impact) should be in quality
        assert 2 in result.valid_df["id"].values
        assert 2 in result.quality_df["id"].values
        error_row = result.quality_df[result.quality_df["id"] == 2]
        assert error_row["error_code"].iloc[0] == ErrorCodes.MISSING_LABEL
        assert error_row["error_message"].iloc[0] == "Missing required label: contains:impact::"

    def test_validate_missing_required_field_message(
        self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule
    ) -> None:
        """A missing required field names the field and the type that requires it."""
        sample_rule.validation.required_fields = {"Bug": ["milestone"]}
        enriched = apply_classification(enrich_metrics(sample_issues_df, sample_rule), sample_rule)
        enriched["milestone"] = None

        quality = validate_issues(enriched, sample_rule).quality_df

        flagged = quality[quality["error_code"] == ErrorCodes.MISSING_FIELD]
        assert set(flagged["id"]) == {1, 2, 4}
        assert set(flagged["error_message"]) == {"Missing milestone (required for Bug)"}

    def test_validate_conflicting_labels_fails(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that conflicting labels are flagged while staying in the valid dataset."""
        enriched = enrich_metrics(sample_issues_df, sample_rule)
        enriched = apply_classification(enriched, sample_rule)

        result = validate_issues(enriched, sample_rule)

        # Issue 4 (conflicting labels) should be in quality
        assert 4 in result.valid_df["id"].values
        assert 4 in result.quality_df["id"].values
        # Check that CONFLICTING_LABELS error is present for this issue
        issue_4_errors = result.quality_df[result.quality_df["id"] == 4]["error_code"].tolist()
        assert ErrorCodes.CONFLICTING_LABELS in issue_4_errors

    def test_validate_feature_passes(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Test that a feature (no impact required) passes validation."""
        enriched = enrich_metrics(sample_issues_df, sample_rule)
        enriched = apply_classification(enriched, sample_rule)

        result = validate_issues(enriched, sample_rule)

        # Issue 3 (feature) should be valid
        assert 3 in result.valid_df["id"].values

    def test_quality_summary_uses_distinct_issue_ids(self, sample_issues_df: pd.DataFrame, sample_rule: DomainRule) -> None:
        """Quality score math should count hinted issues once even with multiple quality rows."""
        enriched = enrich_metrics(sample_issues_df, sample_rule)
        enriched = apply_classification(enriched, sample_rule)

        result = validate_issues(enriched, sample_rule)
        duplicate_hint = result.quality_df[result.quality_df["id"] == 4].copy()
        duplicate_hint["error_code"] = ErrorCodes.ORPHAN_TASK
        duplicate_hint["error_message"] = "Duplicate hint for scoring test"
        quality_df = pd.concat([result.quality_df, duplicate_hint], ignore_index=True)

        summary = compute_quality_summary(result.valid_df, quality_df)

        assert summary["total_issues"] == 4
        assert summary["flagged_issues"] == 2
        assert summary["clean_issues"] == 2
        assert summary["score"] == 50.0


class TestCycleTime:
    """max_cycle_time_days flags closed issues; an open issue has no cycle time."""

    @staticmethod
    def _closed_issue(issue_id: int, days: int, state: str = "closed") -> dict[str, object]:
        created = pd.Timestamp("2024-01-01", tz="UTC")
        return {
            "id": issue_id,
            "iid": issue_id,
            "project_id": 101,
            "title": f"Issue {issue_id}",
            "state": state,
            "created_at": created,
            "updated_at": created,
            "closed_at": created + pd.Timedelta(days=days),
            "labels": ["type::feature"],
            "work_item_type": "ISSUE",
            "parent_id": None,
        }

    def _validate(self, rows: list[dict[str, object]], limit: int) -> pd.DataFrame:
        rule = DomainRule(
            project_ids=[101],
            team="t",
            validation=ValidationConfig(max_cycle_time_days=limit),
        )
        enriched = apply_classification(enrich_metrics(pd.DataFrame(rows), rule), rule)
        return validate_issues(enriched, rule).quality_df

    def test_closed_issue_over_the_limit_is_flagged(self) -> None:
        quality = self._validate([self._closed_issue(1, 140), self._closed_issue(2, 90)], 90)
        assert quality["id"].tolist() == [1]
        assert quality["error_code"].tolist() == [ErrorCodes.EXCEEDS_CYCLE_TIME]
        assert quality["error_message"].tolist() == ["Cycle time 140 d exceeds 90 d"]

    def test_flagged_when_every_issue_is_closed(self) -> None:
        quality = self._validate([self._closed_issue(1, 5)], 3)
        assert quality["error_code"].tolist() == [ErrorCodes.EXCEEDS_CYCLE_TIME]

    def test_open_issue_is_never_flagged(self) -> None:
        open_issue = self._closed_issue(1, 0)
        open_issue.update(state="opened", closed_at=None)
        assert self._validate([open_issue, self._closed_issue(2, 1)], 90).empty


def _hierarchy_df(parent_ids: list[int | None]) -> pd.DataFrame:
    """Real-shaped data: global ids are far from IIDs; parent_id is a parent IID."""
    base = {
        "project_id": 101,
        "state": "opened",
        "created_at": pd.Timestamp("2024-01-01", tz="UTC"),
        "updated_at": pd.Timestamp("2024-01-15", tz="UTC"),
        "closed_at": None,
        "labels": ["type::task"],
    }
    rows = [
        {**base, "id": 900001, "iid": 1, "title": "Parent", "work_item_type": "ISSUE", "parent_id": None},
        {**base, "id": 900002, "iid": 2, "title": "Other", "work_item_type": "ISSUE", "parent_id": None},
    ]
    for offset, parent in enumerate(parent_ids):
        rows.append(
            {**base, "id": 900010 + offset, "iid": 10 + offset, "title": f"Task {offset}",
             "work_item_type": "TASK", "parent_id": parent}
        )
    return pd.DataFrame(rows)


class TestOrphanTask:
    """parent_id holds the parent's project-scoped IID, not its global id."""

    def _orphans(self, df: pd.DataFrame, rule: DomainRule) -> pd.DataFrame:
        enriched = apply_classification(enrich_metrics(df, rule), rule)
        quality = validate_issues(enriched, rule).quality_df
        if quality.empty:
            return quality
        return quality[quality["error_code"] == ErrorCodes.ORPHAN_TASK]

    def test_task_with_existing_parent_iid_is_not_orphan(self, sample_rule: DomainRule) -> None:
        assert self._orphans(_hierarchy_df([1, 2]), sample_rule).empty

    def test_task_with_missing_parent_iid_is_orphan(self, sample_rule: DomainRule) -> None:
        orphans = self._orphans(_hierarchy_df([1, 99999]), sample_rule)
        assert orphans["id"].tolist() == [900011]
        assert orphans["error_message"].iloc[0] == "Task references non-existent parent: 99999"

    def test_float_parent_column_shows_a_whole_number(self, sample_rule: DomainRule) -> None:
        orphans = self._orphans(_hierarchy_df([1, 99999, None]), sample_rule)
        assert orphans["error_message"].tolist() == ["Task references non-existent parent: 99999"]

    def test_float_parent_column_matches_iid(self, sample_rule: DomainRule) -> None:
        """A parent-less row makes parent_id a float column; 1.0 must still match iid 1."""
        assert self._orphans(_hierarchy_df([1, None]), sample_rule).empty

    def test_parent_iid_is_scoped_to_the_same_project(self, sample_rule: DomainRule) -> None:
        df = _hierarchy_df([1])
        df.loc[df["work_item_type"] == "TASK", "project_id"] = 202
        assert self._orphans(df, sample_rule)["id"].tolist() == [900010]

    def test_global_id_does_not_satisfy_parent_reference(self, sample_rule: DomainRule) -> None:
        orphans = self._orphans(_hierarchy_df([900001]), sample_rule)
        assert orphans["id"].tolist() == [900010]
