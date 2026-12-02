import { initials } from "./activity";

export interface AssigneeBadge {
  initials: string;
  /** Tooltip and aria-label. */
  label: string;
}

/**
 * The initials badge of an assignee, as GitLab's avatar. `IssueItem.assignee` is a username, so the
 * display name comes from `knownNames` (username to name) when the drawer has it; otherwise the
 * initials come from the username's parts. `null` for an unassigned issue.
 */
export function assigneeBadge(
  username: string | null | undefined,
  knownNames: ReadonlyMap<string, string>,
): AssigneeBadge | null {
  const user = username?.trim().replace(/^@/, "");
  if (!user || user === "Unassigned") return null;
  const name = knownNames.get(user)?.trim();
  if (name) return { initials: initials(name), label: `Assignee: ${name} (@${user})` };
  const parts = user.split(/[._\s-]+/).filter((part) => part !== "" && !/^\d+$/.test(part));
  return { initials: initials(parts.join(" ") || user), label: `Assignee: @${user}` };
}
