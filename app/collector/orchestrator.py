"""Ingestion Orchestrator for Layer 1 Data Acquisition.

Coordinates the full sync pipeline: REST → Raw → GraphQL → Transform → Parquet.
"""

import argparse
import logging
import os
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv
from gitlab.exceptions import GitlabGetError

from app.collector.gql_client import GqlClient
from app.collector.rest_client import RestClient
from app.collector.state import StateManager
from app.shared.schemas import RawIssue, RawLabel, RawMilestone

logger = logging.getLogger(__name__)

FAILED_SYNC = -1
SKIPPED_LOCAL_PROJECT = -2


class Orchestrator:
    """Ingestion orchestrator for the hybrid collector.

    Implements the sync algorithm:
    1. Check State → 2. Fetch REST → 3. Persist L0 → 4. Enrich GQL → 5. Transform → 6. Persist L1
    """

    def __init__(
        self,
        gitlab_url: str | None = None,
        private_token: str | None = None,
        data_path: Path = Path("data"),
    ) -> None:
        """Initialize the orchestrator.

        Args:
            gitlab_url: GitLab instance URL
            private_token: GitLab private token
            data_path: Base path for data storage
        """
        self.rest_client = RestClient(
            gitlab_url=gitlab_url,
            private_token=private_token,
            raw_data_path=data_path / "raw",
        )
        self.gql_client = GqlClient(
            gitlab_url=gitlab_url,
            private_token=private_token,
        )
        self.state_manager = StateManager(
            state_path=data_path / "state" / "sync_state.json"
        )
        self.processed_path = data_path / "processed"
        self.processed_path.mkdir(parents=True, exist_ok=True)

    def sync_project(
        self,
        project_id: int,
        project_path: str | None = None,
        full_sync: bool = False,
    ) -> int:
        """Sync issues from a single GitLab project.

        Args:
            project_id: GitLab project ID
            project_path: Full project path for GraphQL (e.g., "group/project")
            full_sync: If True, ignore incremental state and sync all issues

        Returns:
            Number of issues synced
        """
        logger.info(f"Starting sync for project {project_id}")

        # Step 1: Check State
        updated_after = None if full_sync else self.state_manager.get_last_updated(project_id)

        # Step 2 & 3: Fetch REST (also persists L0)
        issues = self.rest_client.fetch_issues(
            project_id=project_id,
            updated_after=updated_after,
            persist_raw=True,
        )

        # Always fetch milestones (lightweight, independent of issue changes)
        try:
            milestones = self.rest_client.fetch_milestones(project_id)
            if milestones:
                self._persist_milestones(project_id, milestones)
        except Exception as e:
            logger.warning(f"Failed to fetch milestones for project {project_id}: {e}")

        # Fetch labels (lightweight, independent)
        try:
             labels = self.rest_client.fetch_labels(project_id)
             if labels:
                 self._persist_labels(project_id, labels)
        except Exception as e:
            logger.warning(f"Failed to fetch labels for project {project_id}: {e}")

        if not issues:
            if full_sync:
                filepath = self.processed_path / f"issues_{project_id}.parquet"
                filepath.unlink(missing_ok=True)
                logger.info(
                    f"Full sync returned no issues for project {project_id}; "
                    f"removed {filepath}"
                )
            else:
                logger.info(f"No new issues found for project {project_id}")
            return 0

        # Step 4: Enrich with GraphQL (hierarchy)
        if not project_path:
            try:
                project_path = self.rest_client.get_project_path(project_id)
            except Exception as e:
                logger.warning(f"Could not fetch project path for {project_id}, skipping hierarchy: {e}")

        if project_path:
            iids = [issue.iid for issue in issues]
            hierarchy = self.gql_client.fetch_hierarchy(project_path, iids)

            for issue in issues:
                if issue.iid in hierarchy:
                    h = hierarchy[issue.iid]
                    issue.work_item_type = h.get("work_item_type", "ISSUE")
                    issue.parent_id = h.get("parent_id")
                    issue.child_ids = h.get("child_ids", [])

        # Step 5 & 6: Transform and Persist L1
        self._persist_processed(project_id, issues, full_sync)

        # Update state
        max_updated = max(issue.updated_at for issue in issues)
        self.state_manager.update_project(
            project_id=project_id,
            last_updated_at=max_updated,
            issue_count=len(issues),
        )

        logger.info(f"Synced {len(issues)} issues for project {project_id}")
        return len(issues)

    def sync_all(
        self,
        project_ids: list[int] | None = None,
        full_sync: bool = False,
    ) -> dict[int, int]:
        """Sync issues from multiple projects.

        Args:
            project_ids: List of project IDs (default: from PROJECT_IDS env var)
            full_sync: If True, ignore incremental state

        Returns:
            Dict mapping project_id to issue count
        """
        if project_ids is None:
            env_projects = os.environ.get("PROJECT_IDS", "")
            if env_projects:
                project_ids = [int(p.strip()) for p in env_projects.split(",")]
            else:
                # Fall back to previously synced projects from state file
                project_ids = self.state_manager.get_tracked_projects()
                if project_ids:
                    logger.info(f"Using {len(project_ids)} projects from sync state")
                else:
                    raise ValueError(
                        "No PROJECT_IDS environment variable and no previously synced projects. "
                        "Please set PROJECT_IDS or use --project-ids flag for initial sync."
                    )

        results: dict[int, int] = {}
        for project_id in project_ids:
            try:
                count = self.sync_project(project_id, full_sync=full_sync)
                results[project_id] = count
            except GitlabGetError as e:
                if self._should_skip_missing_project(project_id, e):
                    results[project_id] = SKIPPED_LOCAL_PROJECT
                    continue

                logger.error(f"Failed to sync project {project_id}: {e}")
                results[project_id] = FAILED_SYNC
                self.state_manager.record_project_error(project_id, str(e))
            except Exception as e:
                logger.error(f"Failed to sync project {project_id}: {e}")
                results[project_id] = FAILED_SYNC
                self.state_manager.record_project_error(project_id, str(e))

        if full_sync:
            self.state_manager.record_full_sync(datetime.now(UTC))

        return results

    def _should_skip_missing_project(
        self,
        project_id: int,
        error: GitlabGetError,
    ) -> bool:
        """Return True when a missing remote project should be treated as local-only.

        Synthetic test data is seeded directly into `data/processed/` without
        creating a matching GitLab project. If the user leaves those seeded IDs in
        `PROJECT_IDS`, the collector should preserve the local data and continue
        syncing real projects instead of reporting a hard failure.
        """
        if error.response_code != 404:
            return False

        local_issues_path = self.processed_path / f"issues_{project_id}.parquet"
        if not local_issues_path.exists():
            return False

        logger.warning(
            "Skipping project %s: remote GitLab project was not found, but local "
            "processed data already exists at %s. This usually means the project "
            "ID came from synthetic seeded data rather than a live GitLab project.",
            project_id,
            local_issues_path,
        )
        return True

    def _persist_processed(
        self,
        project_id: int,
        issues: list[RawIssue],
        full_sync: bool = False,
    ) -> None:
        """Persist validated issues to Parquet (Layer 1 output).

        Incremental syncs upsert into the existing file. A full sync replaces
        it, which is the only way issues deleted in GitLab are dropped.

        Args:
            project_id: GitLab project ID
            issues: Issues to persist
            full_sync: If True, replace the existing file instead of merging
        """
        filepath = self.processed_path / f"issues_{project_id}.parquet"

        # Convert to DataFrame
        new_df = pd.DataFrame([issue.model_dump() for issue in issues])

        # Ensure datetime columns are properly typed in new data
        datetime_cols = ["created_at", "updated_at", "closed_at", "milestone_due_date", "milestone_start_date"]
        for col in datetime_cols:
            if col in new_df.columns:
                # Force to datetime, coercing errors, ensuring UTC
                new_df[col] = pd.to_datetime(new_df[col], utc=True)

        # Merge with existing data (upsert on id) unless this is a full sync
        if filepath.exists() and not full_sync:
            existing_df = pd.read_parquet(filepath)
            
            # Align columns: Ensure new_df has all columns from existing_df to avoid concat warnings
            # about empty/NA columns being treated differently
            for col in existing_df.columns:
                if col not in new_df.columns:
                    new_df[col] = None
            
            # Explicitly cast all-NA columns in new_df to match existing_df types where possible
            for col in new_df.columns:
                if col in existing_df.columns and new_df[col].isna().all():
                    with suppress(Exception):
                        new_df[col] = new_df[col].astype(existing_df[col].dtype)

            combined_df = pd.concat([existing_df, new_df], ignore_index=True)
            combined_df = combined_df.drop_duplicates(subset=["id"], keep="last")
        else:
            combined_df = new_df

        # Atomic write
        tmp_filepath = filepath.with_suffix(".tmp")
        combined_df.to_parquet(tmp_filepath, engine="pyarrow", compression="snappy")
        tmp_filepath.replace(filepath)

        logger.info(f"Persisted {len(issues)} issues to {filepath}")

    def _persist_milestones(
        self,
        project_id: int,
        milestones: list[RawMilestone],
    ) -> None:
        """Persist milestones to Parquet (Layer 1 output).

        Replaces entire file (milestones are lightweight, no incremental needed).
        """
        filepath = self.processed_path / f"milestones_{project_id}.parquet"

        # Convert to DataFrame
        df = pd.DataFrame([ms.model_dump() for ms in milestones])

        # Ensure datetime columns are properly typed
        for col in ["due_date", "start_date", "created_at", "updated_at"]:
            if col in df.columns:
                df[col] = pd.to_datetime(df[col], utc=True)

        # Atomic write (full replace)
        tmp_filepath = filepath.with_suffix(".tmp")
        df.to_parquet(tmp_filepath, engine="pyarrow", compression="snappy")
        tmp_filepath.replace(filepath)

        logger.info(f"Persisted {len(milestones)} milestones to {filepath}")

    def _persist_labels(
        self,
        project_id: int,
        labels: list[RawLabel],
    ) -> None:
        """Persist labels to Parquet (Layer 1 output).

        Replaces entire file.
        """
        filepath = self.processed_path / f"labels_{project_id}.parquet"

        # Convert to DataFrame
        df = pd.DataFrame([label.model_dump() for label in labels])

        # Atomic write
        tmp_filepath = filepath.with_suffix(".tmp")
        df.to_parquet(tmp_filepath, engine="pyarrow", compression="snappy")
        tmp_filepath.replace(filepath)

        logger.info(f"Persisted {len(labels)} labels to {filepath}")


def main() -> None:
    """CLI entry point for the collector."""
    load_dotenv()


    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    )

    parser = argparse.ArgumentParser(description="GitLab Pulse Data Collector")
    parser.add_argument("--project-ids", type=str, help="Comma-separated project IDs")
    parser.add_argument("--full-sync", action="store_true", help="Ignore incremental state")
    parser.add_argument("--data-path", type=str, default="data", help="Data directory path")
    args = parser.parse_args()

    orchestrator = Orchestrator(data_path=Path(args.data_path))

    project_ids = None
    if args.project_ids:
        project_ids = [int(p.strip()) for p in args.project_ids.split(",")]

    results = orchestrator.sync_all(project_ids=project_ids, full_sync=args.full_sync)

    print("\nSync Results:")
    for project_id, count in results.items():
        if count == SKIPPED_LOCAL_PROJECT:
            status = "SKIPPED (local seeded data)"
        elif count == FAILED_SYNC:
            status = "FAILED"
        else:
            status = f"{count} issues"
        print(f"  Project {project_id}: {status}")


if __name__ == "__main__":
    main()
