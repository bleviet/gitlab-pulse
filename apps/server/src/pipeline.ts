/**
 * Admin pipeline jobs on top of `PulseEngine`. The Python server ran the
 * collector and the processor as subprocesses under one lock
 * (`_pipeline_lock`); the engine has one pipeline, so `run/collector` is a
 * sync and `run/processor` re-derives the dashboard from stored data.
 */

import type { PulseEngine, SyncSummary } from "@gitlab-pulse/core";

import { errorText } from "./errors.js";

export interface AdminJobResponse {
  step: string;
  returncode: number;
  stdout: string;
  stderr: string;
  success: boolean;
}

/** Runs one task at a time, in call order. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** Mirrors the "Sync Results" listing the Python collector prints. */
export function summaryText(summary: SyncSummary): string {
  const lines = ["Sync Results:"];
  for (const id of summary.synced_projects) lines.push(`  Project ${id}: synced`);
  for (const id of summary.skipped_projects) lines.push(`  Project ${id}: SKIPPED (unchanged or local seeded data)`);
  for (const failure of summary.failed_projects) {
    lines.push(`  Project ${failure.project_id}: FAILED (${failure.error})`);
  }
  lines.push(
    `Updated ${summary.updated_issues} issues, deleted ${summary.deleted_issues}, ` +
      `full check on ${summary.reconciled_projects.length} projects.`,
  );
  return `${lines.join("\n")}\n`;
}

export class PipelineJobs {
  private readonly lock = new Mutex();

  constructor(private readonly engine: PulseEngine) {}

  /** Serializes `task` with every other pipeline job. */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.lock.run(task);
  }

  /**
   * `POST /api/admin/run/collector`: a sync; a thrown error is a failed job
   * (returncode 1). With `projectIds` only those projects sync, without reconcile.
   */
  runCollector(projectIds?: number[]): Promise<AdminJobResponse> {
    return this.exclusive(async () => {
      const step = "Collector (L1)";
      try {
        const summary = await this.engine.sync(projectIds === undefined ? {} : { projectIds });
        return { step, returncode: 0, stdout: summaryText(summary), stderr: "", success: true };
      } catch (error) {
        return { step, returncode: 1, stdout: "", stderr: errorText(error), success: false };
      }
    });
  }

  /** `POST /api/admin/run/processor` and the step after every rule write. */
  runProcessor(): Promise<AdminJobResponse> {
    return this.exclusive(async () => {
      const step = "Processor (L2)";
      try {
        this.engine.reprocess();
        return {
          step,
          returncode: 0,
          stdout: "Dashboard data re-derived from stored issues and the active rules.\n",
          stderr: "",
          success: true,
        };
      } catch (error) {
        return { step, returncode: 1, stdout: "", stderr: errorText(error), success: false };
      }
    });
  }
}
