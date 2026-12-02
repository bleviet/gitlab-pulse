import { assigneeName } from "./facets";
import type { IssueItem } from "./types";

export type SuggestionKind = "text" | "assignee" | "label" | "milestone";

export interface SearchSuggestion {
  kind: SuggestionKind;
  /** The assignee, label or milestone name; the whole text for the "text" option. */
  value: string;
}

/** The distinct values the field suggestions are taken from. */
export interface SuggestionSource {
  assignees: string[];
  labels: string[];
  milestones: string[];
}

export interface SearchSuggestions {
  options: SearchSuggestion[];
  /** Index of the highlighted option. */
  defaultIndex: number;
  /** Start and end of the token the field suggestions answer; null when there is none. */
  token: { start: number; end: number } | null;
}

export const MAX_PER_KIND = 5;
export const MAX_SUGGESTIONS = 12;

const PREFIX_KINDS: Record<string, Exclude<SuggestionKind, "text">> = {
  "@": "assignee",
  "~": "label",
  "%": "milestone",
};

function sortedDistinct(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

export function buildSuggestionSource(issues: readonly IssueItem[]): SuggestionSource {
  const assignees = new Set<string>();
  const labels = new Set<string>();
  const milestones = new Set<string>();
  for (const issue of issues) {
    assignees.add(assigneeName(issue));
    for (const name of [...issue.labels, ...issue.contexts]) labels.add(name);
    if (issue.milestone) milestones.add(issue.milestone);
  }
  return {
    assignees: sortedDistinct(assignees),
    labels: sortedDistinct(labels),
    milestones: sortedDistinct(milestones),
  };
}

function lastToken(text: string): { start: number; end: number } | null {
  const match = /\S+$/.exec(text);
  return match ? { start: match.index, end: text.length } : null;
}

function matching(values: readonly string[], needle: string): SearchSuggestion["value"][] {
  const lowered = needle.toLowerCase();
  const found: string[] = [];
  for (const value of values) {
    if (value.toLowerCase().includes(lowered)) {
      found.push(value);
      if (found.length === MAX_PER_KIND) break;
    }
  }
  return found;
}

/**
 * The options for the typed text: "Search text" first, then the assignees,
 * labels and milestones whose name contains the last token. A leading `@`,
 * `~` or `%` on that token limits the list to one kind and highlights its
 * first option.
 */
export function buildSuggestions(text: string, source: SuggestionSource): SearchSuggestions {
  const options: SearchSuggestion[] = [];
  if (text.trim() === "") return { options, defaultIndex: 0, token: null };
  options.push({ kind: "text", value: text });

  const token = lastToken(text);
  if (token === null) return { options, defaultIndex: 0, token: null };
  const raw = text.slice(token.start, token.end);
  const prefixKind = PREFIX_KINDS[raw.charAt(0)];
  const needle = prefixKind ? raw.slice(1) : raw;

  const lists: Array<[Exclude<SuggestionKind, "text">, readonly string[]]> = [
    ["assignee", source.assignees],
    ["label", source.labels],
    ["milestone", source.milestones],
  ];
  for (const [kind, values] of lists) {
    if (prefixKind !== undefined && prefixKind !== kind) continue;
    for (const value of matching(values, needle)) {
      if (options.length >= MAX_SUGGESTIONS) break;
      options.push({ kind, value });
    }
  }
  return {
    options,
    defaultIndex: prefixKind !== undefined && options.length > 1 ? 1 : 0,
    token,
  };
}

/**
 * The text without the token a field suggestion was picked for, and without
 * the words before it that are words of the picked value (typing "ux deb" to
 * pick "UX debt"); the rest stays free text.
 */
export function removeToken(
  text: string,
  token: { start: number; end: number },
  value: string,
): string {
  const words = new Set(value.toLowerCase().split(/\s+/).filter(Boolean));
  let start = token.start;
  const earlier = [...text.slice(0, start).matchAll(/\S+/g)];
  for (let i = earlier.length - 1; i >= 0; i -= 1) {
    const match = earlier[i] as RegExpMatchArray;
    const word = match[0];
    const bare = PREFIX_KINDS[word.charAt(0)] ? word.slice(1) : word;
    if (!words.has(bare.toLowerCase())) break;
    start = match.index ?? start;
  }
  return `${text.slice(0, start)} ${text.slice(token.end)}`.replace(/\s+/g, " ").trim();
}
