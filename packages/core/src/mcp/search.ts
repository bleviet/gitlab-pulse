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

function splitTerms(query: string): { labelTerms: string[]; words: string[] } {
  const labelTerms: string[] = [];
  const rest: string[] = [];
  for (const term of query.split(/\s+/).filter(Boolean)) {
    if (term.includes("::") || term.startsWith("~")) {
      const name = (term.startsWith("~") ? term.slice(1) : term).toLowerCase();
      if (name) labelTerms.push(name);
    } else {
      rest.push(term);
    }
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
  const { labelTerms, words } = splitTerms(query);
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
