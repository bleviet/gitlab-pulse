"""Layer 2 Processor Entry Point.

Loads processed data, enriches with metrics, validates, and outputs to analytics.
"""

import json
import logging
from pathlib import Path

import pandas as pd

from app.processor.enricher import (
    apply_classification,
    enrich_metrics,
    enrich_priority_rank,
    enrich_workflow_stage,
    explode_contexts,
)
from app.processor.rule_loader import DomainRule, RuleLoader, resolve_rules_path
from app.processor.validator import validate_issues

logger = logging.getLogger(__name__)


def process_issues(
    df: pd.DataFrame, rule: DomainRule
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Run the enrich, classify, explode, and validate pipeline for one project.

    Args:
        df: Layer 1 issues of a single project
        rule: Rule set governing the project

    Returns:
        Tuple of (valid_df, quality_df)
    """
    # Enrich with metrics
    df = enrich_metrics(df, rule)
    df = apply_classification(df, rule)
    df = enrich_priority_rank(df, rule)
    df = enrich_workflow_stage(df, rule)

    # Context explosion (Data Explosion pattern)
    df, orphan_df = explode_contexts(df, rule)

    # Validate
    result = validate_issues(df, rule)

    # Add orphan issues as MISSING_CONTEXT quality hints while keeping them
    # in the main analytics dataset.
    if not orphan_df.empty:
        orphan_valid_df = orphan_df.copy()
        orphan_valid_df["context"] = None
        orphan_valid_df["context_group"] = None
        result.valid_df = pd.concat([result.valid_df, orphan_valid_df], ignore_index=True)

        orphan_quality_df = orphan_valid_df.copy()
        orphan_quality_df["error_code"] = "MISSING_CONTEXT"
        orphan_quality_df["error_message"] = "Issue not assigned to any context/project"
        result.quality_df = pd.concat([result.quality_df, orphan_quality_df], ignore_index=True)

    return result.valid_df, result.quality_df


class Processor:
    """Layer 2 processor for domain logic and validation.

    Pipeline: Load L1 → Enrich → Validate → Write L2 (analytics + quality)
    """

    def __init__(
        self,
        data_path: Path = Path("data"),
        rules_path: Path | None = None,
    ) -> None:
        """Initialize the processor.

        Args:
            data_path: Base path for data storage
            rules_path: Path to rules configuration; defaults to the active
                rules directory (data/rules or app/config/rules)
        """
        self.processed_path = data_path / "processed"
        self.analytics_path = data_path / "analytics"
        self.analytics_path.mkdir(parents=True, exist_ok=True)

        self.rule_loader = RuleLoader(rules_path or resolve_rules_path())

    def process_all(self) -> dict[str, int]:
        """Process all projects from Layer 1 output.

        Returns:
            Dict with counts: {"valid": n, "quality": n}
        """
        all_valid: list[pd.DataFrame] = []
        all_quality: list[pd.DataFrame] = []
        failures: list[dict[str, int | str]] = []

        # Find all processed parquet files
        parquet_files = list(self.processed_path.glob("issues_*.parquet"))

        if not parquet_files:
            logger.warning("No processed data found in Layer 1 output")

        for filepath in parquet_files:
            project_id = self._extract_project_id(filepath)
            if project_id is None:
                continue

            try:
                valid_df, quality_df = self.process_project(project_id)
                if not valid_df.empty:
                    all_valid.append(valid_df)
                if not quality_df.empty:
                    all_quality.append(quality_df)
            except Exception as e:
                logger.error(f"Failed to process project {project_id}: {e}")
                failures.append({"project_id": project_id, "message": str(e)})

        # Combine and write output
        # Always write both files so stale output is cleared when the latest
        # run (e.g. after a full sync removed issues) produces no rows.
        combined_valid = pd.concat(all_valid, ignore_index=True) if all_valid else pd.DataFrame()
        self._write_parquet(combined_valid, self.analytics_path / "issues_valid.parquet")
        valid_count = len(combined_valid)

        combined_quality = pd.concat(all_quality, ignore_index=True) if all_quality else pd.DataFrame()
        self._write_parquet(combined_quality, self.analytics_path / "data_quality.parquet")
        quality_count = len(combined_quality)

        self._write_processing_errors(failures)

        logger.info(f"Processed: {valid_count} valid, {quality_count} quality issues")
        return {"valid": valid_count, "quality": quality_count}

    def process_project(self, project_id: int) -> tuple[pd.DataFrame, pd.DataFrame]:
        """Process a single project.

        Args:
            project_id: GitLab project ID

        Returns:
            Tuple of (valid_df, quality_df)
        """
        filepath = self.processed_path / f"issues_{project_id}.parquet"
        if not filepath.exists():
            logger.warning(f"No data file for project {project_id}")
            return pd.DataFrame(), pd.DataFrame()

        # Load Layer 1 data
        df = pd.read_parquet(filepath)
        logger.info(f"Loaded {len(df)} issues for project {project_id}")

        # Get rule for this project
        rule = self.rule_loader.get_rule(project_id)
        if rule is None:
            rule = self.rule_loader.get_default_rule()
            logger.debug(f"Using default rule for project {project_id}")

        try:
            return process_issues(df, rule)
        except Exception as e:
            raise RuntimeError(
                f"The rules of team '{rule.team}' could not be applied: {e}"
            ) from e

    def _extract_project_id(self, filepath: Path) -> int | None:
        """Extract project ID from filename (issues_{project_id}.parquet)."""
        try:
            name = filepath.stem  # issues_123
            return int(name.split("_")[1])
        except (IndexError, ValueError):
            return None

    def _write_processing_errors(self, failures: list[dict[str, int | str]]) -> None:
        """Write the projects dropped by this run, so the dashboard can show them."""
        filepath = self.analytics_path / "processing_errors.json"
        tmp_filepath = filepath.with_suffix(".tmp")
        ordered = sorted(failures, key=lambda failure: int(failure["project_id"]))
        tmp_filepath.write_text(json.dumps(ordered), encoding="utf-8")
        tmp_filepath.replace(filepath)

    def _write_parquet(self, df: pd.DataFrame, filepath: Path) -> None:
        """Write DataFrame to Parquet atomically."""
        tmp_filepath = filepath.with_suffix(".tmp")
        df.to_parquet(tmp_filepath, engine="pyarrow", compression="snappy")
        tmp_filepath.replace(filepath)
        logger.info(f"Wrote {len(df)} rows to {filepath}")


def main() -> None:
    """CLI entry point for the processor."""
    import argparse

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    )

    parser = argparse.ArgumentParser(description="GitLab Pulse Layer 2 Processor")
    parser.add_argument("--data-path", type=str, default="data", help="Data directory path")
    parser.add_argument(
        "--rules-path",
        type=str,
        default=None,
        help="Rules directory (defaults to data/rules when it has rule files, "
        "otherwise app/config/rules)",
    )
    args = parser.parse_args()

    processor = Processor(
        data_path=Path(args.data_path),
        rules_path=Path(args.rules_path) if args.rules_path else None,
    )

    results = processor.process_all()
    print(f"\nProcessing complete: {results['valid']} valid, {results['quality']} quality issues")


if __name__ == "__main__":
    main()
