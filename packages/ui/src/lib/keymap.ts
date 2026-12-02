/**
 * The keyboard map of the dashboard: the bindings and the parser that turns key
 * presses into command ids. Pure: no DOM, no timers. `vimKeys.ts` wires it to the window.
 */

export type CommandId =
  | "move.down"
  | "move.up"
  | "move.first"
  | "move.last"
  | "move.halfDown"
  | "move.halfUp"
  | "list.focus"
  | "panel.focus"
  | "panel.next"
  | "panel.prev"
  | "panel.toggle"
  | "panel.apply"
  | "panel.leave"
  | "drawer.top"
  | "drawer.bottom"
  | "drawer.halfDown"
  | "drawer.halfUp"
  | "drawer.narrower"
  | "drawer.wider"
  | "drawer.defaultWidth"
  | "drawer.close"
  | "drawer.section"
  | "page.next"
  | "page.prev"
  | "column.prev"
  | "column.next"
  | "cursor.clear"
  | "issue.open"
  | "issue.preview"
  | "issue.new"
  | "standup.markOpened"
  | "standup.toggle"
  | "standup.filter"
  | "standup.reset"
  | "standup.undo"
  | "issue.openGitlab"
  | "copy.reference"
  | "copy.url"
  | "edit.assignees"
  | "edit.labels"
  | "edit.milestone"
  | "edit.dueDate"
  | "edit.description"
  | "comment.focus"
  | "search.focus"
  | "search.assignee"
  | "search.label"
  | "search.milestone"
  | "filter.removeLast"
  | "filter.clearAll"
  | "view.table"
  | "view.board"
  | "charts.toggle"
  | "scope.focus"
  | "help.toggle";

/**
 * `drawer` while the keyboard works in the open issue drawer, `panel` while a chart panel has
 * focus, `list` otherwise (also while the drawer only previews the issue under the list cursor).
 */
export type KeyContext = "list" | "drawer" | "panel";

export type BindingGroup = "Move" | "Panels" | "Search & filters" | "Issue" | "Standup" | "Views";

export interface Binding {
  id: CommandId;
  /** Alternative key sequences; a sequence is a list of key tokens (see `eventToken`). */
  keys: readonly (readonly string[])[];
  /** The contexts the binding is active in; absent means all of them. */
  when?: KeyContext | readonly KeyContext[];
  group: BindingGroup;
  /** Shown in the cheat sheet and the which-key hint; bindings with the same id and label share a row. */
  label: string;
}

export const GROUPS: readonly BindingGroup[] = ["Move", "Panels", "Search & filters", "Issue", "Standup", "Views"];

function activeIn(binding: Binding, context: KeyContext): boolean {
  const { when } = binding;
  if (when === undefined) return true;
  return typeof when === "string" ? when === context : when.includes(context);
}

/** A sequence is dropped when its next key does not come within this time. */
export const SEQUENCE_TIMEOUT_MS = 1000;

export const BINDINGS: readonly Binding[] = [
  { id: "move.down", keys: [["j"]], when: ["list", "drawer"], group: "Move", label: "Next issue" },
  { id: "move.down", keys: [["ArrowDown"]], when: "list", group: "Move", label: "Next issue" },
  { id: "move.up", keys: [["k"]], when: ["list", "drawer"], group: "Move", label: "Previous issue" },
  { id: "move.up", keys: [["ArrowUp"]], when: "list", group: "Move", label: "Previous issue" },
  { id: "move.first", keys: [["g", "g"]], when: "list", group: "Move", label: "First issue" },
  { id: "move.last", keys: [["G"]], when: "list", group: "Move", label: "Last issue" },
  { id: "move.halfDown", keys: [["Ctrl-d"], ["PageDown"]], when: "list", group: "Move", label: "Half a page down" },
  { id: "move.halfUp", keys: [["Ctrl-u"], ["PageUp"]], when: "list", group: "Move", label: "Half a page up" },
  { id: "drawer.top", keys: [["g", "g"]], when: "drawer", group: "Move", label: "Scroll the issue to the top" },
  { id: "drawer.bottom", keys: [["G"]], when: "drawer", group: "Move", label: "Scroll the issue to the bottom" },
  { id: "drawer.halfDown", keys: [["Ctrl-d"], ["PageDown"]], when: "drawer", group: "Move", label: "Scroll the issue half a page down" },
  { id: "drawer.halfUp", keys: [["Ctrl-u"], ["PageUp"]], when: "drawer", group: "Move", label: "Scroll the issue half a page up" },
  { id: "page.next", keys: [["]"]], when: "list", group: "Move", label: "Next page" },
  { id: "page.prev", keys: [["["]], when: "list", group: "Move", label: "Previous page" },
  { id: "column.prev", keys: [["h"]], when: "list", group: "Move", label: "Previous column (board)" },
  { id: "column.next", keys: [["l"]], when: "list", group: "Move", label: "Next column (board)" },
  { id: "cursor.clear", keys: [["Escape"]], when: "list", group: "Move", label: "Hide the cursor" },

  { id: "panel.focus", keys: [["1"]], when: ["list", "panel"], group: "Panels", label: "Releases panel" },
  { id: "panel.focus", keys: [["2"]], when: ["list", "panel"], group: "Panels", label: "Open mix panel" },
  { id: "panel.focus", keys: [["3"]], when: ["list", "panel"], group: "Panels", label: "Workflow state panel" },
  { id: "panel.focus", keys: [["4"]], when: ["list", "panel"], group: "Panels", label: "Daily new vs. closed panel" },
  { id: "panel.focus", keys: [["5"]], when: ["list", "panel"], group: "Panels", label: "Issue quality signals panel" },
  { id: "panel.focus", keys: [["6"]], when: ["list", "panel"], group: "Panels", label: "Unscheduled milestones panel" },
  { id: "list.focus", keys: [["0"]], when: ["list", "panel"], group: "Panels", label: "Back to the issue list" },
  { id: "panel.next", keys: [["j"], ["l"], ["ArrowDown"], ["ArrowRight"]], when: "panel", group: "Panels", label: "Next item in the panel" },
  { id: "panel.prev", keys: [["k"], ["h"], ["ArrowUp"], ["ArrowLeft"]], when: "panel", group: "Panels", label: "Previous item in the panel" },
  { id: "panel.toggle", keys: [["Space"]], when: "panel", group: "Panels", label: "Toggle the item's filter" },
  { id: "panel.apply", keys: [["Enter"]], when: "panel", group: "Panels", label: "Apply the filter and go to the list" },
  { id: "panel.leave", keys: [["Escape"]], when: "panel", group: "Panels", label: "Leave the panel" },

  { id: "search.focus", keys: [["/"]], group: "Search & filters", label: "Search issues" },
  { id: "search.assignee", keys: [["@"]], group: "Search & filters", label: "Search by assignee" },
  { id: "search.label", keys: [["~"]], group: "Search & filters", label: "Search by label" },
  { id: "search.milestone", keys: [["%"]], group: "Search & filters", label: "Search by milestone" },
  { id: "filter.removeLast", keys: [["x"]], group: "Search & filters", label: "Remove the last filter (not the scope)" },
  { id: "filter.clearAll", keys: [["X"]], group: "Search & filters", label: "Clear all filters (keeps the scope)" },

  { id: "issue.open", keys: [["Enter"], ["o"]], when: "list", group: "Issue", label: "Open the issue" },
  { id: "issue.preview", keys: [["Space"]], when: "list", group: "Issue", label: "Preview the issue (again to close)" },
  { id: "drawer.close", keys: [["Space"]], when: "drawer", group: "Issue", label: "Close the issue" },
  { id: "drawer.section", keys: [["1"]], when: "drawer", group: "Issue", label: "Jump to the description" },
  { id: "drawer.section", keys: [["2"]], when: "drawer", group: "Issue", label: "Jump to the child items" },
  { id: "drawer.section", keys: [["3"]], when: "drawer", group: "Issue", label: "Jump to the linked items" },
  { id: "drawer.section", keys: [["4"]], when: "drawer", group: "Issue", label: "Jump to the activity" },
  { id: "edit.assignees", keys: [["a"]], when: "drawer", group: "Issue", label: "Edit assignees" },
  { id: "edit.labels", keys: [["l"]], when: "drawer", group: "Issue", label: "Edit labels" },
  { id: "edit.milestone", keys: [["m"]], when: "drawer", group: "Issue", label: "Edit milestone" },
  { id: "edit.dueDate", keys: [["d"]], when: "drawer", group: "Issue", label: "Edit due date" },
  { id: "edit.description", keys: [["e"]], when: "drawer", group: "Issue", label: "Edit description" },
  { id: "comment.focus", keys: [["r"]], when: "drawer", group: "Issue", label: "Write a comment" },
  { id: "drawer.narrower", keys: [["<"]], when: ["drawer", "list"], group: "Issue", label: "Narrower drawer" },
  { id: "drawer.wider", keys: [[">"]], when: ["drawer", "list"], group: "Issue", label: "Wider drawer" },
  { id: "drawer.defaultWidth", keys: [["="]], when: ["drawer", "list"], group: "Issue", label: "Default drawer width" },
  { id: "copy.reference", keys: [["y", "y"]], group: "Issue", label: "Copy the issue reference" },
  { id: "copy.url", keys: [["y", "u"]], group: "Issue", label: "Copy the issue link" },
  { id: "issue.openGitlab", keys: [["g", "x"]], group: "Issue", label: "Open in GitLab" },
  { id: "issue.new", keys: [["c"]], group: "Issue", label: "New issue" },

  { id: "standup.markOpened", keys: [["Enter"], ["o"]], when: "drawer", group: "Standup", label: "Mark the issue in the drawer as covered" },
  { id: "standup.toggle", keys: [["v"]], when: ["list", "drawer"], group: "Standup", label: "Mark or unmark the issue as covered today" },
  { id: "standup.filter", keys: [["V"]], when: "list", group: "Standup", label: "Cycle the covered filter" },
  { id: "standup.reset", keys: [["R"]], when: ["list", "drawer"], group: "Standup", label: "Reset today's covered issues" },
  { id: "standup.undo", keys: [["u"]], when: ["list", "drawer"], group: "Standup", label: "Undo the reset (a few seconds)" },

  { id: "view.table", keys: [["g", "t"]], group: "Views", label: "Table view" },
  { id: "view.board", keys: [["g", "b"]], group: "Views", label: "Board view" },
  { id: "charts.toggle", keys: [["g", "c"]], group: "Views", label: "Show or hide the charts" },
  { id: "scope.focus", keys: [["g", "s"]], group: "Views", label: "Filter the scope" },
  { id: "help.toggle", keys: [["?"]], group: "Views", label: "Keyboard shortcuts" },
];

/** The parts of a `KeyboardEvent` the parser reads. */
export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
  "Dead",
  "Process",
  "Unidentified",
]);

/**
 * The token of a key press, or null when the press is not for the keymap: a modifier on its
 * own, Meta, Alt with a letter or digit, or Ctrl with anything but d and u. Alt with a symbol
 * passes, because AltGr layouts type `@` and `~` that way.
 */
export function eventToken(event: KeyEventLike): string | null {
  const { key } = event;
  if (MODIFIER_KEYS.has(key) || event.metaKey) return null;
  if (event.altKey && (key.length !== 1 || /[\p{L}\p{N}]/u.test(key))) return null;
  if (event.ctrlKey && !event.altKey) {
    const letter = key.toLowerCase();
    return !event.shiftKey && (letter === "d" || letter === "u") ? `Ctrl-${letter}` : null;
  }
  if (key === " ") return event.shiftKey ? "Shift-Space" : "Space";
  return key;
}

export type FeedResult =
  | { kind: "command"; id: CommandId; key: string }
  | { kind: "pending"; keys: string[] }
  /** Escape dropped a pending sequence. */
  | { kind: "cancel" }
  | { kind: "none" };

export interface PendingState {
  keys: string[];
}

export interface Keymap {
  feed: (token: string, context: KeyContext, now?: number) => FeedResult;
  pending: () => PendingState | null;
  reset: () => void;
}

/**
 * A parser for single keys and multi-key sequences (`gg`). A sequence that does not continue
 * within `timeoutMs`, or whose next key matches nothing, is dropped. No binding is both a
 * complete sequence and the start of a longer one.
 */
export function createKeymap(
  bindings: readonly Binding[] = BINDINGS,
  timeoutMs: number = SEQUENCE_TIMEOUT_MS,
): Keymap {
  let keys: string[] = [];
  let lastAt = 0;

  const reset = () => {
    keys = [];
  };

  const feed = (token: string, context: KeyContext, now: number = Date.now()): FeedResult => {
    if (keys.length > 0 && now - lastAt > timeoutMs) reset();
    if (token === "Escape" && keys.length > 0) {
      reset();
      return { kind: "cancel" };
    }
    lastAt = now;

    const candidate = [...keys, token];
    let exact: Binding | null = null;
    let longer = false;
    for (const binding of bindings) {
      if (!activeIn(binding, context)) continue;
      for (const sequence of binding.keys) {
        if (sequence.length < candidate.length) continue;
        if (!candidate.every((key, i) => sequence[i] === key)) continue;
        if (sequence.length === candidate.length) exact ??= binding;
        else longer = true;
      }
    }

    if (longer) {
      keys = candidate;
      return { kind: "pending", keys: [...keys] };
    }
    if (exact) {
      const result: FeedResult = { kind: "command", id: exact.id, key: token };
      reset();
      return result;
    }
    reset();
    return { kind: "none" };
  };

  const pending = (): PendingState | null => (keys.length > 0 ? { keys: [...keys] } : null);

  return { feed, pending, reset };
}

/** The bindings that continue the pending `keys` in `context`, with the key that comes next. */
export function continuations(
  keys: readonly string[],
  context: KeyContext,
  bindings: readonly Binding[] = BINDINGS,
): { next: string; binding: Binding }[] {
  const found: { next: string; binding: Binding }[] = [];
  for (const binding of bindings) {
    if (!activeIn(binding, context)) continue;
    for (const sequence of binding.keys) {
      if (sequence.length <= keys.length || !keys.every((key, i) => sequence[i] === key)) continue;
      found.push({ next: sequence[keys.length] ?? "", binding });
    }
  }
  return found;
}

const KEY_NAMES: Record<string, string> = {
  ArrowDown: "↓",
  ArrowUp: "↑",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  PageDown: "PgDn",
  PageUp: "PgUp",
};

/** How a key token reads in the cheat sheet. */
export function displayKey(token: string): string {
  return KEY_NAMES[token] ?? token.replace(/^Ctrl-/, "Ctrl+");
}

export interface CheatSheetRow {
  label: string;
  /** Each entry is one way to press it, as display strings of its keys. */
  sequences: string[][];
}

/** The bindings of a group as cheat sheet rows; bindings with the same id and label share one. */
export function cheatSheetRows(
  group: BindingGroup,
  bindings: readonly Binding[] = BINDINGS,
): CheatSheetRow[] {
  const rows = new Map<string, CheatSheetRow>();
  for (const binding of bindings) {
    if (binding.group !== group) continue;
    const key = `${binding.id}:${binding.label}`;
    const row = rows.get(key) ?? { label: binding.label, sequences: [] };
    for (const sequence of binding.keys) row.sequences.push(sequence.map(displayKey));
    rows.set(key, row);
  }
  return [...rows.values()];
}

export const SHORTCUTS_STORAGE_KEY = "pulse_keyboard_shortcuts";

/** The stored preference; on unless the user turned it off. */
export function parseShortcutsPreference(raw: string | null): boolean {
  return raw !== "off";
}
