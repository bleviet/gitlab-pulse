/**
 * Request-body parsers that report problems the way FastAPI/Pydantic does
 * (`{type, loc, msg, input}`). Only the cases the API can hit are covered, and
 * values are not coerced (Pydantic's lax mode accepts `"5"` for an int; this
 * does not). Shared by `apps/server` (HTTP bodies) and the host handlers
 * (bridge arguments).
 */

export type Loc = (string | number)[];

export interface Issue {
  type: string;
  loc: Loc;
  msg: string;
  input: unknown;
  ctx?: Record<string, unknown>;
}

export type Parser<T> = (value: unknown, loc: Loc, issues: Issue[]) => T | undefined;

function typeIssue(type: string, msg: string, loc: Loc, value: unknown, issues: Issue[]): undefined {
  issues.push({ type, loc, msg, input: value });
  return undefined;
}

export const str: Parser<string> = (value, loc, issues) =>
  typeof value === "string"
    ? value
    : typeIssue("string_type", "Input should be a valid string", loc, value, issues);

export const int: Parser<number> = (value, loc, issues) =>
  typeof value === "number" && Number.isInteger(value)
    ? value
    : typeIssue("int_type", "Input should be a valid integer", loc, value, issues);

export const bool: Parser<boolean> = (value, loc, issues) =>
  typeof value === "boolean"
    ? value
    : typeIssue("bool_type", "Input should be a valid boolean", loc, value, issues);

export function list<T>(item: Parser<T>): Parser<T[]> {
  return (value, loc, issues) => {
    if (!Array.isArray(value)) {
      return typeIssue("list_type", "Input should be a valid list", loc, value, issues);
    }
    const out: T[] = [];
    let ok = true;
    value.forEach((entry: unknown, index) => {
      const parsed = item(entry, [...loc, index], issues);
      if (parsed === undefined) ok = false;
      else out.push(parsed);
    });
    return ok ? out : undefined;
  };
}

export function dict<T>(item: Parser<T>): Parser<Record<string, T>> {
  return (value, loc, issues) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return typeIssue("dict_type", "Input should be a valid dictionary", loc, value, issues);
    }
    // No prototype, so a `__proto__` key stays an ordinary entry.
    const out: Record<string, T> = Object.create(null) as Record<string, T>;
    let ok = true;
    for (const [key, entry] of Object.entries(value)) {
      const parsed = item(entry, [...loc, key], issues);
      if (parsed === undefined) ok = false;
      else out[key] = parsed;
    }
    return ok ? out : undefined;
  };
}

/** `dict[str, Any]`. */
export const anyDict: Parser<Record<string, unknown>> = (value, loc, issues) =>
  dict<unknown>((v) => v)(value, loc, issues);

/** The `input` of a model that is not an object. */
export function asObject(value: unknown, loc: Loc, issues: Issue[]): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return typeIssue(
    "model_attributes_type",
    "Input should be a valid dictionary or object to extract fields from",
    loc,
    value,
    issues,
  );
}

/** Reads `key`; a missing key yields `fallback` when given, else a `missing` issue. */
export function field<T>(
  obj: Record<string, unknown>,
  key: string,
  loc: Loc,
  issues: Issue[],
  parser: Parser<T>,
  fallback?: () => T,
): T | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (fallback !== undefined) return fallback();
    issues.push({ type: "missing", loc: [...loc, key], msg: "Field required", input: obj });
    return undefined;
  }
  return parser(value, [...loc, key], issues);
}

