/** A textarea's text and selection; every helper takes one and returns the edited one. */
export interface EditState {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export type FormatAction =
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "link"
  | "quote"
  | "bullet"
  | "numbered"
  | "task"
  | "normal"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "table"
  | "rule"
  | "details"
  | "mermaid"
  | "slash";

interface Splice {
  at: number;
  del: number;
  ins: string;
}

interface Line {
  /** Offset of the line's first character in the text. */
  start: number;
  text: string;
}

const LIST_MARKER = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+\. )/;
const HEADING = /^#{1,6} /;
const QUOTE = /^> ?/;
const URL_TEXT = /^https?:\/\/\S+$/;

function lineStartOf(text: string, pos: number): number {
  return pos === 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1;
}

function lineEndOf(text: string, pos: number): number {
  const index = text.indexOf("\n", pos);
  return index === -1 ? text.length : index;
}

/** The lines the selection touches; a selection that ends right after a line break does not touch the next line. */
function touchedLines(state: EditState): Line[] {
  const { text, selectionStart, selectionEnd } = state;
  const start = lineStartOf(text, selectionStart);
  const endPos = selectionEnd > selectionStart && text.charAt(selectionEnd - 1) === "\n" ? selectionEnd - 1 : selectionEnd;
  const end = lineEndOf(text, endPos);
  const lines: Line[] = [];
  let offset = start;
  for (const part of text.slice(start, end).split("\n")) {
    lines.push({ start: offset, text: part });
    offset += part.length + 1;
  }
  return lines;
}

/** Applies ascending, non-overlapping splices and carries the selection through them. */
function applySplices(state: EditState, splices: Splice[]): EditState {
  if (splices.length === 0) return state;
  let text = "";
  let cursor = 0;
  for (const splice of splices) {
    text += state.text.slice(cursor, splice.at) + splice.ins;
    cursor = splice.at + splice.del;
  }
  text += state.text.slice(cursor);

  const map = (pos: number): number => {
    let delta = 0;
    for (const splice of splices) {
      if (pos < splice.at) break;
      if (pos < splice.at + splice.del) return splice.at + delta + splice.ins.length;
      delta += splice.ins.length - splice.del;
    }
    return pos + delta;
  };
  return { text, selectionStart: map(state.selectionStart), selectionEnd: map(state.selectionEnd) };
}

/**
 * Whether the character beyond a marker pair leaves it a pair of its own: not a word character
 * (`foo_bar_baz`) and not the marker's own character (`__x__`, `***x***`, `~~~`).
 */
function isBeyondMarker(char: string, marker: string): boolean {
  return char === "" || (!/\w/.test(char) && char !== marker.charAt(0));
}

/**
 * Wraps the selection in `marker` (bold, italic, strikethrough, inline code), or the empty selection in a
 * pair with the caret between. A selection that already is wrapped, with the markers inside or just
 * outside it (and not part of a longer run or a word), is unwrapped. Whitespace at the ends of the selection stays outside the markers.
 */
export function toggleWrap(state: EditState, marker: string): EditState {
  const { text } = state;
  let start = state.selectionStart;
  let end = state.selectionEnd;
  while (start < end && /\s/.test(text.charAt(start))) start++;
  while (end > start && /\s/.test(text.charAt(end - 1))) end--;
  const m = marker.length;
  const before = text.slice(0, start);
  const after = text.slice(end);
  const selected = text.slice(start, end);

  if (selected.length >= 2 * m && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(m, selected.length - m);
    return { text: before + inner + after, selectionStart: start, selectionEnd: start + inner.length };
  }
  const beyondBefore = before.length > m ? before.charAt(before.length - m - 1) : "";
  const beyondAfter = after.length > m ? after.charAt(m) : "";
  if (before.endsWith(marker) && after.startsWith(marker) && isBeyondMarker(beyondBefore, marker) && isBeyondMarker(beyondAfter, marker)) {
    return {
      text: before.slice(0, before.length - m) + selected + after.slice(m),
      selectionStart: start - m,
      selectionEnd: start - m + selected.length,
    };
  }
  return {
    text: before + marker + selected + marker + after,
    selectionStart: start + m,
    selectionEnd: end + m,
  };
}

function kindOfListLine(line: string): "bullet" | "task" | "numbered" | null {
  const match = LIST_MARKER.exec(line);
  if (!match) return null;
  const marker = match[2] ?? "";
  if (/^\d/.test(marker)) return "numbered";
  return marker.length > 2 ? "task" : "bullet";
}

/**
 * Puts `prefix` at the start of every line the selection touches: `> `, `- `, `1. ` (numbered
 * consecutively), `- [ ] ` or a heading `# `..`#### `. A line that already has another list marker or
 * heading level gets this one instead; when every line already has it, it is removed. An empty `prefix`
 * removes a heading. Blank lines of a multi-line selection get no list marker or heading.
 */
export function toggleLinePrefix(state: EditState, prefix: string): EditState {
  const lines = touchedLines(state);
  const single = lines.length === 1;
  const isHeading = prefix === "" || HEADING.test(prefix);
  const isQuote = prefix === "> ";
  const content = lines.filter((line) => line.text.trim() !== "");
  const splices: Splice[] = [];

  if (isHeading) {
    const allHave = prefix !== "" && content.length > 0 && content.every((line) => HEADING.exec(line.text)?.[0] === prefix);
    for (const line of single ? lines : content) {
      const old = HEADING.exec(line.text)?.[0] ?? "";
      const ins = allHave ? "" : prefix;
      if (old !== ins) splices.push({ at: line.start, del: old.length, ins });
    }
  } else if (isQuote) {
    const allHave = content.length > 0 && content.every((line) => QUOTE.test(line.text));
    for (const line of lines) {
      const old = QUOTE.exec(line.text)?.[0] ?? "";
      if (allHave) {
        if (old) splices.push({ at: line.start, del: old.length, ins: "" });
      } else if (!old) {
        splices.push({ at: line.start, del: 0, ins: line.text === "" && !single ? ">" : prefix });
      }
    }
  } else {
    const kind = prefix.startsWith("1") ? "numbered" : prefix.includes("[") ? "task" : "bullet";
    const allHave = content.length > 0 && content.every((line) => kindOfListLine(line.text) === kind);
    let number = 1;
    for (const line of single ? lines : content) {
      const match = LIST_MARKER.exec(line.text);
      const indent = match?.[1]?.length ?? line.text.length - line.text.trimStart().length;
      const old = match?.[2]?.length ?? 0;
      const ins = allHave ? "" : kind === "numbered" ? `${number++}. ` : prefix;
      splices.push({ at: line.start + indent, del: old, ins });
    }
  }
  return applySplices(state, splices);
}

/** Inline code for a selection inside one line, a fenced block for a selection over several lines. */
export function codeBlock(state: EditState): EditState {
  const { text } = state;
  const start = state.selectionStart;
  const end = text.slice(start, state.selectionEnd).endsWith("\n") ? state.selectionEnd - 1 : state.selectionEnd;
  const selected = text.slice(start, end);
  if (!selected.includes("\n")) return toggleWrap(state, "`");

  const lead = start > 0 && text.charAt(start - 1) !== "\n" ? "\n" : "";
  const trail = end < text.length && text.charAt(end) !== "\n" ? "\n" : "";
  const opening = `${lead}\`\`\`\n`;
  return {
    text: `${text.slice(0, start)}${opening}${selected}\n\`\`\`${trail}${text.slice(end)}`,
    selectionStart: start + opening.length,
    selectionEnd: start + opening.length + selected.length,
  };
}

/**
 * `[selection](url)` with "url" selected; an empty selection gives `[](url)` with the caret in the
 * brackets, and a selection that is a URL goes into the parentheses with the caret in the text part.
 */
export function insertLink(state: EditState): EditState {
  const { text, selectionStart: start, selectionEnd: end } = state;
  const selected = text.slice(start, end);
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (selected === "" || URL_TEXT.test(selected)) {
    return { text: `${before}[](${selected === "" ? "url" : selected})${after}`, selectionStart: start + 1, selectionEnd: start + 1 };
  }
  const urlStart = start + selected.length + 3;
  return { text: `${before}[${selected}](url)${after}`, selectionStart: urlStart, selectionEnd: urlStart + 3 };
}

/** Replaces the selection with a block set apart from the text around it by blank lines. */
function insertSeparated(state: EditState, block: string, select: [number, number]): EditState {
  const before = state.text.slice(0, state.selectionStart);
  const after = state.text.slice(state.selectionEnd);
  const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const trail = after === "" ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const offset = before.length + lead.length;
  return {
    text: before + lead + block + trail + after,
    selectionStart: offset + select[0],
    selectionEnd: offset + select[1],
  };
}

const TABLE = [
  "| Header | Header | Header |",
  "| ------ | ------ | ------ |",
  "| Cell   | Cell   | Cell   |",
  "| Cell   | Cell   | Cell   |",
].join("\n");

/** A GFM table of three columns, a header and two rows; the first header is selected. */
export function insertTable(state: EditState): EditState {
  return insertSeparated(state, TABLE, [2, 8]);
}

/**
 * A horizontal rule, a collapsible section or a Mermaid diagram. A selection becomes the content of the
 * last two; the caret goes where the content is typed.
 */
export function insertBlock(state: EditState, kind: "rule" | "details" | "mermaid"): EditState {
  const selected = state.text.slice(state.selectionStart, state.selectionEnd);
  if (kind === "rule") return insertSeparated(state, "---", [3, 3]);
  if (kind === "details") {
    const head = "<details><summary>Click to expand</summary>\n";
    const body = selected === "" ? "\n" : `\n${selected}\n\n`;
    const caret = selected === "" ? head.length : head.length + 1;
    return insertSeparated(state, `${head}${body}</details>`, [caret, caret + selected.length]);
  }
  const head = "```mermaid\n";
  return insertSeparated(state, `${head}${selected}\n\`\`\``, [head.length, head.length + selected.length]);
}

/** Puts a `/` at the start of an empty line, or on a new line below the current one, for GitLab's quick actions. */
export function insertSlash(state: EditState): EditState {
  const { text } = state;
  const caret = state.selectionEnd;
  const start = lineStartOf(text, caret);
  const end = lineEndOf(text, caret);
  if (start === end) {
    return { text: `${text.slice(0, caret)}/${text.slice(caret)}`, selectionStart: caret + 1, selectionEnd: caret + 1 };
  }
  return { text: `${text.slice(0, end)}\n/${text.slice(end)}`, selectionStart: end + 2, selectionEnd: end + 2 };
}

const CONTINUED_MARKERS: readonly { match: RegExp; next: (match: RegExpExecArray) => string }[] = [
  { match: /^(\s*)([-*+]) \[[ xX]\] /, next: (m) => `${m[1]}${m[2]} [ ] ` },
  { match: /^(\s*)([-*+]) /, next: (m) => m[0] },
  { match: /^(\s*)(\d+)\. /, next: (m) => `${m[1]}${Number(m[2]) + 1}. ` },
  { match: /^\s*(?:> )+/, next: (m) => m[0] },
];

const THEMATIC_BREAK = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

/** Whether the text before a line leaves a fenced code block open. */
function insideFence(before: string): boolean {
  return ((before.match(/^ {0,3}(?:`{3,}|~{3,})/gm) ?? []).length & 1) === 1;
}

/**
 * Enter at the caret of a list item or quote line: a line break and the same marker (the number plus one,
 * a new unchecked box). On an empty item the marker is removed instead, which ends the list. Null when the
 * line is not a list item (a thematic break such as `- - -` is not), the line is in a fenced code block, the
 * selection is not empty, or the caret is inside the marker.
 */
export function continueList(state: EditState): EditState | null {
  const { text, selectionStart: caret } = state;
  if (caret !== state.selectionEnd) return null;
  const start = lineStartOf(text, caret);
  const end = lineEndOf(text, caret);
  const line = text.slice(start, end);
  if (THEMATIC_BREAK.test(line) || insideFence(text.slice(0, start))) return null;
  for (const { match, next } of CONTINUED_MARKERS) {
    const found = match.exec(line);
    if (!found) continue;
    const marker = found[0];
    if (caret - start < marker.length) return null;
    if (line.slice(marker.length).trim() === "") {
      return { text: text.slice(0, start) + text.slice(end), selectionStart: start, selectionEnd: start };
    }
    const insert = `\n${next(found)}`;
    const position = caret + insert.length;
    return { text: text.slice(0, caret) + insert + text.slice(caret), selectionStart: position, selectionEnd: position };
  }
  return null;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+\.) /;

/**
 * Tab (or Shift+Tab with `shift`) on list lines: the lines move one level, to the content column of the
 * item above (so a nested item parses as nested for `1. ` too) or back to the level of its parent. Null
 * when a touched line is not a list item or cannot move, so Tab keeps moving focus there.
 */
export function indent(state: EditState, shift: boolean): EditState | null {
  const lines = touchedLines(state);
  const items = lines.map((line) => LIST_ITEM.exec(line.text));
  const first = items[0];
  const firstLine = lines[0];
  if (!first || !firstLine || items.some((item) => item === null)) return null;
  const own = first[1]?.length ?? 0;
  const above = firstLine.start === 0 ? [] : state.text.slice(0, firstLine.start - 1).split("\n");

  let delta: number;
  if (shift) {
    if (own === 0) return null;
    const parent = [...above].reverse().map((text) => LIST_ITEM.exec(text)).find((item) => item && (item[1]?.length ?? 0) < own);
    delta = own - (parent ? (parent[1]?.length ?? 0) : Math.max(own - 2, 0));
  } else {
    const previous = LIST_ITEM.exec(above[above.length - 1] ?? "");
    if (!previous) return null;
    delta = previous[0].length - own;
    if (delta <= 0) return null;
  }

  const splices = lines.map((line, i): Splice => {
    const lineIndent = items[i]?.[1]?.length ?? 0;
    return shift
      ? { at: line.start, del: Math.min(delta, lineIndent), ins: "" }
      : { at: line.start, del: 0, ins: " ".repeat(delta) };
  });
  return applySplices(state, splices);
}

/** A selection pasted over with a single http(s) URL becomes a link: `[selection](url)`; null otherwise. */
export function pasteUrl(state: EditState, url: string): EditState | null {
  const link = url.trim();
  const selected = state.text.slice(state.selectionStart, state.selectionEnd);
  if (selected.trim() === "" || selected.includes("\n") || !URL_TEXT.test(link)) return null;
  const inserted = `[${selected}](${link})`;
  const caret = state.selectionStart + inserted.length;
  return {
    text: state.text.slice(0, state.selectionStart) + inserted + state.text.slice(state.selectionEnd),
    selectionStart: caret,
    selectionEnd: caret,
  };
}

const FORMATTERS: Record<FormatAction, (state: EditState) => EditState> = {
  bold: (state) => toggleWrap(state, "**"),
  italic: (state) => toggleWrap(state, "_"),
  strike: (state) => toggleWrap(state, "~~"),
  code: codeBlock,
  link: insertLink,
  quote: (state) => toggleLinePrefix(state, "> "),
  bullet: (state) => toggleLinePrefix(state, "- "),
  numbered: (state) => toggleLinePrefix(state, "1. "),
  task: (state) => toggleLinePrefix(state, "- [ ] "),
  normal: (state) => toggleLinePrefix(state, ""),
  heading1: (state) => toggleLinePrefix(state, "# "),
  heading2: (state) => toggleLinePrefix(state, "## "),
  heading3: (state) => toggleLinePrefix(state, "### "),
  heading4: (state) => toggleLinePrefix(state, "#### "),
  table: insertTable,
  rule: (state) => insertBlock(state, "rule"),
  details: (state) => insertBlock(state, "details"),
  mermaid: (state) => insertBlock(state, "mermaid"),
  slash: insertSlash,
};

/** The edit a toolbar button or keyboard shortcut stands for. */
export function format(state: EditState, action: FormatAction): EditState {
  return FORMATTERS[action](state);
}
