/**
 * Request validation that answers like FastAPI/Pydantic: HTTP 422 with
 * `{"detail": [{type, loc, msg, input}]}`. Only the cases the API can hit are
 * covered, and values are not coerced (Pydantic's lax mode accepts `"5"` for an
 * int; this does not).
 */

import type { Context } from "hono";

import { parse } from "@gitlab-pulse/core";

import { HttpError } from "./errors.js";

export const { anyDict, asObject, bool, dict, field, int, list, str } = parse;
export type Issue = parse.Issue;
export type Loc = parse.Loc;
export type Parser<T> = parse.Parser<T>;

export function fail(issues: Issue[]): never {
  throw new HttpError(422, issues);
}

/** FastAPI (`strict_content_type`) parses a body as JSON only for `application/json` and `application/*+json`. */
function isJsonContentType(header: string | undefined): boolean {
  const [type = "", subtype = ""] = (header ?? "").split(";", 1)[0]?.trim().toLowerCase().split("/") ?? [];
  return type === "application" && (subtype === "json" || subtype.endsWith("+json"));
}

/**
 * Reads the request body the way FastAPI does for a body model: an empty body
 * is missing, JSON is parsed, and any other content type (a cross-site HTML
 * form can only send `text/plain` or `application/x-www-form-urlencoded`) is
 * returned as raw text, which then fails model validation.
 */
export async function readJsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text === "") {
    return fail([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  }
  if (!isJsonContentType(c.req.header("Content-Type"))) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Expecting value";
    return fail([
      {
        type: "json_invalid",
        // V8 reports the position only in some messages; Python always has it.
        loc: ["body", Number(/position (\d+)/.exec(message)?.[1] ?? 0)],
        msg: "JSON decode error",
        input: {},
        ctx: { error: message },
      },
    ]);
  }
}

/** Parses a body with `parse`, throwing 422 for every issue found. */
export async function parseBody<T>(
  c: Context,
  parse: (obj: Record<string, unknown>, loc: Loc, issues: Issue[]) => T | undefined,
): Promise<T> {
  const raw = await readJsonBody(c);
  const issues: Issue[] = [];
  const obj = asObject(raw, ["body"], issues);
  const parsed = obj === undefined ? undefined : parse(obj, ["body"], issues);
  if (issues.length > 0 || parsed === undefined) return fail(issues);
  return parsed;
}

/** A path parameter declared `int`. */
export function intParam(name: string, raw: string | undefined): number {
  const value = raw ?? "";
  if (/^[+-]?\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return fail([
    {
      type: "int_parsing",
      loc: ["path", name],
      msg: "Input should be a valid integer, unable to parse string as an integer",
      input: value,
    },
  ]);
}

export function requiredQuery(c: Context, name: string): string {
  const value = c.req.query(name);
  if (value === undefined) {
    return fail([{ type: "missing", loc: ["query", name], msg: "Field required", input: null }]);
  }
  return value;
}

