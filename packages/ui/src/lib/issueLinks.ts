import type { IssueItem } from "./types";

const ISSUE_PATH = /^(.*)\/-\/(?:issues|work_items)\/(\d+)\/?$/;

/** Origin, lowercased project path and iid of an issue or work item URL; query and hash are ignored. */
export function issueUrlKey(href: string): string | null {
  try {
    const url = new URL(href);
    const match = ISSUE_PATH.exec(url.pathname);
    return match ? `${url.origin}${match[1]?.toLowerCase()}#${match[2]}` : null;
  } catch {
    return null;
  }
}

/**
 * The dashboard issue a link in the drawer points to, or null for any other link. GitLab's
 * issue references carry the issue id in `data-issue`; other links are matched by URL.
 */
export function resolveIssueLink(anchor: HTMLAnchorElement, issues: readonly IssueItem[]): IssueItem | null {
  const dataIssue = anchor.getAttribute("data-issue");
  if (dataIssue !== null && /^\d+$/.test(dataIssue)) {
    const id = Number(dataIssue);
    const byId = issues.find((i) => i.id === id);
    if (byId) return byId;
  }
  const key = issueUrlKey(anchor.href);
  if (key === null) return null;
  return issues.find((i) => i.web_url !== null && issueUrlKey(i.web_url) === key) ?? null;
}
