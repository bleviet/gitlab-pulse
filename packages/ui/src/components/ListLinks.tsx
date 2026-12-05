import type { ReactNode } from "react";
import { httpUrl, isPlainLeftClick } from "../lib/clicks";
import type { IssueItem } from "../lib/types";

interface LinkProps {
  url: string | null;
  className?: string;
  title?: string;
  children: ReactNode;
}

/** A link to GitLab in a new tab; without an http(s) URL the text stays plain. */
export function ExternalLink({ url, className = "list-link", title, children }: LinkProps) {
  const href = httpUrl(url);
  return href ? (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer" title={title}>
      {children}
    </a>
  ) : (
    <span className={className === "list-link" ? "list-link-plain" : className} title={title}>
      {children}
    </span>
  );
}

/**
 * The same, but an issue the dashboard has opens in the drawer on a plain click; a modified click
 * and a middle click keep the link to GitLab.
 */
export function DrawerLink({
  issue,
  onShowIssue,
  ...link
}: LinkProps & { issue: IssueItem | null; onShowIssue: (issueId: number) => void }) {
  const href = httpUrl(link.url);
  if (!issue) return <ExternalLink {...link} />;
  const { className = "list-link", title, children } = link;
  if (!href) {
    return (
      <button type="button" className={className} title={title} onClick={() => onShowIssue(issue.id)}>
        {children}
      </button>
    );
  }
  return (
    <a
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      onClick={(e) => {
        if (!isPlainLeftClick(e)) return;
        e.preventDefault();
        onShowIssue(issue.id);
      }}
    >
      {children}
    </a>
  );
}
