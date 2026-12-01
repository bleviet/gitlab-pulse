/**
 * The issue matcher behind the `search_issues` tool. It follows the dashboard
 * search box (`packages/ui/src/lib/search.ts`): a term with `::` or a leading
 * `~` is an exact label name, every other word must be a substring of the
 * issue's title, stage, days in stage, priority, contexts, milestone, assignee, or iid.
 * Issues whose description matched (`textHits`) follow the cell matches. The
 * UI's fuzzy fallback is left out: a model gets precise results or none.
 */

import type { IssueItem } from "../dashboard/types.js";

function normalize(value: string | number | null | readonly string[]): string {
  if (value === null) return "";
  const text = typeof value === "object" ? value.join(" ") : String(value);
  return text.replaceAll("_", " ").replaceAll("::", " ").replace(/\s+/g, " ").trim().toLowerCase();
}

function labelNames(issues: readonly IssueItem[]): Set<string> {
  const names = new Set<string>();
  for (const issue of issues) {
    for (const name of [...issue.labels, ...issue.contexts]) names.add(name.toLowerCase());
  }
  return names;
}

/** A label term takes the following words with it when they spell the longest known label name. */
function splitTerms(
  query: string,
  knownNames: ReadonlySet<string>,
): { labelTerms: string[]; words: string[] } {
  const labelTerms: string[] = [];
  const rest: string[] = [];
  const terms = query.split(/\s+/).filter(Boolean);
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i] as string;
    if (!term.includes("::") && !term.startsWith("~")) {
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
  return { labelTerms, words: normalize(rest.join(" ")).split(" ").filter(Boolean) };
}

function hasLabels(issue: IssueItem, labelTerms: readonly string[]): boolean {
  const names = new Set([...issue.labels, ...issue.contexts].map((name) => name.toLowerCase()));
  return labelTerms.every((term) => names.has(term));
}

function rowText(issue: IssueItem): string {
  return [
    normalize(issue.iid),
    normalize(issue.title),
    normalize(issue.stage),
    normalize(issue.days_in_stage),
    normalize(issue.priority || "Unset"),
    normalize(issue.contexts),
    normalize(issue.milestone),
    normalize(issue.assignee),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Issues matching `query`: first those whose cells match, then those whose
 * description matched (`textHitIds`, in hit order) and that satisfy the label
 * terms. An empty query matches every issue.
 */
export function matchIssues(
  issues: readonly IssueItem[],
  query: string,
  textHitIds: readonly number[] = [],
): IssueItem[] {
  const { labelTerms, words } = splitTerms(query, labelNames(issues));
  const labelled = issues.filter((issue) => hasLabels(issue, labelTerms));
  if (words.length === 0) return labelled;
  const matched = labelled.filter((issue) => {
    const text = rowText(issue);
    return words.every((word) => text.includes(word));
  });
  const known = new Set(matched.map((issue) => issue.id));
  const byId = new Map(labelled.map((issue) => [issue.id, issue]));
  for (const id of textHitIds) {
    const issue = byId.get(id);
    if (issue !== undefined && !known.has(id)) {
      known.add(id);
      matched.push(issue);
    }
  }
  return matched;
}
