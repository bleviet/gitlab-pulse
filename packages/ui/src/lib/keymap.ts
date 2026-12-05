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
  | "jump.open"
  | "jump.next"
  | "jump.prev"
  | "list.focus"
  | "pane.left"
  | "pane.right"
  | "panel.enter"
  | "panel.focus"
  | "panel.next"
  | "panel.prev"
  | "panel.toggle"
  | "panel.apply"
  | "panel.leave"
  | "drawer.lineDown"
  | "drawer.lineUp"
  | "drawer.nextIssue"
  | "drawer.prevIssue"
  | "drawer.top"
  | "drawer.bottom"
  | "drawer.halfDown"
  | "drawer.halfUp"
  | "drawer.narrower"
  | "drawer.wider"
  | "drawer.maximize"
  | "drawer.defaultWidth"
  | "drawer.close"
  | "drawer.section"
  | "drawer.sectionNext"
  | "drawer.sectionPrev"
  | "drawer.back"
  | "drawer.forward"
  | "drawer.search"
  | "find.next"
  | "find.prev"
  | "zone.next"
  | "zone.prev"
  | "zone.first"
  | "zone.last"
  | "zone.leave"
  | "zone.activate"
  | "zone.toggle"
  | "zone.copyRef"
  | "zone.copyUrl"
  | "zone.open"
  | "zone.reply"
  | "zone.edit"
  | "zone.filter"
  | "zone.order"
  | "page.next"
  | "page.prev"
  | "column.prev"
  | "column.next"
  | "cursor.clear"
  | "issue.open"
  | "issue.new"
  | "reminder.edit"
  | "standup.markOpened"
  | "standup.toggle"
  | "standup.filter"
  | "state.cycle"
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
  | "view.issues"
  | "view.mergeRequests"
  | "view.todos"
  | "list.mine"
  | "todo.done"
  | "charts.toggle"
  | "scope.focus"
  | "help.toggle";

/**
 * `drawer` while the keyboard works in the open issue drawer, `zone` while it works inside one
 * section of the drawer (entered with a number key), `panel` while a chart panel has focus,
 * `list` otherwise.
 */
export type KeyContext = "list" | "drawer" | "zone" | "panel";

/** The part of the screen the keyboard works in: the chart panels, the issue list or the open drawer. */
export type KeyPane = "charts" | "list" | "drawer";

export type BindingGroup = "Move" | "Panes" | "Panels" | "Search & filters" | "Issue" | "Drawer" | "Standup" | "Views";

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

export const GROUPS: readonly BindingGroup[] = ["Move", "Panes", "Panels", "Search & filters", "Issue", "Drawer", "Standup", "Views"];

function activeIn(binding: Binding, context: KeyContext): boolean {
  const { when } = binding;
  if (when === undefined) return true;
  return typeof when === "string" ? when === context : when.includes(context);
}

/** A sequence is dropped when its next key does not come within this time. */
export const SEQUENCE_TIMEOUT_MS = 1000;

export const BINDINGS: readonly Binding[] = [
  { id: "move.down", keys: [["j"]], when: "list", group: "Move", label: "Next item" },
  { id: "move.down", keys: [["ArrowDown"]], when: "list", group: "Move", label: "Next item" },
  { id: "move.up", keys: [["k"]], when: "list", group: "Move", label: "Previous item" },
  { id: "move.up", keys: [["ArrowUp"]], when: "list", group: "Move", label: "Previous item" },
  { id: "move.first", keys: [["g", "g"]], when: "list", group: "Move", label: "First item" },
  { id: "move.last", keys: [["G"]], when: "list", group: "Move", label: "Last item" },
  { id: "move.halfDown", keys: [["Ctrl-d"], ["PageDown"]], when: "list", group: "Move", label: "Half a page down" },
  { id: "move.halfUp", keys: [["Ctrl-u"], ["PageUp"]], when: "list", group: "Move", label: "Half a page up" },
  { id: "drawer.lineDown", keys: [["j"]], when: "drawer", group: "Move", label: "Scroll the issue down" },
  { id: "drawer.lineUp", keys: [["k"]], when: "drawer", group: "Move", label: "Scroll the issue up" },
  { id: "drawer.nextIssue", keys: [["J"]], when: "drawer", group: "Move", label: "Next issue of the list" },
  { id: "drawer.prevIssue", keys: [["K"]], when: "drawer", group: "Move", label: "Previous issue of the list" },
  { id: "drawer.top", keys: [["g", "g"]], when: "drawer", group: "Move", label: "Scroll the issue to the top" },
  { id: "drawer.bottom", keys: [["G"]], when: "drawer", group: "Move", label: "Scroll the issue to the bottom" },
  { id: "drawer.halfDown", keys: [["Ctrl-d"], ["PageDown"]], when: ["drawer", "zone"], group: "Move", label: "Scroll the issue half a page down" },
  { id: "drawer.halfUp", keys: [["Ctrl-u"], ["PageUp"]], when: ["drawer", "zone"], group: "Move", label: "Scroll the issue half a page up" },
  { id: "jump.open", keys: [["s"]], when: "list", group: "Move", label: "Jump to an issue (type, then a label)" },
  { id: "jump.next", keys: [["n"]], when: "list", group: "Move", label: "Next match of the last jump" },
  { id: "jump.prev", keys: [["N"]], when: "list", group: "Move", label: "Previous match of the last jump" },
  { id: "page.next", keys: [["]"]], when: "list", group: "Move", label: "Next page" },
  { id: "page.prev", keys: [["["]], when: "list", group: "Move", label: "Previous page" },
  { id: "column.prev", keys: [["h"]], when: "list", group: "Move", label: "Previous column (board)" },
  { id: "column.next", keys: [["l"]], when: "list", group: "Move", label: "Next column (board)" },
  { id: "cursor.clear", keys: [["Escape"]], when: "list", group: "Move", label: "Hide the cursor (with the drawer open: close it)" },

  { id: "pane.left", keys: [["Ctrl-h"]], group: "Panes", label: "Focus the pane to the left (drawer to list, list to the charts)" },
  { id: "pane.right", keys: [["Ctrl-l"]], group: "Panes", label: "Focus the pane to the right (charts to list, list to the open drawer)" },
  { id: "issue.open", keys: [["Enter"], ["o"], ["Space"]], when: "list", group: "Panes", label: "Open the item and stay in the list: in the drawer for an issue (Enter or Space on the open issue closes it) and for a to-do on one, else in GitLab" },
  { id: "drawer.close", keys: [["Space"]], when: "drawer", group: "Panes", label: "Close the issue and go back to the list" },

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

  { id: "search.focus", keys: [["/"]], when: ["list", "panel"], group: "Search & filters", label: "Search the list" },
  { id: "search.assignee", keys: [["@"]], group: "Search & filters", label: "Search by assignee" },
  { id: "search.label", keys: [["~"]], group: "Search & filters", label: "Search by label" },
  { id: "search.milestone", keys: [["%"]], group: "Search & filters", label: "Search by milestone" },
  { id: "filter.removeLast", keys: [["x"]], group: "Search & filters", label: "Remove the last filter (not the scope)" },
  { id: "filter.clearAll", keys: [["X"]], group: "Search & filters", label: "Clear all filters (keeps the scope)" },
  { id: "list.mine", keys: [["M"]], when: "list", group: "Search & filters", label: "Mine: only your issues or merge requests" },
  { id: "state.cycle", keys: [["S"]], when: "list", group: "Search & filters", label: "Cycle Open, Closed and All issues" },

  { id: "edit.assignees", keys: [["a"]], when: ["drawer", "zone"], group: "Issue", label: "Edit assignees" },
  { id: "edit.labels", keys: [["l"]], when: ["drawer", "zone"], group: "Issue", label: "Edit labels" },
  { id: "edit.milestone", keys: [["m"]], when: ["drawer", "zone"], group: "Issue", label: "Edit milestone" },
  { id: "edit.dueDate", keys: [["d"]], when: ["drawer", "zone"], group: "Issue", label: "Edit due date" },
  { id: "edit.description", keys: [["e"]], when: "drawer", group: "Issue", label: "Edit description" },
  { id: "comment.focus", keys: [["r"]], when: "drawer", group: "Issue", label: "Write a comment" },
  { id: "drawer.narrower", keys: [["<"]], when: ["drawer", "zone", "list"], group: "Issue", label: "Narrower drawer" },
  { id: "drawer.wider", keys: [[">"]], when: ["drawer", "zone", "list"], group: "Issue", label: "Wider drawer" },
  { id: "drawer.defaultWidth", keys: [["="]], when: ["drawer", "zone", "list"], group: "Issue", label: "Default drawer width" },
  { id: "drawer.maximize", keys: [["z"]], when: ["drawer", "zone", "list"], group: "Issue", label: "Maximize or restore the drawer" },
  { id: "copy.reference", keys: [["y", "y"]], when: ["list", "drawer", "panel"], group: "Issue", label: "Copy the issue reference" },
  { id: "copy.url", keys: [["y", "u"]], when: ["list", "drawer", "panel"], group: "Issue", label: "Copy the issue link" },
  { id: "issue.openGitlab", keys: [["g", "x"]], when: ["list", "drawer", "panel"], group: "Issue", label: "Open in GitLab" },
  { id: "issue.new", keys: [["c"]], group: "Issue", label: "New issue" },
  { id: "todo.done", keys: [["D"]], when: "list", group: "Issue", label: "In the to-dos: mark the to-do under the cursor as done" },
  { id: "reminder.edit", keys: [["b"]], when: ["list", "drawer", "zone"], group: "Issue", label: "Remind me about the issue" },

  { id: "drawer.section", keys: [["1"]], when: ["drawer", "zone"], group: "Drawer", label: "Enter the description" },
  { id: "drawer.section", keys: [["2"]], when: ["drawer", "zone"], group: "Drawer", label: "Enter the child items" },
  { id: "drawer.section", keys: [["3"]], when: ["drawer", "zone"], group: "Drawer", label: "Enter the linked items" },
  { id: "drawer.section", keys: [["4"]], when: ["drawer", "zone"], group: "Drawer", label: "Enter the development section (merge requests, branches)" },
  { id: "drawer.section", keys: [["5"]], when: ["drawer", "zone"], group: "Drawer", label: "Enter the activity" },
  { id: "drawer.sectionNext", keys: [["}"]], when: ["drawer", "zone"], group: "Drawer", label: "Jump to the next section (in a section: enter it)" },
  { id: "drawer.sectionPrev", keys: [["{"]], when: ["drawer", "zone"], group: "Drawer", label: "Jump to the previous section (in a section: enter it)" },
  { id: "zone.next", keys: [["j"], ["ArrowDown"]], when: "zone", group: "Drawer", label: "In a section: next item" },
  { id: "zone.prev", keys: [["k"], ["ArrowUp"]], when: "zone", group: "Drawer", label: "In a section: previous item" },
  { id: "zone.first", keys: [["g", "g"]], when: "zone", group: "Drawer", label: "In a section: first item" },
  { id: "zone.last", keys: [["G"]], when: "zone", group: "Drawer", label: "In a section: last item" },
  { id: "zone.leave", keys: [["Escape"]], when: "zone", group: "Drawer", label: "Leave the section (from a thread's replies: back to the thread)" },
  { id: "zone.activate", keys: [["Enter"]], when: "zone", group: "Drawer", label: "Open the item; on a thread, step into its replies" },
  { id: "zone.toggle", keys: [["Space"]], when: "zone", group: "Drawer", label: "Hide or show the replies of a thread" },
  { id: "zone.copyRef", keys: [["y", "y"]], when: "zone", group: "Drawer", label: "Copy the item's reference, branch name or comment link" },
  { id: "zone.copyUrl", keys: [["y", "u"]], when: "zone", group: "Drawer", label: "Copy the item's link" },
  { id: "zone.open", keys: [["g", "x"]], when: "zone", group: "Drawer", label: "Open the item in GitLab" },
  { id: "zone.reply", keys: [["r"]], when: "zone", group: "Drawer", label: "Reply to the thread under the cursor (elsewhere: write a comment)" },
  { id: "zone.edit", keys: [["e"]], when: "zone", group: "Drawer", label: "Edit the comment under the cursor (elsewhere: edit the description)" },
  { id: "zone.filter", keys: [["f"]], when: "zone", group: "Drawer", label: "In the activity: switch between comments only and all" },
  { id: "zone.order", keys: [["o"]], when: "zone", group: "Drawer", label: "In the activity: switch between oldest and newest first" },
  { id: "drawer.back", keys: [["H"]], when: ["drawer", "zone"], group: "Drawer", label: "Back to the previous issue" },
  { id: "drawer.forward", keys: [["L"]], when: ["drawer", "zone"], group: "Drawer", label: "Forward to the next issue" },
  { id: "drawer.search", keys: [["/"]], when: ["drawer", "zone"], group: "Drawer", label: "Search the description and comments" },
  { id: "find.next", keys: [["n"]], when: ["drawer", "zone"], group: "Drawer", label: "Next search match" },
  { id: "find.prev", keys: [["N"]], when: ["drawer", "zone"], group: "Drawer", label: "Previous search match" },

  { id: "standup.markOpened", keys: [["Enter"], ["o"]], when: "drawer", group: "Standup", label: "Mark the issue in the drawer as covered" },
  { id: "standup.toggle", keys: [["v"]], when: ["list", "drawer", "zone"], group: "Standup", label: "Mark or unmark the issue as covered today" },
  { id: "standup.filter", keys: [["V"]], when: "list", group: "Standup", label: "Cycle the covered filter" },
  { id: "standup.reset", keys: [["R"]], when: ["list", "drawer", "zone"], group: "Standup", label: "Reset today's covered issues" },
  { id: "standup.undo", keys: [["u"]], when: ["list", "drawer", "zone"], group: "Standup", label: "Undo the reset (a few seconds)" },

  { id: "view.table", keys: [["g", "t"]], group: "Views", label: "Table view" },
  { id: "view.board", keys: [["g", "b"]], group: "Views", label: "Board view" },
  { id: "view.issues", keys: [["g", "i"]], group: "Views", label: "Issues" },
  { id: "view.mergeRequests", keys: [["g", "m"]], group: "Views", label: "Merge requests" },
  { id: "view.todos", keys: [["g", "d"]], group: "Views", label: "To-dos" },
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
 * own, Meta, Alt with a letter or digit, or Ctrl with anything but d, u, h and l. Alt with a symbol
 * passes, because AltGr layouts type `@` and `~` that way.
 */
export function eventToken(event: KeyEventLike): string | null {
  const { key } = event;
  if (MODIFIER_KEYS.has(key) || event.metaKey) return null;
  if (event.altKey && (key.length !== 1 || /[\p{L}\p{N}]/u.test(key))) return null;
  if (event.ctrlKey && !event.altKey) {
    const letter = key.toLowerCase();
    return !event.shiftKey && (letter === "d" || letter === "u" || letter === "h" || letter === "l")
      ? `Ctrl-${letter}`
      : null;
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

export const SHORTCUTS_STORAGE_KEY = "insights_keyboard_shortcuts";

/** The stored preference; on unless the user turned it off. */
export function parseShortcutsPreference(raw: string | null): boolean {
  return raw !== "off";
}
