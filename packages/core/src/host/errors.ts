/**
 * Framework-neutral errors for the host handlers and the HTTP server. The
 * statuses and messages are the contract of the rule and issue endpoints;
 * `apps/server` wraps a `HostError` in its `{"detail": ...}` envelope and the bridge hosts send it over RPC unchanged.
 */

import {
  GitLabApiError,
  GitLabRejectionError,
  ISSUE_CHANGED_MESSAGE,
  IssueChangedError,
  IssueFieldConflictError,
} from "../gitlab/client.js";
import type { IssueConflict } from "../gitlab/types.js";
import {
  InvalidRuleSetNameError,
  RevisionConflictError,
  RuleSetNotFoundError,
  RuleYamlParseError,
} from "../rules/store.js";
import type { RuleSetProblem } from "../rules/store.js";

export const CONFLICT_MESSAGE =
  "These rules were changed by someone else. Reload to see the latest version.";
export const CONFLICT_PREVIEW_MESSAGE =
  "Two rule files claim the same project, so the effect cannot " +
  "be calculated. Ask the person who maintains the rule files " +
  "to fix this.";
export const TOKEN_REQUIRED_MESSAGE =
  "A personal GitLab access token is required for this action.";
export const INSUFFICIENT_SCOPE_MESSAGE =
  "Your GitLab token can only read. Creating and changing issues needs a token with the api scope.";

const PASSTHROUGH_MESSAGES: Readonly<Record<number, string>> = {
  401: "GitLab rejected the access token.",
  403: "GitLab denied this action for your account.",
  404: "Not found in GitLab.",
};

/** An error with the HTTP status the API answers with. */
export class HostError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Rule validation problems, for a 422 that lists them. */
    readonly problems?: readonly RuleSetProblem[],
    /** The field another user changed, for a 409 from an issue write that carried `expected`. */
    readonly conflict?: IssueConflict,
  ) {
    super(message);
    this.name = "HostError";
  }
}

/** 422 for a bad argument. */
export function invalidArgument(message: string): HostError {
  return new HostError(422, message);
}

/** `_problems_error`: 422 with a summary message and the problem list. */
export function problemsError(problems: readonly RuleSetProblem[]): HostError {
  const summary = problems.length === 1 ? "1 problem needs" : `${problems.length} problems need`;
  return new HostError(
    422,
    `${summary} fixing before these rules can be saved.`,
    problems.map((p) => ({ path: p.path, message: p.message })),
  );
}

/** Maps the rule store's errors to 422, 404, and 409, as `_check_name` and the save routes do. */
export function mapStoreError(error: unknown): unknown {
  if (error instanceof InvalidRuleSetNameError) return new HostError(422, error.message);
  if (error instanceof RuleSetNotFoundError) return new HostError(404, error.message);
  if (error instanceof RevisionConflictError) return new HostError(409, CONFLICT_MESSAGE);
  if (error instanceof RuleYamlParseError) return new HostError(422, error.message);
  return error;
}

/** Maps GitLab failures to the pass-through statuses of the issue endpoints; other errors stay as they are. */
export function mapGitLabError(error: unknown): unknown {
  if (!(error instanceof GitLabApiError)) return error;
  if (error instanceof IssueChangedError) return new HostError(409, ISSUE_CHANGED_MESSAGE);
  if (error instanceof IssueFieldConflictError) {
    return new HostError(409, error.detail, undefined, error.conflict);
  }
  if (error instanceof GitLabRejectionError) return new HostError(422, error.detail);
  if (error.status === 403 && error.detail === "insufficient_scope") {
    return new HostError(403, INSUFFICIENT_SCOPE_MESSAGE);
  }
  const message = PASSTHROUGH_MESSAGES[error.status];
  return message === undefined
    ? new HostError(502, "GitLab request failed.")
    : new HostError(error.status, message);
}

export async function guarded<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw mapStoreError(error);
  }
}

export async function mapped<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw mapGitLabError(error);
  }
}
