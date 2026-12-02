/** Where the drawer search looks: the rendered description and the rendered body of every comment. */
const SEARCH_ROOTS = '[data-drawer-section="description"] .gitlab-html, [data-drawer-section="activity"] .issue-note-entry .gitlab-html';
const HIT_ATTRIBUTE = "data-drawer-hit";
const CURRENT_ATTRIBUTE = "data-drawer-hit-current";
/** Text that is not prose: never highlighted. */
const SKIPPED = "script, style, svg, .gitlab-mermaid, pre[hidden], mark[data-drawer-hit]";

const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Wraps every case-insensitive plain-text match of `query` in the rendered description and comments
 * in a `<mark data-drawer-hit>`. It works on text nodes with a `Range` and builds no HTML, so a match
 * can never create elements. Returns the marks in DOM order.
 */
export function highlightMatches(drawer: HTMLElement, query: string): HTMLElement[] {
  clearHighlights(drawer);
  if (query === "") return [];
  const pattern = new RegExp(escapePattern(query), "giu");
  const found: Text[] = [];
  for (const root of drawer.querySelectorAll(SEARCH_ROOTS)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text && node.data.trim() !== "") found.push(node);
    }
  }
  const marks: HTMLElement[] = [];
  for (const node of found) {
    const spans = [...node.data.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length] as const);
    // Last match first: splitting the text node leaves the earlier offsets valid.
    const created: HTMLElement[] = [];
    for (const [start, end] of spans.reverse()) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const mark = document.createElement("mark");
      mark.setAttribute(HIT_ATTRIBUTE, "");
      range.surroundContents(mark);
      created.unshift(mark);
    }
    marks.push(...created);
  }
  return marks;
}

/** The marks currently in the drawer, in DOM order. */
export function currentHighlights(drawer: HTMLElement): HTMLElement[] {
  return [...drawer.querySelectorAll<HTMLElement>(`mark[${HIT_ATTRIBUTE}]`)];
}

/** Marks one hit as the current one. */
export function markCurrent(drawer: HTMLElement, mark: HTMLElement | null): void {
  drawer.querySelectorAll(`[${CURRENT_ATTRIBUTE}]`).forEach((el) => el.removeAttribute(CURRENT_ATTRIBUTE));
  mark?.setAttribute(CURRENT_ATTRIBUTE, "");
}

/** Takes the marks out again and joins the text nodes they split. */
export function clearHighlights(drawer: HTMLElement): void {
  const parents = new Set<Node>();
  for (const mark of currentHighlights(drawer)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parents.add(parent);
  }
  parents.forEach((parent) => parent.normalize());
}
