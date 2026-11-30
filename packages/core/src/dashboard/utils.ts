/**
 * Data-normalization and quality-hint helpers. Port of the parts of
 * `app/dashboard/utils.py` and the private coercion helpers of
 * `app/dashboard/service.py` that the dashboard payload uses.
 *
 * Values arrive from SQLite/JSON rather than Parquet, so "missing" is `null`,
 * `undefined`, or `NaN` (pandas also has `NA`/`NaT`, which do not occur here).
 */

import { parseUtcMs } from "../rules/enricher.js";

export const SIGNAL_UNASSIGNED_OWNER = "UNASSIGNED_OWNER";
export const SIGNAL_MISSING_MILESTONE = "MISSING_MILESTONE";
export const SIGNAL_MIXED_CLASSIFICATION = "MIXED_CLASSIFICATION";

/**
 * Validator findings shown as hints. `CONFLICTING_LABELS` is left out: the
 * mixed classification hint already covers every issue it flags.
 */
export const SURFACED_FINDING_CODES: readonly string[] = [
  "MISSING_LABEL",
  "MISSING_FIELD",
  "ORPHAN_TASK",
  "EXCEEDS_CYCLE_TIME",
  "MISSING_CONTEXT",
];

export interface IssueFinding {
  code: string;
  message: string;
}

/**
 * Built-in signals that a rule-based `MISSING_FIELD` finding for the same field
 * replaces, keyed by the field name in the finding message.
 */
const BUILTIN_FIELD_SIGNALS: Readonly<Record<string, string>> = {
  assignee: SIGNAL_UNASSIGNED_OWNER,
  milestone: SIGNAL_MISSING_MILESTONE,
};
const MISSING_FIELD_MESSAGE = /^Missing (\w+) \(required for /;

const CLASSIFICATION_GROUPS: readonly (readonly [string, string])[] = [
  ["type::", "Mixed type labels"],
  ["impact::", "Mixed impact labels"],
  ["severity::", "Mixed impact labels"],
  ["priority::", "Mixed priority labels"],
];

const MISSING_LABEL_TEXT = new Set(["", "nan", "none", "<na>"]);
const UNASSIGNED_TEXT = new Set(["", "nan", "<NA>", "None"]);

/** True for `null`, `undefined`, and `NaN` (`_is_missing` in service.py). */
export function isMissing(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "number" && Number.isNaN(value));
}

/** Compares strings by Unicode code point, like Python's `sorted`. */
export function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return left.length - right.length;
}

/** `int(value)` where it succeeds, else null (`_to_opt_int`). */
export function toOptInt(value: unknown): number | null {
  if (isMissing(value)) {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  return null;
}

/** Stripped string, or null for missing and `none`-like text (`_to_opt_str`). */
export function toOptStr(value: unknown): string | null {
  if (isMissing(value)) {
    return null;
  }
  const text = String(value).trim();
  return ["", "none", "nan", "<na>", "nat"].includes(text.toLowerCase()) ? null : text;
}

/** Integers of an array value; entries that do not parse are dropped. */
export function toIntList(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: number[] = [];
  for (const item of value as unknown[]) {
    const parsed = toOptInt(item);
    if (parsed !== null) {
      result.push(parsed);
    }
  }
  return result;
}

/**
 * Formats epoch milliseconds like Python's `datetime.isoformat()` for a UTC
 * value: `2025-03-01T12:00:00+00:00`, with a fraction only when non-zero.
 */
export function isoUtc(ms: number): string {
  const iso = new Date(ms).toISOString();
  const fraction = iso.slice(20, 23);
  return `${iso.slice(0, 19)}${fraction === "000" ? "" : `.${fraction}000`}+00:00`;
}

/** Normalizes a timestamp string or `Date` to UTC ISO, or null (`_to_iso_utc`). */
export function toIsoUtc(value: unknown): string | null {
  if (isMissing(value)) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : isoUtc(value.getTime());
  }
  if (typeof value !== "string") {
    return null;
  }
  try {
    return isoUtc(parseUtcMs(value));
  } catch {
    return null;
  }
}

/** Normalizes one assignee value for display and filtering. */
export function normalizeAssigneeLabel(value: unknown): string {
  if (isMissing(value)) {
    return "Unassigned";
  }
  const text = String(value).trim();
  return UNASSIGNED_TEXT.has(text) ? "Unassigned" : text;
}

/** Normalizes assignee values for display and filtering. */
export function normalizeAssigneeLabels(values: readonly unknown[]): string[] {
  return values.map(normalizeAssigneeLabel);
}

function cleanLabels(values: readonly unknown[]): string[] {
  return values
    .map((value) => String(value).trim())
    .filter((text) => !MISSING_LABEL_TEXT.has(text.toLowerCase()));
}

/**
 * Normalizes labels into a clean list. Arrays are the normal input. Strings
 * handle the legacy numpy-style form (`"['a' 'b']"`): two or more quoted
 * values are split out, and a single quoted value counts only inside
 * brackets. Python also evaluates other list literals with `ast.literal_eval`;
 * those are not supported and fall back to the raw string.
 */
export function normalizeIssueLabels(raw: unknown): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  if (Array.isArray(raw)) {
    return cleanLabels(raw as unknown[]);
  }

  const text = String(raw).trim();
  if (["", "nan", "none", "[]", "<na>"].includes(text.toLowerCase())) {
    return [];
  }

  const quoted = [...text.matchAll(/'([^']+)'|"([^"]+)"/g)].map(
    (match) => match[1] ?? match[2] ?? "",
  );
  if (quoted.length > 1) {
    return cleanLabels(quoted);
  }
  if (quoted.length === 1 && /^[[(].*[\])]$/s.test(text)) {
    return cleanLabels(quoted);
  }
  return [text];
}

/** Describes conflicting classification labels carried by an issue. */
export function mixedClassificationHints(labels: readonly string[]): string[] {
  const hints: string[] = [];
  for (const [prefix, groupLabel] of CLASSIFICATION_GROUPS) {
    const matches = labels.filter((label) => label.toLowerCase().startsWith(prefix));
    if (matches.length > 1) {
      hints.push(`${groupLabel}: ${matches.join(" + ")}`);
    }
  }
  return hints;
}

/** True when milestone information is absent. */
export function isMissingMilestone(value: unknown): boolean {
  return isMissing(value) || MISSING_LABEL_TEXT.has(String(value).trim().toLowerCase());
}

/**
 * Quality signal codes and human-readable hints for an issue. The built-in
 * hygiene hints apply to opened issues; validator `findings` are shown
 * whatever the state. A `MISSING_FIELD` finding for `assignee` or `milestone`
 * replaces the built-in hint for that field.
 */
export function computeIssueSignalsAndHints(
  state: string,
  labels: readonly string[],
  assignee: string,
  milestone: unknown,
  findings: readonly IssueFinding[] = [],
): { signals: string[]; hints: string[] } {
  const signals: string[] = [];
  let hints: string[] = [];

  const covered = new Set<string>();
  for (const { code, message } of findings) {
    const field = code === "MISSING_FIELD" ? MISSING_FIELD_MESSAGE.exec(message)?.[1] : undefined;
    if (field !== undefined && Object.hasOwn(BUILTIN_FIELD_SIGNALS, field)) {
      covered.add(BUILTIN_FIELD_SIGNALS[field] as string);
    }
  }

  if (state === "opened") {
    hints = mixedClassificationHints(labels);
    if (hints.length > 0) {
      signals.push(SIGNAL_MIXED_CLASSIFICATION);
    }
    if (assignee === "Unassigned" && !covered.has(SIGNAL_UNASSIGNED_OWNER)) {
      signals.push(SIGNAL_UNASSIGNED_OWNER);
      hints.push("Unassigned owner");
    }
    if (isMissingMilestone(milestone) && !covered.has(SIGNAL_MISSING_MILESTONE)) {
      signals.push(SIGNAL_MISSING_MILESTONE);
      hints.push("Missing milestone");
    }
  }

  for (const { code, message } of findings) {
    if (!signals.includes(code)) {
      signals.push(code);
    }
    hints.push(message);
  }
  return { signals, hints };
}
