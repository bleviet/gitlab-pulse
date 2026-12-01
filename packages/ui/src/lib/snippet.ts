const MARK_START = "\u0002";
const MARK_END = "\u0003";

export interface SnippetPart {
  text: string;
  mark: boolean;
}

/**
 * Splits a snippet of the description search into plain and highlighted
 * parts. The core wraps hits in control characters, so descriptions that
 * contain markup stay text; stray markers are dropped.
 */
export function parseSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let mark = false;
  for (const piece of snippet.split(/([\u0002\u0003])/)) {
    if (piece === MARK_START) mark = true;
    else if (piece === MARK_END) mark = false;
    else if (piece !== "") parts.push({ text: piece, mark });
  }
  return parts;
}
