import { describe, expect, it } from "vitest";
import {
  codeBlock,
  continueList,
  format,
  indent,
  insertBlock,
  insertLink,
  insertSlash,
  insertTable,
  pasteUrl,
  toggleLinePrefix,
  toggleWrap,
  type EditState,
} from "../markdownEdit";

/** `«` and `»` mark the selection, `|` the caret of an empty selection. */
function at(marked: string): EditState {
  const open = marked.indexOf("«");
  if (open !== -1) {
    const text = marked.replace("«", "").replace("»", "");
    return { text, selectionStart: open, selectionEnd: marked.indexOf("»") - 1 };
  }
  const caret = marked.indexOf("|");
  return { text: marked.replace("|", ""), selectionStart: caret, selectionEnd: caret };
}

function show(state: EditState | null): string {
  if (state === null) return "null";
  const { text, selectionStart: start, selectionEnd: end } = state;
  if (start === end) return `${text.slice(0, start)}|${text.slice(start)}`;
  return `${text.slice(0, start)}«${text.slice(start, end)}»${text.slice(end)}`;
}

describe("toggleWrap", () => {
  it("wraps the selection and keeps it selected", () => {
    expect(show(toggleWrap(at("a «b» c"), "**"))).toBe("a **«b»** c");
    expect(show(toggleWrap(at("a «b» c"), "_"))).toBe("a _«b»_ c");
    expect(show(toggleWrap(at("a «b» c"), "~~"))).toBe("a ~~«b»~~ c");
    expect(show(toggleWrap(at("a «b» c"), "`"))).toBe("a `«b»` c");
  });

  it("inserts a pair with the caret between when nothing is selected", () => {
    expect(show(toggleWrap(at("a |b"), "**"))).toBe("a **|**b");
  });

  it("unwraps a selection that includes the markers", () => {
    expect(show(toggleWrap(at("a «**b**» c"), "**"))).toBe("a «b» c");
  });

  it("unwraps a selection whose markers are just outside it", () => {
    expect(show(toggleWrap(at("a **«b»** c"), "**"))).toBe("a «b» c");
  });

  it("removes an empty pair around the caret", () => {
    expect(show(toggleWrap(at("a **|** c"), "**"))).toBe("a | c");
  });

  it("keeps whitespace at the ends of the selection outside the markers", () => {
    expect(show(toggleWrap(at("a« b »c"), "**"))).toBe("a **«b»** c");
  });

  it("does not take markers that belong to a word or to a longer run for a pair around the selection", () => {
    expect(show(toggleWrap(at("foo_«bar»_baz"), "_"))).toBe("foo__«bar»__baz");
    expect(show(toggleWrap(at("__«x»__"), "_"))).toBe("___«x»___");
    expect(show(toggleWrap(at("~~~«x»~~~"), "~~"))).toBe("~~~~~«x»~~~~~");
    expect(show(toggleWrap(at("***«x»***"), "**"))).toBe("*****«x»*****");
  });

  it("unwraps markers that stand beside punctuation, whitespace or the text edges", () => {
    expect(show(toggleWrap(at("(**«b»**)"), "**"))).toBe("(«b»)");
    expect(show(toggleWrap(at("_«a»_"), "_"))).toBe("«a»");
    expect(show(toggleWrap(at("x\n~~«a»~~\ny"), "~~"))).toBe("x\n«a»\ny");
  });

  it("wraps a selection over several lines as one", () => {
    expect(show(toggleWrap(at("«a\nb»"), "_"))).toBe("_«a\nb»_");
  });
});

describe("toggleLinePrefix", () => {
  it("prefixes the caret line and keeps the caret after the prefix", () => {
    expect(show(toggleLinePrefix(at("one\ntw|o"), "> "))).toBe("one\n> tw|o");
    expect(show(toggleLinePrefix(at("|one"), "- "))).toBe("- |one");
  });

  it("prefixes every touched line, and not the line after a selection ending at a line break", () => {
    expect(show(toggleLinePrefix(at("«a\nb\n»c"), "- "))).toBe("- «a\n- b\n»c");
    expect(show(toggleLinePrefix(at("a«\nb»\nc"), "> "))).toBe("> a«\n> b»\nc");
  });

  it("numbers consecutively and skips blank lines in a multi-line selection", () => {
    expect(show(toggleLinePrefix(at("«a\nb\n\nc»"), "1. "))).toBe("1. «a\n2. b\n\n3. c»");
  });

  it("removes the prefix when every line has it", () => {
    expect(show(toggleLinePrefix(at("«- a\n- b»"), "- "))).toBe("«a\nb»");
    expect(show(toggleLinePrefix(at("«1. a\n2. b»"), "1. "))).toBe("«a\nb»");
    expect(show(toggleLinePrefix(at("> a|"), "> "))).toBe("a|");
    expect(show(toggleLinePrefix(at("- [x] a|"), "- [ ] "))).toBe("a|");
  });

  it("adds the prefix to the lines missing it when only some have it", () => {
    expect(show(toggleLinePrefix(at("«- a\nb»"), "- "))).toBe("- «a\n- b»");
  });

  it("replaces another list marker and keeps the indentation", () => {
    expect(show(toggleLinePrefix(at("  - a|"), "1. "))).toBe("  1. a|");
    expect(show(toggleLinePrefix(at("1. a|"), "- [ ] "))).toBe("- [ ] a|");
    expect(show(toggleLinePrefix(at("- [x] a|"), "- "))).toBe("- a|");
  });

  it("gives blank lines inside a multi-line quote a bare >", () => {
    expect(show(toggleLinePrefix(at("«a\n\nb»"), "> "))).toBe("> «a\n>\n> b»");
    expect(show(toggleLinePrefix(at("«> a\n>\n> b»"), "> "))).toBe("«a\n\nb»");
  });

  it("sets a heading level, replacing the one there", () => {
    expect(show(toggleLinePrefix(at("title|"), "## "))).toBe("## title|");
    expect(show(toggleLinePrefix(at("# title|"), "### "))).toBe("### title|");
    expect(show(toggleLinePrefix(at("### title|"), "### "))).toBe("title|");
  });

  it("removes a heading for an empty prefix and leaves other lines alone", () => {
    expect(show(toggleLinePrefix(at("«## a\nb»"), ""))).toBe("«a\nb»");
    const plain = at("plain|");
    expect(toggleLinePrefix(plain, "")).toEqual(plain);
  });

  it("adds a marker to an empty line", () => {
    expect(show(toggleLinePrefix(at("|"), "- [ ] "))).toBe("- [ ] |");
  });
});

describe("codeBlock", () => {
  it("uses inline code for a selection inside one line or no selection", () => {
    expect(show(codeBlock(at("a «b» c")))).toBe("a `«b»` c");
    expect(show(codeBlock(at("a |")))).toBe("a `|`");
    expect(show(codeBlock(at("a `«b»` c")))).toBe("a «b» c");
  });

  it("fences a selection over several lines", () => {
    expect(show(codeBlock(at("«a\nb»")))).toBe("```\n«a\nb»\n```");
    expect(show(codeBlock(at("x\n«a\nb\n»y")))).toBe("x\n```\n«a\nb»\n```\ny");
  });

  it("starts the fence on its own line", () => {
    expect(show(codeBlock(at("x «a\nb» y")))).toBe("x \n```\n«a\nb»\n```\n y");
  });
});

describe("insertLink", () => {
  it("makes the selection the text and selects the url", () => {
    expect(show(insertLink(at("see «docs» now")))).toBe("see [docs](«url») now");
  });

  it("puts the caret in the brackets when nothing is selected", () => {
    expect(show(insertLink(at("see |")))).toBe("see [|](url)");
  });

  it("uses a selected URL as the target with the caret in the text", () => {
    expect(show(insertLink(at("see «https://x.test/a?b=1» now")))).toBe("see [|](https://x.test/a?b=1) now");
  });
});

describe("insertTable", () => {
  it("inserts a 3x3 table on its own lines and selects the first header", () => {
    const result = insertTable(at("intro\n|"));
    expect(result.text).toBe(
      [
        "intro",
        "",
        "| Header | Header | Header |",
        "| ------ | ------ | ------ |",
        "| Cell   | Cell   | Cell   |",
        "| Cell   | Cell   | Cell   |",
        "",
      ].join("\n"),
    );
    expect(result.text.slice(result.selectionStart, result.selectionEnd)).toBe("Header");
  });

  it("separates it from text on both sides", () => {
    const result = insertTable(at("a|b"));
    expect(result.text.startsWith("a\n\n| Header")).toBe(true);
    expect(result.text.endsWith("|\n\nb")).toBe(true);
  });
});

describe("insertBlock", () => {
  it("inserts a horizontal rule apart from the paragraph before it", () => {
    expect(show(insertBlock(at("text|"), "rule"))).toBe("text\n\n---|\n");
  });

  it("inserts a collapsible section with the caret on its blank line", () => {
    const result = insertBlock(at("|"), "details");
    expect(result.text).toBe("<details><summary>Click to expand</summary>\n\n</details>\n");
    expect(result.selectionStart).toBe("<details><summary>Click to expand</summary>\n".length);
  });

  it("puts a selection inside the collapsible section", () => {
    const result = insertBlock(at("«hidden»"), "details");
    expect(result.text).toBe("<details><summary>Click to expand</summary>\n\nhidden\n\n</details>\n");
    expect(result.text.slice(result.selectionStart, result.selectionEnd)).toBe("hidden");
  });

  it("inserts a mermaid fence with the caret inside", () => {
    expect(show(insertBlock(at("|"), "mermaid"))).toBe("```mermaid\n|\n```\n");
    expect(show(insertBlock(at("«A-->B»"), "mermaid"))).toBe("```mermaid\n«A-->B»\n```\n");
  });
});

describe("insertSlash", () => {
  it("inserts at the caret when it is at a line start", () => {
    expect(show(insertSlash(at("a\n|")))).toBe("a\n/|");
    expect(show(insertSlash(at("|")))).toBe("/|");
  });

  it("starts a new line after the current one otherwise", () => {
    expect(show(insertSlash(at("some| text\nnext")))).toBe("some text\n/|\nnext");
  });

  it("does not put the slash in front of the text of a line, even with the caret at its start", () => {
    expect(show(insertSlash(at("|label ~bug")))).toBe("label ~bug\n/|");
    expect(show(insertSlash(at("a\n|label ~bug\nb")))).toBe("a\nlabel ~bug\n/|\nb");
  });
});

describe("continueList", () => {
  it("repeats a bullet, keeping the marker character and indentation", () => {
    expect(show(continueList(at("- a|")))).toBe("- a\n- |");
    expect(show(continueList(at("  * a|")))).toBe("  * a\n  * |");
  });

  it("counts up a numbered list", () => {
    expect(show(continueList(at("9. a|")))).toBe("9. a\n10. |");
  });

  it("starts an unchecked task after a task of either state", () => {
    expect(show(continueList(at("- [ ] a|")))).toBe("- [ ] a\n- [ ] |");
    expect(show(continueList(at("- [x] a|")))).toBe("- [x] a\n- [ ] |");
  });

  it("continues a quote", () => {
    expect(show(continueList(at("> a|")))).toBe("> a\n> |");
  });

  it("splits the line at the caret", () => {
    expect(show(continueList(at("- ab|cd")))).toBe("- ab\n- |cd");
  });

  it("ends the list on an empty item", () => {
    expect(show(continueList(at("- a\n- |")))).toBe("- a\n|");
    expect(show(continueList(at("1. a\n2. |")))).toBe("1. a\n|");
    expect(show(continueList(at("- [ ] |")))).toBe("|");
    expect(show(continueList(at("> |")))).toBe("|");
  });

  it("does not continue inside a fenced code block, but does after it is closed", () => {
    expect(continueList(at("```\n- a|"))).toBeNull();
    expect(continueList(at("~~~\n1. a|"))).toBeNull();
    expect(show(continueList(at("```\ncode\n```\n- a|")))).toBe("```\ncode\n```\n- a\n- |");
  });

  it("does not take a thematic break for a list item", () => {
    for (const rule of ["- - -", "* * *", "***", "___", "-----"]) {
      expect(continueList(at(`${rule}|`))).toBeNull();
    }
  });

  it("is not applicable outside a list, with a selection, or with the caret inside the marker", () => {
    expect(continueList(at("plain|"))).toBeNull();
    expect(continueList(at("---|"))).toBeNull();
    expect(continueList(at("- «a»"))).toBeNull();
    expect(continueList(at("-| a"))).toBeNull();
    expect(continueList(at("|- a"))).toBeNull();
  });
});

describe("indent", () => {
  it("nests an item under the one above, by its content column", () => {
    expect(show(indent(at("- a\n- b|"), false))).toBe("- a\n  - b|");
    expect(show(indent(at("1. a\n- b|"), false))).toBe("1. a\n   - b|");
  });

  it("moves every touched item", () => {
    expect(show(indent(at("- a\n«- b\n- c»"), false))).toBe("- a\n  «- b\n  - c»");
  });

  it("outdents to the parent's level", () => {
    expect(show(indent(at("- a\n  - b|"), true))).toBe("- a\n- b|");
    expect(show(indent(at("1. a\n   - b|"), true))).toBe("1. a\n- b|");
    expect(show(indent(at("- a\n    - b|"), true))).toBe("- a\n- b|");
  });

  it("is not applicable off a list, for the first item, or for a top-level item on Shift+Tab", () => {
    expect(indent(at("plain|"), false)).toBeNull();
    expect(indent(at("plain|"), true)).toBeNull();
    expect(indent(at("- a|"), false)).toBeNull();
    expect(indent(at("text\n- a|"), false)).toBeNull();
    expect(indent(at("- a\n- b|"), true)).toBeNull();
    expect(indent(at("«- a\nplain»"), false)).toBeNull();
  });

  it("does not nest deeper than one level below the item above", () => {
    expect(indent(at("- a\n  - b|"), false)).toBeNull();
  });
});

describe("pasteUrl", () => {
  it("turns the selection into a link to the pasted URL", () => {
    expect(show(pasteUrl(at("see «docs» now"), "https://x.test/a"))).toBe("see [docs](https://x.test/a)| now");
    expect(show(pasteUrl(at("«a»"), " http://x.test \n"))).toBe("[a](http://x.test)|");
  });

  it("is not applicable without a selection or for other text", () => {
    expect(pasteUrl(at("a|"), "https://x.test")).toBeNull();
    expect(pasteUrl(at("«a»"), "just text")).toBeNull();
    expect(pasteUrl(at("«a»"), "https://x.test and more")).toBeNull();
    expect(pasteUrl(at("«a»"), "ftp://x.test")).toBeNull();
    expect(pasteUrl(at("«a\nb»"), "https://x.test")).toBeNull();
  });
});

describe("format", () => {
  it("maps actions to helpers", () => {
    expect(show(format(at("«a»"), "bold"))).toBe("**«a»**");
    expect(show(format(at("«a»"), "italic"))).toBe("_«a»_");
    expect(show(format(at("«a»"), "strike"))).toBe("~~«a»~~");
    expect(show(format(at("a|"), "heading2"))).toBe("## a|");
    expect(show(format(at("## a|"), "normal"))).toBe("a|");
    expect(show(format(at("a|"), "task"))).toBe("- [ ] a|");
  });
});
