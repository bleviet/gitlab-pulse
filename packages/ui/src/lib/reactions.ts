import type { IssueReaction } from "./types";

/** GitLab's emoji names for the picker of the reaction bar; `emoji` is what a new reaction shows until GitLab is read again. */
export const REACTION_CHOICES: readonly { name: string; emoji: string }[] = [
  { name: "thumbsup", emoji: "\u{1F44D}" },
  { name: "thumbsdown", emoji: "\u{1F44E}" },
  { name: "smile", emoji: "\u{1F604}" },
  { name: "tada", emoji: "\u{1F389}" },
  { name: "confused", emoji: "\u{1F615}" },
  { name: "heart", emoji: "❤️" },
  { name: "rocket", emoji: "\u{1F680}" },
  { name: "eyes", emoji: "\u{1F440}" },
];

/** "alice, bob reacted with :thumbsup:". */
export function reactionTitle(reaction: IssueReaction): string {
  return `${reaction.users.join(", ")} reacted with :${reaction.name}:`;
}

/**
 * `reactions` after `username` toggled the emoji `name`, as GitLab does it: the user is added to the
 * emoji's group (a new group goes last) or, when already in it, removed (an empty group goes).
 */
export function toggledReactions(
  reactions: readonly IssueReaction[],
  name: string,
  emoji: string,
  username: string,
): IssueReaction[] {
  const existing = reactions.find((reaction) => reaction.name === name);
  if (existing === undefined) {
    return [...reactions, { name, emoji, count: 1, users: [username], mine: true }];
  }
  const users = existing.mine ? existing.users.filter((user) => user !== username) : [...existing.users, username];
  const next = { ...existing, users, count: users.length, mine: !existing.mine };
  return reactions.flatMap((reaction) => (reaction !== existing ? [reaction] : users.length > 0 ? [next] : []));
}
