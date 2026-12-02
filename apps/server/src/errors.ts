import { HostError } from "@insights-for-gitlab/core";

/** An error answered with the `{"detail": ...}` envelope. */
export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 415 | 422 | 502,
    readonly detail: unknown,
  ) {
    super(typeof detail === "string" ? detail : `HTTP ${status}`);
    this.name = "HttpError";
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Wraps a core `HostError` in the server's `{"detail": ...}` envelope; other errors pass through. */
export function toHttpError(error: unknown): unknown {
  if (!(error instanceof HostError)) return error;
  const status = error.status as HttpError["status"];
  return new HttpError(
    status,
    error.conflict !== undefined
      ? { message: error.message, conflict: error.conflict }
      : error.problems === undefined
        ? error.message
        : { message: error.message, problems: error.problems.map((p) => ({ path: p.path, message: p.message })) },
  );
}
