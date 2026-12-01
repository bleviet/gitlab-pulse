export type ReferenceChar = "@" | "%" | "~" | "#" | "!" | "&" | "/";

export interface ReferenceTrigger {
  char: ReferenceChar;
  /** Index of the trigger character in the text. */
  start: number;
  /** The text between the trigger character and the caret; never contains whitespace. */
  query: string;
}

const TRIGGERS: readonly string[] = ["@", "%", "~", "#", "!", "&", "/"];

function isReferenceChar(char: string): char is ReferenceChar {
  return TRIGGERS.includes(char);
}

/**
 * The reference being typed at the caret, if any. The trigger character must start the text or follow
 * whitespace or `(`, so `user@host` and `a#b` do not count. `/` starts a quick action and counts only at the
 * start of a line; elsewhere it is part of the word (`~area/ui`).
 */
export function findReferenceTrigger(text: string, caret: number): ReferenceTrigger | null {
  for (let i = caret - 1; i >= 0; i--) {
    const char = text.charAt(i);
    if (/\s/.test(char)) return null;
    if (!isReferenceChar(char)) continue;
    if (char === "/") {
      if (i > 0 && text.charAt(i - 1) !== "\n") continue;
      return { char, start: i, query: text.slice(i + 1, caret) };
    }
    if (i > 0 && !/[\s(]/.test(text.charAt(i - 1))) return null;
    return { char, start: i, query: text.slice(i + 1, caret) };
  }
  return null;
}

/**
 * The reference text GitLab's own autocomplete inserts, one rule per trigger:
 * - `@`, `#`, `!`, `&` and `/` take the username, iid or action name as is.
 * - `~` and `%` stay bare only when the name is made of letters, digits and `_`, otherwise they are quoted
 *   (`~"type::bug"`, `%"v1.0"`, `~"needs review"`). A label that is only digits is quoted too, so `~"12"`
 *   is not read as an issue number.
 */
export function formatReference(char: ReferenceChar, value: string): string {
  if (char === "~" || char === "%") {
    const quote = /\W/.test(value) || (char === "~" && /^\d+$/.test(value));
    return quote ? `${char}"${value}"` : `${char}${value}`;
  }
  return `${char}${value}`;
}

/** Replaces the typed reference with `replacement` and a trailing space, and returns the new caret. */
export function applyReference(
  text: string,
  trigger: ReferenceTrigger,
  replacement: string,
): { text: string; caret: number } {
  const caret = trigger.start + 1 + trigger.query.length;
  return {
    text: `${text.slice(0, trigger.start)}${replacement} ${text.slice(caret)}`,
    caret: trigger.start + replacement.length + 1,
  };
}

export interface QuickAction {
  name: string;
  description: string;
}

/** GitLab's issue quick actions, as offered after a `/` at the start of a line. */
export const QUICK_ACTIONS: readonly QuickAction[] = [
  { name: "assign", description: "Assign users" },
  { name: "unassign", description: "Remove assignees" },
  { name: "label", description: "Add labels" },
  { name: "unlabel", description: "Remove labels" },
  { name: "relabel", description: "Replace all labels" },
  { name: "milestone", description: "Set the milestone" },
  { name: "remove_milestone", description: "Remove the milestone" },
  { name: "due", description: "Set the due date" },
  { name: "remove_due_date", description: "Remove the due date" },
  { name: "weight", description: "Set the weight" },
  { name: "clear_weight", description: "Clear the weight" },
  { name: "estimate", description: "Set the time estimate" },
  { name: "spend", description: "Add or subtract spent time" },
  { name: "close", description: "Close the issue" },
  { name: "reopen", description: "Reopen the issue" },
  { name: "title", description: "Change the title" },
  { name: "confidential", description: "Make the issue confidential" },
  { name: "lock", description: "Lock the discussion" },
  { name: "unlock", description: "Unlock the discussion" },
  { name: "relate", description: "Mark issues as related" },
  { name: "unrelate", description: "Remove a related issue" },
  { name: "blocks", description: "Mark this issue as blocking others" },
  { name: "blocked_by", description: "Mark this issue as blocked by others" },
  { name: "copy_metadata", description: "Copy labels and milestone from another item" },
  { name: "duplicate", description: "Close as a duplicate of another issue" },
  { name: "move", description: "Move the issue to another project" },
  { name: "todo", description: "Add a to-do item" },
  { name: "done", description: "Mark the to-do item as done" },
  { name: "subscribe", description: "Subscribe to notifications" },
  { name: "unsubscribe", description: "Unsubscribe from notifications" },
  { name: "award", description: "Toggle an emoji reaction" },
  { name: "shrug", description: "Append the shrug emoticon" },
  { name: "tableflip", description: "Append the table flip emoticon" },
  { name: "cc", description: "Notify users" },
];

/** The quick actions whose name starts with `query`, case-insensitive. */
export function filterQuickActions(query: string): QuickAction[] {
  const prefix = query.toLowerCase();
  return QUICK_ACTIONS.filter((action) => action.name.startsWith(prefix));
}
