"""Validation engine (The Gatekeeper) for Layer 2.

Validates issues against YAML rules and splits output.
"""

import logging
from dataclasses import dataclass
from typing import Optional

import pandas as pd

from app.processor.rule_loader import DomainRule

from app.processor.utils import has_any_label

logger = logging.getLogger(__name__)


@dataclass
class ValidationResult:
    """Result of validation with split DataFrames."""

    valid_df: pd.DataFrame
    quality_df: pd.DataFrame


class ErrorCodes:
    """Standard error codes for quality issues."""

    MISSING_LABEL = "MISSING_LABEL"
    MISSING_FIELD = "MISSING_FIELD"
    CONFLICTING_LABELS = "CONFLICTING_LABELS"
    STALE_WITHOUT_UPDATE = "STALE_WITHOUT_UPDATE"
    ORPHAN_TASK = "ORPHAN_TASK"
    EXCEEDS_CYCLE_TIME = "EXCEEDS_CYCLE_TIME"


def _require_issue_type(df: pd.DataFrame, setting: str) -> None:
    """Raise a readable error when a rule needs types but none are classified."""
    if "issue_type" not in df.columns:
        raise ValueError(
            f"{setting} needs a type classification, but the rule set defines none."
        )


def _exceeding_cycle_time(df: pd.DataFrame, rule: DomainRule | None) -> pd.DataFrame:
    """Return the rows whose cycle time exceeds the rule's limit, as quality rows."""
    if not rule or "cycle_time" not in df.columns:
        return pd.DataFrame()
    max_cycle = rule.validation.max_cycle_time_days
    flagged = df[df["cycle_time"].notna() & (df["cycle_time"] > max_cycle)].copy()
    if flagged.empty:
        return pd.DataFrame()
    flagged["error_code"] = ErrorCodes.EXCEEDS_CYCLE_TIME
    flagged["error_message"] = (
        "Cycle time "
        + flagged["cycle_time"].astype("int64").astype(str)
        + f" d exceeds {max_cycle} d"
    )
    return flagged.reset_index(drop=True)


def validate_issues(
    df: pd.DataFrame,
    rule: Optional[DomainRule] = None,
) -> ValidationResult:
    """Validate issues against domain rules.

    Collects validation hints while keeping all issues in the main output dataset.

    Note: Hygiene checks (required labels and fields, conflicting labels, orphan
    tasks) apply to OPEN issues only. Closed issues are historical records and
    pass through those checks, but a CLOSED issue whose cycle time exceeds
    ``max_cycle_time_days`` is flagged, since only a closed issue has a cycle time.

    Args:
        df: Enriched DataFrame with metrics
        rule: Domain rule configuration

    Returns:
        ValidationResult with valid_df and quality_df
    """
    if df.empty:
        return ValidationResult(valid_df=df, quality_df=pd.DataFrame())

    # Separate open and closed issues - only validate open issues
    # Closed issues are historical records; hygiene checks are not actionable
    if "state" in df.columns:
        open_df = df[df["state"] == "opened"].copy()
        closed_df = df[df["state"] != "opened"].copy()
        logger.debug(f"Validation scope: {len(open_df)} open, {len(closed_df)} closed (skipped)")
    else:
        open_df = df.copy()
        closed_df = pd.DataFrame()

    cycle_df = _exceeding_cycle_time(df, rule)

    # If no open issues to validate, return all as valid
    if open_df.empty:
        return ValidationResult(valid_df=df.copy(), quality_df=cycle_df)

    # Track validation errors per row (only for open issues)
    errors: list[tuple[int, str, str]] = []  # (index, error_code, message)

    # Validate required labels
    if rule and rule.validation.required_labels:
        _require_issue_type(open_df, "required_labels")
        for issue_type, required_prefixes in rule.validation.required_labels.items():
            type_mask = open_df["issue_type"] == issue_type
            for pattern in required_prefixes:
                missing = open_df[type_mask].apply(
                    lambda row: not has_any_label(row["labels"], [pattern]),
                    axis=1,
                )
                for idx in open_df[type_mask][missing].index:
                    errors.append((
                        idx,
                        ErrorCodes.MISSING_LABEL,
                        f"Missing required label: {pattern}",
                    ))

    # Validate required fields
    if rule and rule.validation.required_fields:
        _require_issue_type(open_df, "required_fields")
        for issue_type, required_cols in rule.validation.required_fields.items():
            type_mask = open_df["issue_type"] == issue_type
            if not type_mask.any():
                continue

            for col in required_cols:
                if col not in open_df.columns:
                    logger.warning(f"Required field '{col}' not found in DataFrame - check enrichment")
                    # Optionally fail all issues of this type? For now just log warning.
                    continue

                # Check for null, NaN, or empty string
                missing_mask = open_df[type_mask][col].isna() | (open_df[type_mask][col] == "")

                for idx in open_df[type_mask][missing_mask].index:
                    errors.append((
                        idx,
                        ErrorCodes.MISSING_FIELD,
                        f"Missing {col} (required for {issue_type})",
                    ))

    # Validate conflicting labels (e.g., both type::bug and type::feature)
    type_labels = ["type::bug", "type::feature", "type::task"]

    def count_type_labels(labels: object) -> int:
        if labels is None:
            return 0
        try:
            label_list = list(labels) if not isinstance(labels, list) else labels
        except (TypeError, ValueError):
            return 0
        return sum(
            1 for label in label_list
            if isinstance(label, str) and any(label.startswith(t) for t in type_labels)
        )

    conflict_mask = open_df["labels"].apply(lambda l: count_type_labels(l) > 1)
    for idx in open_df[conflict_mask].index:
        errors.append((
            idx,
            ErrorCodes.CONFLICTING_LABELS,
            "Issue has conflicting type labels",
        ))

    # Validate orphan tasks (parent_id refers to non-existent issue)
    # parent_id is the parent's project-scoped IID, so it is resolved against the
    # (project_id, iid) pairs of ALL issues (open + closed), not global ids.
    if "parent_id" in open_df.columns:
        task_mask = open_df["work_item_type"] == "TASK"
        has_parent = open_df["parent_id"].notna()
        known_parents = pd.MultiIndex.from_frame(df[["project_id", "iid"]])
        task_parents = pd.MultiIndex.from_arrays(
            [open_df["project_id"], open_df["parent_id"]]
        )

        orphan_mask = task_mask & has_parent & ~task_parents.isin(known_parents)
        for idx in open_df[orphan_mask].index:
            errors.append((
                idx,
                ErrorCodes.ORPHAN_TASK,
                f"Task references non-existent parent: {int(open_df.loc[idx, 'parent_id'])}",
            ))

    # Split open issues based on errors
    if errors:
        # Build quality DataFrame with error info
        quality_rows = []
        for idx, error_code, message in errors:
            row = open_df.loc[idx].to_dict()
            row["error_code"] = error_code
            row["error_message"] = message
            quality_rows.append(row)

        quality_df = pd.DataFrame(quality_rows)
    else:
        quality_df = pd.DataFrame()

    if not cycle_df.empty:
        quality_df = (
            pd.concat([quality_df, cycle_df], ignore_index=True)
            if not quality_df.empty
            else cycle_df
        )

    valid_open_df = open_df.copy()

    # Merge validated open issues with closed issues (which skip validation)
    if not closed_df.empty:
        valid_df = pd.concat([valid_open_df, closed_df], ignore_index=True)
    else:
        valid_df = valid_open_df

    logger.info(
        "Validation hints: %s issues available, %s quality rows flagged (%s closed skipped)",
        len(valid_df),
        len(quality_df),
        len(closed_df),
    )
    return ValidationResult(valid_df=valid_df, quality_df=quality_df)
