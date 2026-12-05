import { describe, expect, it } from "vitest";
import {
  BINDINGS,
  cheatSheetRows,
  continuations,
  createKeymap,
  eventToken,
  parseShortcutsPreference,
  SEQUENCE_TIMEOUT_MS,
  type KeyContext,
  type KeyEventLike,
} from "../keymap";

const press = (
  key: string,
  mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {},
) => eventToken({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });

const inContext = (when: (typeof BINDINGS)[number]["when"], context: KeyContext): boolean =>
  when === undefined || (typeof when === "string" ? when === context : when.includes(context));

function run(keys: string[], context: KeyContext = "list", start = 0, gap = 10) {
  const keymap = createKeymap();
  return keys.map((key, i) => keymap.feed(key, context, start + i * gap));
}

describe("eventToken", () => {
  it("names plain keys, Space and the two Ctrl bindings", () => {
    expect(press("j")).toBe("j");
    expect(press("G", { shiftKey: true })).toBe("G");
    expect(press("?", { shiftKey: true })).toBe("?");
    expect(press(" ")).toBe("Space");
    expect(press("PageDown")).toBe("PageDown");
    expect(press("d", { ctrlKey: true })).toBe("Ctrl-d");
    expect(press("U", { ctrlKey: true })).toBe("Ctrl-u");
  });

  it("names Ctrl+h and Ctrl+l, but not with Shift, Alt (AltGr) or Meta", () => {
    expect(press("h", { ctrlKey: true })).toBe("Ctrl-h");
    expect(press("L", { ctrlKey: true })).toBe("Ctrl-l");
    expect(press("h", { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(press("h", { ctrlKey: true, altKey: true })).toBeNull();
    expect(press("l", { ctrlKey: true, altKey: true })).toBeNull();
    expect(press("l", { ctrlKey: true, metaKey: true })).toBeNull();
  });

  it("binds the pane keys in every context and lists them in the Panes group", () => {
    for (const context of ["list", "drawer", "zone", "panel"] as const) {
      expect(createKeymap().feed("Ctrl-h", context)).toMatchObject({ kind: "command", id: "pane.left" });
      expect(createKeymap().feed("Ctrl-l", context)).toMatchObject({ kind: "command", id: "pane.right" });
    }
    const rows = cheatSheetRows("Panes");
    expect(rows.find((row) => row.label.startsWith("Focus the pane to the left"))?.sequences).toEqual([["Ctrl+h"]]);
    expect(rows.find((row) => row.label.startsWith("Focus the pane to the right"))?.sequences).toEqual([["Ctrl+l"]]);
    expect(rows.find((row) => row.label.startsWith("Open the item"))?.sequences).toEqual([["Enter"], ["o"], ["Space"]]);
  });

  it("leaves other Ctrl and every Meta combination to the browser", () => {
    expect(press("f", { ctrlKey: true })).toBeNull();
    expect(press("k", { ctrlKey: true })).toBeNull();
    expect(press("d", { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(press("j", { metaKey: true })).toBeNull();
    expect(press("d", { metaKey: true })).toBeNull();
  });

  it("ignores modifiers on their own and Alt with a letter, but lets Alt type a symbol", () => {
    expect(press("Shift", { shiftKey: true })).toBeNull();
    expect(press("Control", { ctrlKey: true })).toBeNull();
    expect(press("j", { altKey: true })).toBeNull();
    expect(press("ArrowLeft", { altKey: true })).toBeNull();
    expect(press("@", { altKey: true })).toBe("@");
    expect(press("@", { altKey: true, ctrlKey: true })).toBe("@");
  });
});

describe("createKeymap", () => {
  it("runs a single key", () => {
    expect(run(["j"])).toEqual([{ kind: "command", id: "move.down", key: "j" }]);
    expect(run(["ArrowDown"])[0]).toMatchObject({ id: "move.down", key: "ArrowDown" });
  });

  it("accepts no count prefix: digits are keys of their own", () => {
    expect(run(["5", "j"])).toEqual([
      { kind: "command", id: "panel.focus", key: "5" },
      { kind: "command", id: "move.down", key: "j" },
    ]);
    expect(run(["4", "0", "G"])[2]).toMatchObject({ id: "move.last" });
    expect(run(["0"])).toEqual([{ kind: "command", id: "list.focus", key: "0" }]);
    expect(run(["7"])).toEqual([{ kind: "none" }]);
  });

  it("completes multi-key sequences and reports the pending key", () => {
    const [g, gg] = run(["g", "g"]);
    expect(g).toEqual({ kind: "pending", keys: ["g"] });
    expect(gg).toMatchObject({ kind: "command", id: "move.first" });
    expect(run(["g", "t"])[1]).toMatchObject({ id: "view.table" });
    expect(run(["g", "b"])[1]).toMatchObject({ id: "view.board" });
    expect(run(["y", "y"])[1]).toMatchObject({ id: "copy.reference" });
    expect(run(["y", "u"])[1]).toMatchObject({ id: "copy.url" });
  });

  it("drops a sequence whose next key does not come in time", () => {
    const keymap = createKeymap();
    expect(keymap.feed("g", "list", 0).kind).toBe("pending");
    // Past the timeout the second g starts a new sequence instead of completing gg.
    expect(keymap.feed("g", "list", SEQUENCE_TIMEOUT_MS + 1)).toMatchObject({ kind: "pending" });
    expect(keymap.feed("g", "list", SEQUENCE_TIMEOUT_MS + 2)).toMatchObject({ id: "move.first" });
  });

  it("keeps a sequence alive while the keys come within the timeout", () => {
    const keymap = createKeymap();
    keymap.feed("g", "list", 0);
    expect(keymap.feed("t", "list", SEQUENCE_TIMEOUT_MS - 1)).toMatchObject({ id: "view.table" });
  });

  it("cancels a pending sequence with Escape", () => {
    const keymap = createKeymap();
    keymap.feed("g", "list", 0);
    expect(keymap.feed("Escape", "list", 5)).toEqual({ kind: "cancel" });
    expect(keymap.pending()).toBeNull();
    expect(keymap.feed("t", "list", 6)).toEqual({ kind: "none" });
    keymap.feed("g", "list", 7);
    expect(keymap.feed("Escape", "list", 8)).toEqual({ kind: "cancel" });
    expect(keymap.feed("j", "list", 9)).toMatchObject({ kind: "command", id: "move.down" });
  });

  it("treats Escape as its own command when nothing is pending", () => {
    expect(run(["Escape"])[0]).toMatchObject({ id: "cursor.clear" });
    expect(run(["Escape"], "drawer")[0]).toEqual({ kind: "none" });
  });

  it("ignores unknown keys and drops the sequence they interrupt", () => {
    expect(run(["q"])).toEqual([{ kind: "none" }]);
    const [g, q, g2] = run(["g", "q", "g"]);
    expect(g.kind).toBe("pending");
    expect(q).toEqual({ kind: "none" });
    expect(g2.kind).toBe("pending");
  });

  it("resolves a key by context", () => {
    expect(run(["l"], "list")[0]).toMatchObject({ id: "column.next" });
    expect(run(["l"], "drawer")[0]).toMatchObject({ id: "edit.labels" });
    expect(run(["a"], "list")).toEqual([{ kind: "none" }]);
    expect(run(["a"], "drawer")[0]).toMatchObject({ id: "edit.assignees" });
    expect(run(["G"], "list")[0]).toMatchObject({ id: "move.last" });
    expect(run(["G"], "drawer")[0]).toMatchObject({ id: "drawer.bottom" });
    // The resize keys also work in the list context.
    for (const [key, id] of [["<", "drawer.narrower"], [">", "drawer.wider"], ["=", "drawer.defaultWidth"]] as const) {
      expect(run([key], "drawer")[0]).toMatchObject({ id });
      expect(run([key], "list")[0]).toMatchObject({ id });
    }
    expect(run(["j"], "drawer")[0]).toMatchObject({ id: "drawer.lineDown" });
    expect(run(["k"], "drawer")[0]).toMatchObject({ id: "drawer.lineUp" });
    expect(run(["J"], "drawer")[0]).toMatchObject({ id: "drawer.nextIssue" });
    expect(run(["K"], "drawer")[0]).toMatchObject({ id: "drawer.prevIssue" });
    expect(run(["J"], "list")).toEqual([{ kind: "none" }]);
    expect(run(["ArrowDown"], "drawer")).toEqual([{ kind: "none" }]);
  });

  it("maps the digits to panels in the list and to sections in the drawer", () => {
    for (const digit of ["1", "2", "3", "4", "5", "6"]) {
      expect(run([digit], "list")[0]).toMatchObject({ id: "panel.focus", key: digit });
      expect(run([digit], "panel")[0]).toMatchObject({ id: "panel.focus", key: digit });
    }
    for (const digit of ["1", "2", "3", "4", "5"]) {
      expect(run([digit], "drawer")[0]).toMatchObject({ id: "drawer.section", key: digit });
      expect(run([digit], "zone")[0]).toMatchObject({ id: "drawer.section", key: digit });
    }
    expect(run(["6"], "drawer")).toEqual([{ kind: "none" }]);
    expect(run(["0"], "panel")[0]).toMatchObject({ id: "list.focus" });
    expect(run(["0"], "drawer")).toEqual([{ kind: "none" }]);
  });

  it("moves inside a panel with the vim and arrow keys, Space, Enter and Escape", () => {
    for (const key of ["j", "l", "ArrowDown", "ArrowRight"]) expect(run([key], "panel")[0]).toMatchObject({ id: "panel.next" });
    for (const key of ["k", "h", "ArrowUp", "ArrowLeft"]) expect(run([key], "panel")[0]).toMatchObject({ id: "panel.prev" });
    expect(run(["Space"], "panel")[0]).toMatchObject({ id: "panel.toggle" });
    expect(run(["Enter"], "panel")[0]).toMatchObject({ id: "panel.apply" });
    expect(run(["Escape"], "panel")[0]).toMatchObject({ id: "panel.leave" });
    expect(run(["G"], "panel")).toEqual([{ kind: "none" }]);
    expect(run(["/"], "panel")[0]).toMatchObject({ id: "search.focus" });
  });

  it("uses Space to open in the list and to close in the drawer, and pages with PageDown and PageUp", () => {
    expect(run(["Space"], "list")[0]).toMatchObject({ id: "issue.open" });
    expect(run(["Space"], "drawer")[0]).toMatchObject({ id: "drawer.close" });
    expect(run(["Shift-Space"], "list")).toEqual([{ kind: "none" }]);
    expect(run(["PageDown"], "list")[0]).toMatchObject({ id: "move.halfDown" });
    expect(run(["PageUp"], "list")[0]).toMatchObject({ id: "move.halfUp" });
    expect(run(["PageDown"], "drawer")[0]).toMatchObject({ id: "drawer.halfDown" });
    expect(run(["PageUp"], "drawer")[0]).toMatchObject({ id: "drawer.halfUp" });
  });
});

describe("the drawer zone and the drawer keys", () => {
  it("moves inside a section with j, k, the arrows, gg, G, Enter, Space and Escape", () => {
    expect(run(["j"], "zone")[0]).toMatchObject({ id: "zone.next" });
    expect(run(["ArrowDown"], "zone")[0]).toMatchObject({ id: "zone.next" });
    expect(run(["k"], "zone")[0]).toMatchObject({ id: "zone.prev" });
    expect(run(["ArrowUp"], "zone")[0]).toMatchObject({ id: "zone.prev" });
    expect(run(["g", "g"], "zone")[1]).toMatchObject({ id: "zone.first" });
    expect(run(["G"], "zone")[0]).toMatchObject({ id: "zone.last" });
    expect(run(["Enter"], "zone")[0]).toMatchObject({ id: "zone.activate" });
    expect(run(["Space"], "zone")[0]).toMatchObject({ id: "zone.toggle" });
    expect(run(["Escape"], "zone")[0]).toMatchObject({ id: "zone.leave" });
    expect(run(["g", "x"], "zone")[1]).toMatchObject({ id: "zone.open" });
    expect(run(["y", "y"], "zone")[1]).toMatchObject({ id: "zone.copyRef" });
    expect(run(["y", "u"], "zone")[1]).toMatchObject({ id: "zone.copyUrl" });
  });

  it("gives r, e and o a section meaning in the zone and keeps their drawer meaning", () => {
    expect(run(["r"], "zone")[0]).toMatchObject({ id: "zone.reply" });
    expect(run(["r"], "drawer")[0]).toMatchObject({ id: "comment.focus" });
    expect(run(["e"], "zone")[0]).toMatchObject({ id: "zone.edit" });
    expect(run(["e"], "drawer")[0]).toMatchObject({ id: "edit.description" });
    expect(run(["o"], "zone")[0]).toMatchObject({ id: "zone.order" });
    expect(run(["o"], "drawer")[0]).toMatchObject({ id: "standup.markOpened" });
    expect(run(["f"], "zone")[0]).toMatchObject({ id: "zone.filter" });
    expect(run(["f"], "drawer")).toEqual([{ kind: "none" }]);
    expect(run(["Space"], "drawer")[0]).toMatchObject({ id: "drawer.close" });
    expect(run(["y", "y"], "drawer")[1]).toMatchObject({ id: "copy.reference" });
    expect(run(["g", "g"], "drawer")[1]).toMatchObject({ id: "drawer.top" });
  });

  it("jumps between sections, steps the issue trail and searches in the drawer and the zone", () => {
    for (const context of ["drawer", "zone"] as const) {
      expect(run(["}"], context)[0]).toMatchObject({ id: "drawer.sectionNext" });
      expect(run(["{"], context)[0]).toMatchObject({ id: "drawer.sectionPrev" });
      expect(run(["H"], context)[0]).toMatchObject({ id: "drawer.back" });
      expect(run(["L"], context)[0]).toMatchObject({ id: "drawer.forward" });
      expect(run(["/"], context)[0]).toMatchObject({ id: "drawer.search" });
      expect(run(["n"], context)[0]).toMatchObject({ id: "find.next" });
      expect(run(["N"], context)[0]).toMatchObject({ id: "find.prev" });
    }
    expect(run(["/"], "list")[0]).toMatchObject({ id: "search.focus" });
    expect(run(["/"], "panel")[0]).toMatchObject({ id: "search.focus" });
    expect(run(["H"], "list")).toEqual([{ kind: "none" }]);
    expect(run(["}"], "list")).toEqual([{ kind: "none" }]);
  });

  it("keeps the issue-stepping keys out of the zone and the editor keys in it", () => {
    expect(run(["j"], "zone")[0]).not.toMatchObject({ id: "move.down" });
    expect(run(["a"], "zone")[0]).toMatchObject({ id: "edit.assignees" });
    expect(run(["v"], "zone")[0]).toMatchObject({ id: "standup.toggle" });
  });
});

describe("bindings", () => {
  it("has no key sequence that is both complete and the start of a longer one in a context", () => {
    for (const context of ["list", "drawer", "zone", "panel"] as const) {
      const sequences = BINDINGS.filter((b) => inContext(b.when, context)).flatMap(
        (b) => b.keys,
      );
      for (const a of sequences) {
        for (const b of sequences) {
          if (a !== b && a.length < b.length) expect(a.every((key, i) => b[i] === key)).toBe(false);
        }
      }
    }
  });

  it("has no two commands on one key sequence in a context", () => {
    for (const context of ["list", "drawer", "zone", "panel"] as const) {
      const seen = new Map<string, string>();
      for (const binding of BINDINGS) {
        if (!inContext(binding.when, context)) continue;
        for (const sequence of binding.keys) {
          const key = sequence.join(" ");
          expect(seen.get(key) ?? binding.id).toBe(binding.id);
          seen.set(key, binding.id);
        }
      }
    }
  });

  it("lists the keys after g for the which-key hint", () => {
    const next = continuations(["g"], "list").map((item) => item.next);
    expect(next.sort()).toEqual(["b", "c", "d", "g", "i", "m", "s", "t", "x"]);
    expect(continuations(["g"], "drawer").map((item) => item.next).sort()).toEqual(["b", "c", "d", "g", "i", "m", "s", "t", "x"]);
  });

  it("matches the resize keys by their key value, with or without Shift and on AltGr layouts", () => {
    const press = (init: Partial<KeyEventLike>): string | null =>
      eventToken({ key: "", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...init });
    // US: Shift+, types "<"; German: "<" is its own key and Shift+"<" types ">".
    expect(press({ key: "<", shiftKey: true })).toBe("<");
    expect(press({ key: "<" })).toBe("<");
    expect(press({ key: ">", shiftKey: true })).toBe(">");
    expect(press({ key: "=" })).toBe("=");
    // Windows reports AltGr as Ctrl+Alt.
    expect(press({ key: ">", ctrlKey: true, altKey: true })).toBe(">");
  });

  it("lists the drawer scroll and resize keys in the cheat sheet", () => {
    expect(cheatSheetRows("Move").find((row) => row.label === "Scroll the issue to the top")?.sequences).toEqual([["g", "g"]]);
    const issue = cheatSheetRows("Issue");
    expect(issue.find((row) => row.label === "Narrower drawer")?.sequences).toEqual([["<"]]);
    expect(issue.find((row) => row.label === "Wider drawer")?.sequences).toEqual([[">"]]);
    expect(issue.find((row) => row.label === "Default drawer width")?.sequences).toEqual([["="]]);
  });

  it("groups the cheat sheet and joins alternatives into one row", () => {
    const move = cheatSheetRows("Move");
    expect(move.find((row) => row.label === "Next item")?.sequences).toEqual([["j"], ["↓"]]);
    expect(move.find((row) => row.label === "Half a page down")?.sequences).toEqual([
      ["Ctrl+d"],
      ["PgDn"],
    ]);
    expect(move.some((row) => row.label.includes("5G"))).toBe(false);
    expect(move.find((row) => row.label === "Last item")?.sequences).toEqual([["G"]]);
    const panels = cheatSheetRows("Panels");
    expect(panels.find((row) => row.label === "Releases panel")?.sequences).toEqual([["1"]]);
    expect(panels.find((row) => row.label === "Back to the issue list")?.sequences).toEqual([["0"]]);
    expect(panels.find((row) => row.label === "Toggle the item's filter")?.sequences).toEqual([["Space"]]);
    expect(cheatSheetRows("Drawer").find((row) => row.label === "Enter the activity")?.sequences).toEqual([["5"]]);
    expect(cheatSheetRows("Views").some((row) => row.label === "Keyboard shortcuts")).toBe(true);
  });
});

describe("shortcuts preference", () => {
  it("is on unless stored as off", () => {
    expect(parseShortcutsPreference(null)).toBe(true);
    expect(parseShortcutsPreference("on")).toBe(true);
    expect(parseShortcutsPreference("off")).toBe(false);
    expect(parseShortcutsPreference("garbage")).toBe(true);
  });
});
