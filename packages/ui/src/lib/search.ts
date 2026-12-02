import type { IssueItem } from "./types";

export function normalizeSearchText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeSearchText(item))
      .filter(Boolean)
      .join(" ");
  }
  return String(value)
    .replaceAll("_", " ")
    .replaceAll("::", " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function lcsLength(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  let prev = new Array<number>(n + 1).fill(0);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i += 1) {
    const chA = a[i - 1];
    for (let j = 1; j <= n; j += 1) {
      if (chA === b[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = curr[j - 1] > prev[j] ? curr[j - 1] : prev[j];
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev[n];
}

export function similarityRatio(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  return (2 * lcsLength(a, b)) / (a.length + b.length);
}

function searchThreshold(normalizedQuery: string): number {
  const len = normalizedQuery.length;
  if (len <= 4) return 0.9;
  if (len <= 8) return 0.82;
  return 0.72;
}

function issueCells(issue: IssueItem): string[] {
  return [
    normalizeSearchText(issue.iid),
    normalizeSearchText(issue.title),
    normalizeSearchText(issue.stage),
    normalizeSearchText(issue.days_in_stage),
    normalizeSearchText(issue.priority || "Unset"),
    normalizeSearchText(issue.contexts),
    normalizeSearchText(issue.milestone),
    normalizeSearchText(issue.assignee),
  ];
}

function isFuzzyCellMatch(cell: string, normalizedQuery: string, threshold: number): boolean {
  if (!cell) return false;
  if (cell.includes(normalizedQuery)) return true;
  let best = similarityRatio(normalizedQuery, cell);
  for (const token of cell.split(" ")) {
    const score = similarityRatio(normalizedQuery, token);
    if (score > best) best = score;
  }
  return best >= threshold;
}

function isLabelTerm(term: string): boolean {
  return term.includes("::") || term.startsWith("~");
}

function knownLabelNames(issues: readonly IssueItem[]): Set<string> {
  const names = new Set<string>();
  for (const issue of issues) {
    for (const name of [...issue.labels, ...issue.contexts]) names.add(name.toLowerCase());
  }
  return names;
}

/**
 * Splits the query into label names and the other words. A label term takes
 * the following words with it when they spell the longest known label name
 * (GitLab labels may contain spaces).
 */
function splitLabelTerms(
  query: string,
  knownNames: ReadonlySet<string>,
): { labelTerms: string[]; rest: string } {
  const labelTerms: string[] = [];
  const rest: string[] = [];
  const terms = query.split(/\s+/).filter(Boolean);
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i] as string;
    if (!isLabelTerm(term)) {
      rest.push(term);
      continue;
    }
    let name = (term.startsWith("~") ? term.slice(1) : term).toLowerCase();
    for (let end = terms.length; end > i + 1; end -= 1) {
      const candidate = terms.slice(i, end).join(" ").toLowerCase();
      const longer = candidate.startsWith("~") ? candidate.slice(1) : candidate;
      if (knownNames.has(longer)) {
        name = longer;
        i = end - 1;
        break;
      }
    }
    if (name) labelTerms.push(name);
  }
  return { labelTerms, rest: rest.join(" ") };
}

function hasLabelNames(issue: IssueItem, labelTerms: string[]): boolean {
  if (labelTerms.length === 0) return true;
  const names = new Set([...issue.labels, ...issue.contexts].map((name) => name.toLowerCase()));
  return labelTerms.every((term) => names.has(term));
}

/**
 * The query to search with: a last token that starts with `@` or `%` is an
 * unfinished assignee or milestone shortcut and is not searched as text.
 */
export function activeSearchQuery(query: string): string {
  return query.replace(/(^|\s)[@%]\S*$/, "$1").trim();
}

/** The shortest term the description index can match (trigram). */
const MIN_TEXT_TERM_LENGTH = 3;

/** Whether the query has a term the description search can use: not a label term, at least three characters. */
export function hasDescriptionTerm(query: string): boolean {
  return splitLabelTerms(query, new Set())
    .rest.split(/\s+/)
    .some((term) => [...term].length >= MIN_TEXT_TERM_LENGTH);
}

/**
 * Issues matching the query in their cells, then issues whose description
 * matched (`textHits`, issue ids in hit order) and are not in the
 * first group. Label terms must hold for both groups.
 */
export function filterIssuesBySearch(
  issues: IssueItem[],
  query: string,
  textHits?: readonly number[],
): IssueItem[] {
  const matched = filterIssuesByCells(issues, query);
  if (textHits === undefined || textHits.length === 0) return matched;
  const { labelTerms } = splitLabelTerms(query, knownLabelNames(issues));
  const known = new Set(matched.map((issue) => issue.id));
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const appended: IssueItem[] = [];
  for (const id of textHits) {
    const issue = byId.get(id);
    if (issue !== undefined && !known.has(id) && hasLabelNames(issue, labelTerms)) appended.push(issue);
  }
  return appended.length === 0 ? matched : [...matched, ...appended];
}

function filterIssuesByCells(issues: IssueItem[], query: string): IssueItem[] {
  const { labelTerms, rest } = splitLabelTerms(query, knownLabelNames(issues));
  const normalizedQuery = normalizeSearchText(rest);
  if (!normalizedQuery) {
    return labelTerms.length === 0 ? issues : issues.filter((issue) => hasLabelNames(issue, labelTerms));
  }
  const tokens = normalizedQuery.split(" ").filter(Boolean);
  if (tokens.length === 0) {
    return issues;
  }

  const cellsPerIssue = issues
    .filter((issue) => hasLabelNames(issue, labelTerms))
    .map((issue) => ({
      issue,
      cells: issueCells(issue),
    }));

  const exactMatches: IssueItem[] = [];
  for (const entry of cellsPerIssue) {
    const rowText = entry.cells.filter(Boolean).join(" ");
    if (tokens.every((token) => rowText.includes(token))) {
      exactMatches.push(entry.issue);
    }
  }

  if (exactMatches.length > 0) {
    return exactMatches;
  }

  const threshold = searchThreshold(normalizedQuery);
  return cellsPerIssue
    .filter((entry) => entry.cells.some((cell) => isFuzzyCellMatch(cell, normalizedQuery, threshold)))
    .map((entry) => entry.issue);
}
