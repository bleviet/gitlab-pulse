/**
 * Argument checks for the host handlers. Their arguments come from a webview
 * (or a bridge peer), so each is checked before it reaches the engine, a file
 * path, or an HTTP URL. A bad value is a 422 `HostError`.
 */

import type { Expected, NewIssueFields, ReactionTarget } from "../gitlab/types.js";
import { invalidArgument } from "./errors.js";
import { asObject, field } from "./parse.js";
import type { Issue, Parser } from "./parse.js";
import { ruleSetBody } from "./ruleBody.js";
import type { RuleSetBody } from "./ruleBody.js";

export function positiveId(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw invalidArgument(`${label} must be a positive integer.`);
  }
  return value;
}

export function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw invalidArgument(`${label} must be a string.`);
  return value;
}

export function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw invalidArgument(`${label} must be a list of strings.`);
  }
  return value as string[];
}

/** GitLab rejects an issue description above 1,048,576 characters. */
export const MAX_DESCRIPTION_LENGTH = 1_048_576;
/** More assignees than this is a mistake, not a team. */
export const MAX_ASSIGNEES = 100;
/** Longest member search text sent to GitLab. */
export const MAX_SEARCH_LENGTH = 100;

/** A list of positive ids without duplicates, at most {@link MAX_ASSIGNEES} long. */
export function idList(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) throw invalidArgument(`${label} must be a list of ids.`);
  const ids = value.map((item) => positiveId(item, `Each id in ${label}`));
  if (ids.length > MAX_ASSIGNEES || new Set(ids).size !== ids.length) {
    throw invalidArgument(`Provide at most ${MAX_ASSIGNEES} different assignees.`);
  }
  return ids;
}

/** Most issue ids one snippet request may name. */
export const MAX_SNIPPET_IDS = 200;

/** A non-empty list of positive issue ids, at most {@link MAX_SNIPPET_IDS} long; duplicates are allowed. */
export function snippetIds(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SNIPPET_IDS) {
    throw invalidArgument(`${label} must be a list of 1 to ${MAX_SNIPPET_IDS} ids.`);
  }
  return value.map((item) => positiveId(item, `Each of ${label.toLowerCase()}`));
}

/** A positive id, or null for "none". */
export function optionalId(value: unknown, label: string): number | null {
  return value === null ? null : positiveId(value, label);
}

/**
 * The optional `expected` of an issue write: null or undefined (no conflict
 * check) or `{ value }`, with `value` checked like the new value.
 */
export function expectedArg<T>(value: unknown, check: (value: unknown) => T): Expected<T> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value) || !("value" in value)) {
    throw invalidArgument("The expected value must be an object with a value.");
  }
  return { value: check(value.value) };
}

/** "close" or "reopen", GitLab's `state_event` values. */
export function stateEvent(value: unknown, label: string): "close" | "reopen" {
  if (value !== "close" && value !== "reopen") throw invalidArgument(`${label} must be "close" or "reopen".`);
  return value;
}

/** A real calendar date as `YYYY-MM-DD`, or null for "none". */
export function optionalDate(value: unknown, label: string): string | null {
  if (value === null) return null;
  const checked = text(value, label);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(checked);
  const date = match === null ? null : new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date === null || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== checked) {
    throw invalidArgument(`${label} must be a date as YYYY-MM-DD.`);
  }
  return checked;
}

/** A non-negative integer, or null for "none". */
export function optionalWeight(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArgument(`${label} must be a non-negative integer.`);
  }
  return value;
}

/** GitLab's three issue link types. */
export type LinkType = "relates_to" | "blocks" | "is_blocked_by";

export function linkType(value: unknown, label: string): LinkType {
  if (value !== "relates_to" && value !== "blocks" && value !== "is_blocked_by") {
    throw invalidArgument(`${label} must be "relates_to", "blocks" or "is_blocked_by".`);
  }
  return value;
}

/** GitLab rejects an issue title above 255 characters. */
export const MAX_TITLE_LENGTH = 255;

/** A title with text in it, trimmed, of at most {@link MAX_TITLE_LENGTH} characters. */
export function issueTitle(value: unknown, label: string): string {
  const trimmed = text(value, label).trim();
  if (trimmed === "") throw invalidArgument(`${label} must not be empty.`);
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw invalidArgument(`${label} must be at most ${MAX_TITLE_LENGTH} characters.`);
  }
  return trimmed;
}

/** Longest issue template key sent to GitLab. */
export const MAX_TEMPLATE_KEY_LENGTH = 255;

/** An issue template key: text with something in it, at most {@link MAX_TEMPLATE_KEY_LENGTH} characters. */
export function templateKey(value: unknown, label: string): string {
  const checked = text(value, label);
  if (checked.trim() === "") throw invalidArgument(`${label} must not be empty.`);
  if (checked.length > MAX_TEMPLATE_KEY_LENGTH) {
    throw invalidArgument(`${label} must be at most ${MAX_TEMPLATE_KEY_LENGTH} characters.`);
  }
  return checked;
}

/** Text of at most `max` characters. */
export function boundedText(value: unknown, label: string, max: number): string {
  const checked = text(value, label);
  if (checked.length > max) throw invalidArgument(`${label} must be at most ${max} characters.`);
  return checked;
}

/** Longest issue search text accepted for the description index. */
export const MAX_ISSUE_SEARCH_LENGTH = 500;

/** Issue search text: not blank, at most {@link MAX_ISSUE_SEARCH_LENGTH} characters. */
export function issueSearchText(value: unknown, label: string): string {
  const checked = boundedText(value, label, MAX_ISSUE_SEARCH_LENGTH);
  if (checked.trim() === "") throw invalidArgument(`${label} must not be empty.`);
  return checked;
}

/** A timestamp string that `Date` can read, as returned by `getIssueEditState`. */
export function timestamp(value: unknown, label: string): string {
  const checked = text(value, label);
  if (Number.isNaN(Date.parse(checked))) throw invalidArgument(`${label} must be a timestamp.`);
  return checked;
}

/** GitLab's discussion id: the 40-character lowercase hex SHA-1 of the thread. */
const DISCUSSION_ID_PATTERN = /^[0-9a-f]{40}$/;

export function discussionId(value: unknown, label: string): string {
  if (typeof value !== "string" || !DISCUSSION_ID_PATTERN.test(value)) {
    throw invalidArgument(`${label} must be 40 lowercase hex characters.`);
  }
  return value;
}

/** A GraphQL page cursor is opaque base64; this only keeps junk out of the request. */
const NOTES_CURSOR_PATTERN = /^[A-Za-z0-9+/=_-]{1,500}$/;

export function notesCursor(value: unknown, label: string): string {
  if (typeof value !== "string" || !NOTES_CURSOR_PATTERN.test(value)) {
    throw invalidArgument(`${label} is not a valid page cursor.`);
  }
  return value;
}

/** GitLab's emoji names: lowercase letters, digits and `_`, `+`, `-`, as in `thumbsup` or `+1`. */
const REACTION_NAME_PATTERN = /^[a-z0-9_+-]{1,64}$/;

export function reactionName(value: unknown, label: string): string {
  if (typeof value !== "string" || !REACTION_NAME_PATTERN.test(value)) {
    throw invalidArgument(`${label} must be 1 to 64 lowercase letters, digits, "_", "+" or "-".`);
  }
  return value;
}

/** The issue itself, or one of its notes by its positive `note_id`. */
export function reactionTarget(value: unknown, label: string): ReactionTarget {
  if (typeof value === "object" && value !== null && "kind" in value) {
    if (value.kind === "issue") return { kind: "issue" };
    if (value.kind === "note" && "note_id" in value) {
      return { kind: "note", note_id: positiveId(value.note_id, "The note id") };
    }
  }
  throw invalidArgument(`${label} must be the issue or a note with its id.`);
}

/** A comment body: a string with text in it. */
export function commentBody(value: unknown, label: string): string {
  const checked = text(value, label);
  if (checked.trim() === "") throw invalidArgument("Comment body must not be blank.");
  return checked;
}

export function uploadSecret(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) {
    throw invalidArgument("The upload secret must be 32 lowercase hex characters.");
  }
  return value;
}

/** One path segment: no separators, no dot names, no control characters. */
export function uploadFilename(value: unknown): string {
  if (typeof value !== "string" || value === "" || value === "." || value === ".." || /[/\\\u0000-\u001f]/.test(value)) {
    throw invalidArgument("Invalid upload filename.");
  }
  return value;
}

/** A token argument: a string, or null/undefined for "none". */
export function optionalToken(value: unknown, label = "The token"): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalidArgument(`${label} must be a string.`);
  return value;
}

/** An `http:` or `https:` URL without trailing slashes, search, hash, or credentials. */
export function httpUrl(value: unknown, label: string): string {
  if (typeof value !== "string") throw invalidArgument(`${label} is required.`);
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalidArgument(`${label} is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidArgument(`${label} must start with http:// or https://.`);
  }
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    throw invalidArgument(`${label} must not contain a query, fragment, or credentials.`);
  }
  return value.trim().replace(/\/+$/, "");
}

/** A link to open in the system browser: an `http:` or `https:` URL without credentials, as normalized by `URL`. */
export function externalUrl(value: unknown, label: string): string {
  if (typeof value !== "string") throw invalidArgument(`${label} is required.`);
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalidArgument(`${label} is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidArgument(`${label} must start with http:// or https://.`);
  }
  if (url.username !== "" || url.password !== "") throw invalidArgument(`${label} must not contain credentials.`);
  return url.href;
}

/** Parses an untrusted `RuleSetBody`; the first problem becomes the 422 message. */
export function ruleBodyArg(value: unknown): RuleSetBody {
  const issues: Issue[] = [];
  const body = asObject({ rule: value }, [], issues);
  const rule = body === undefined ? undefined : field(body, "rule", [], issues, ruleSetBody);
  if (rule === undefined || issues.length > 0) {
    const first = issues[0];
    throw invalidArgument(
      first === undefined ? "The rule is invalid." : `${first.loc.join(".")}: ${first.msg}`,
    );
  }
  return rule;
}

/** A check as a field parser: its message becomes the issue of the field. */
function checkedField<T>(check: (value: unknown, label: string) => T, label: string): Parser<T> {
  return (value, loc, issues) => {
    try {
      return check(value, label);
    } catch (error) {
      issues.push({ type: "value_error", loc, msg: error instanceof Error ? error.message : label, input: value });
      return undefined;
    }
  };
}

/**
 * Parses the untrusted fields of a new issue; the message of the first problem is the 422 message, the same
 * text the server gives for its request body. Everything
 * but the title may be absent: no text, labels or assignees, and no milestone, due date or weight.
 */
export function newIssueArg(value: unknown): NewIssueFields {
  const issues: Issue[] = [];
  const body = asObject(value, [], issues) ?? {};
  const title = checkedField(issueTitle, "The title")(body.title, ["title"], issues);
  const description = field(
    body,
    "description",
    [],
    issues,
    checkedField((v, label) => boundedText(v, label, MAX_DESCRIPTION_LENGTH), "The description"),
    () => "",
  );
  const labels = field(body, "labels", [], issues, checkedField(stringList, "The labels"), () => []);
  const assigneeIds = field(body, "assignee_ids", [], issues, checkedField(idList, "The assignees"), () => []);
  const milestoneId = field(body, "milestone_id", [], issues, checkedField(optionalId, "The milestone id"), () => null);
  const dueDate = field(body, "due_date", [], issues, checkedField(optionalDate, "The due date"), () => null);
  const weight = field(body, "weight", [], issues, checkedField(optionalWeight, "The weight"), () => null);
  if (
    issues.length > 0 ||
    title === undefined ||
    description === undefined ||
    labels === undefined ||
    assigneeIds === undefined ||
    milestoneId === undefined ||
    dueDate === undefined ||
    weight === undefined
  ) {
    const first = issues[0];
    throw invalidArgument(first === undefined ? "The issue is invalid." : first.msg);
  }
  return {
    title,
    description,
    labels,
    assignee_ids: assigneeIds,
    milestone_id: milestoneId,
    due_date: dueDate,
    weight,
  };
}
