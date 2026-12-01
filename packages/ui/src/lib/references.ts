export type ReferenceChar = "@" | "%" | "~" | "#";

export interface ReferenceTrigger {
  char: ReferenceChar;
  /** Index of the trigger character in the text. */
  start: number;
  /** The text between the trigger character and the caret; never contains whitespace. */
  query: string;
}

const TRIGGERS: readonly string[] = ["@", "%", "~", "#"];

function isReferenceChar(char: string): char is ReferenceChar {
  return TRIGGERS.includes(char);
}

/**
 * The reference being typed at the caret, if any. The trigger character must start the text or follow
 * whitespace or `(`, so `user@host` and `a#b` do not count.
 */
export function findReferenceTrigger(text: string, caret: number): ReferenceTrigger | null {
  for (let i = caret - 1; i >= 0; i--) {
    const char = text.charAt(i);
    if (/\s/.test(char)) return null;
    if (!isReferenceChar(char)) continue;
    if (i > 0 && !/[\s(]/.test(text.charAt(i - 1))) return null;
    return { char, start: i, query: text.slice(i + 1, caret) };
  }
  return null;
}

/**
 * The reference text GitLab's own autocomplete inserts, one rule per trigger:
 * - `@` and `#` take the username or iid as is.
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
