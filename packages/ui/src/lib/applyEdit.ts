import { format, type EditState, type FormatAction } from "./markdownEdit";

export function readEditState(textarea: HTMLTextAreaElement): EditState {
  return { text: textarea.value, selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd };
}

/** The part of `before.text` that `after.text` replaces: what both share at the start and at the end stays. */
function changedRange(before: string, after: string): { from: number; to: number; insert: string } {
  const limit = Math.min(before.length, after.length);
  let from = 0;
  while (from < limit && before.charAt(from) === after.charAt(from)) from++;
  let shared = 0;
  while (shared < limit - from && before.charAt(before.length - 1 - shared) === after.charAt(after.length - 1 - shared)) shared++;
  return { from, to: before.length - shared, insert: after.slice(from, after.length - shared) };
}

function execInsert(insert: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  return insert === "" ? document.execCommand("delete") : document.execCommand("insertText", false, insert);
}

/**
 * Turns the textarea's `before` state into `after`. Only the changed range is replaced, through
 * `execCommand("insertText")` so that the browser keeps it on the undo stack (Ctrl+Z). Where that is
 * unavailable or leaves another text, the value is set and an `input` event dispatched, which reaches the
 * controlled `onChange` like typing does (but without undo).
 */
export function applyEdit(textarea: HTMLTextAreaElement, before: EditState, after: EditState): void {
  textarea.focus();
  const { from, to, insert } = changedRange(before.text, after.text);
  if (from !== to || insert !== "") {
    textarea.setSelectionRange(from, to);
    if (!execInsert(insert) || textarea.value !== after.text) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setValue?.call(textarea, after.text);
      textarea.setSelectionRange(after.selectionStart, after.selectionEnd);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  textarea.setSelectionRange(after.selectionStart, after.selectionEnd);
}

/** Runs a toolbar action or shortcut on the textarea's text and selection. */
export function applyFormat(textarea: HTMLTextAreaElement, action: FormatAction): void {
  const before = readEditState(textarea);
  applyEdit(textarea, before, format(before, action));
}
