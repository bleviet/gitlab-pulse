import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownField, MarkdownHelpContext, markdownHelpUrl } from "../../components/IssueEditors";
import type { GitLabUser } from "../types";

const boldRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock("lucide-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react")>();
  return {
    ...actual,
    Bold: (props: Record<string, unknown>) => {
      boldRenders.count++;
      return <actual.Bold {...props} />;
    },
  };
});

vi.mock("../api", () => ({
  fetchGroupEpics: vi.fn().mockResolvedValue({ available: true, epics: [] }),
  fetchProjectMergeRequests: vi.fn().mockResolvedValue([]),
  fetchProjectMembers: vi.fn().mockResolvedValue([]),
  fetchProjectMilestones: vi.fn().mockResolvedValue([]),
  fetchProjectLabels: vi.fn().mockResolvedValue([]),
  previewIssueMarkdown: vi.fn().mockResolvedValue({ html: "<p>preview</p>" }),
}));

function Harness({ initial = "" }) {
  const [value, setValue] = useState(initial);
  return (
    <MarkdownField
      label="Comment"
      placeholder="Write"
      rows={3}
      className="issue-drawer-input"
      value={value}
      onChange={setValue}
      projectId={3}
      issues={[]}
      renderPreview={(html) => <div>{html}</div>}
    />
  );
}

function textbox(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
}

function select(el: HTMLTextAreaElement, start: number, end = start) {
  el.setSelectionRange(start, end);
}

const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  boldRenders.count = 0;
});

afterEach(() => {
  Reflect.deleteProperty(document, "execCommand");
});

describe("MarkdownToolbar", () => {
  it("is a labelled toolbar of labelled buttons with a shortcut in the title", () => {
    render(<Harness />);

    const toolbar = screen.getByRole("toolbar", { name: "Comment formatting" });
    const names = within(toolbar)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Text style",
      "Bold",
      "Italic",
      "Strikethrough",
      "Quote",
      "Code",
      "Link",
      "Bulleted list",
      "Numbered list",
      "Task list",
      "Table",
      "Quick action",
      "More formatting",
    ]);
    expect(button("Bold")).toHaveAttribute("title", expect.stringMatching(/^Bold \((Ctrl|Cmd)\+B\)$/));
    expect(button("Strikethrough")).toHaveAttribute("title", expect.stringMatching(/\+Shift\+X\)$/));
  });

  it("has one tab stop and moves it with the arrow keys", () => {
    render(<Harness />);
    const toolbar = screen.getByRole("toolbar");
    const items = within(toolbar).getAllByRole("button");

    expect(items.filter((b) => b.tabIndex === 0)).toEqual([items[0]]);

    items[0]?.focus();
    fireEvent.keyDown(items[0] as HTMLElement, { key: "ArrowRight" });
    expect(button("Bold")).toHaveFocus();
    expect(button("Bold").tabIndex).toBe(0);
    expect(items[0]?.tabIndex).toBe(-1);

    fireEvent.keyDown(button("Bold"), { key: "ArrowLeft" });
    expect(button("Text style")).toHaveFocus();
    fireEvent.keyDown(button("Text style"), { key: "ArrowLeft" });
    expect(button("More formatting")).toHaveFocus();
    fireEvent.keyDown(button("More formatting"), { key: "Home" });
    expect(button("Text style")).toHaveFocus();
    fireEvent.keyDown(button("Text style"), { key: "End" });
    expect(button("More formatting")).toHaveFocus();
  });

  it("applies a button to the selection and keeps the draft in sync", () => {
    render(<Harness initial="make this bold" />);
    const el = textbox();
    select(el, 5, 9);

    fireEvent.click(button("Bold"));

    expect(el.value).toBe("make **this** bold");
    expect(el.selectionStart).toBe(7);
    expect(el.selectionEnd).toBe(11);
    expect(el).toHaveFocus();
  });

  it("uses the browser's insertText so the edit stays undoable, replacing only the changed range of the text", () => {
    render(<Harness initial="make this bold" />);
    const el = textbox();
    select(el, 5, 9);
    const calls: { range: [number, number]; text: string }[] = [];
    Object.assign(document, {
      execCommand: vi.fn((command: string, _ui: boolean, text: string) => {
        calls.push({ range: [el.selectionStart, el.selectionEnd], text });
        expect(command).toBe("insertText");
        return false;
      }),
    });

    fireEvent.click(button("Bold"));

    expect(calls).toEqual([{ range: [5, 9], text: "**this**" }]);
    expect(el.value).toBe("make **this** bold");
  });

  it("opens the text style menu, sets a heading, and closes on Escape", () => {
    render(<Harness initial="Title" />);
    const el = textbox();
    select(el, 5);

    fireEvent.click(button("Text style"));
    const menu = screen.getByRole("menu", { name: "Text style" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Normal text",
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Heading 4",
    ]);
    expect(within(menu).getByRole("menuitem", { name: "Normal text" })).toHaveFocus();

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(within(menu).getByRole("menuitem", { name: "Heading 1" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button("Text style")).toHaveFocus();

    fireEvent.click(button("Text style"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Heading 2" }));
    expect(el.value).toBe("## Title");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("offers a horizontal rule, a collapsible section and a Mermaid diagram in the more menu", () => {
    render(<Harness initial="intro" />);
    textbox().setSelectionRange(5, 5);

    fireEvent.click(button("More formatting"));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Horizontal rule",
      "Collapsible section",
      "Mermaid diagram",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mermaid diagram" }));

    expect(textbox().value).toBe("intro\n\n```mermaid\n\n```\n");
  });

  it("inserts a / at a line start and opens the quick action list", async () => {
    render(<Harness />);

    fireEvent.click(button("Quick action"));

    expect(textbox().value).toBe("/");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /\/assign/ })).toBeInTheDocument();
  });

  it("is disabled while the preview is shown", () => {
    render(<Harness initial="x" />);

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    for (const b of within(screen.getByRole("toolbar")).getAllByRole("button")) expect(b).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(button("Bold")).toBeEnabled();
  });

  it("does not re-render while typing", () => {
    render(<Harness />);
    const rendered = boldRenders.count;
    expect(rendered).toBeGreaterThan(0);

    for (const text of ["a", "ab", "abc", "abcd"]) fireEvent.change(textbox(), { target: { value: text } });

    expect(textbox().value).toBe("abcd");
    expect(boldRenders.count).toBe(rendered);
  });

  it("re-renders only when the field switches between Edit and Preview", () => {
    render(<Harness />);
    const rendered = boldRenders.count;

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    expect(boldRenders.count).toBe(rendered + 1);
  });
});

const user = (username: string, webUrl: string | null): GitLabUser => ({
  name: username,
  username,
  avatar_url: null,
  web_url: webUrl,
});

describe("Markdown supported footer", () => {
  it("links to the help of the GitLab instance, relative root included", () => {
    render(
      <MarkdownHelpContext.Provider value="https://example.com/gitlab/help/user/markdown">
        <Harness />
      </MarkdownHelpContext.Provider>,
    );

    const link = screen.getByRole("link", { name: "Markdown supported" });
    expect(link).toHaveAttribute("href", "https://example.com/gitlab/help/user/markdown");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("falls back to the public documentation", () => {
    render(<Harness />);

    expect(screen.getByRole("link", { name: "Markdown supported" })).toHaveAttribute(
      "href",
      "https://docs.gitlab.com/ee/user/markdown.html",
    );
  });

  it("is not shown in the preview", () => {
    render(<Harness />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    });

    expect(screen.queryByRole("link", { name: "Markdown supported" })).not.toBeInTheDocument();
  });
});

describe("markdownHelpUrl", () => {
  it("takes the instance's base URL from the first user's web URL", () => {
    expect(markdownHelpUrl([null, user("ann", null), user("bob", "https://gitlab.example.com/bob")])).toBe(
      "https://gitlab.example.com/help/user/markdown",
    );
    expect(markdownHelpUrl([user("bob", "https://example.com/gitlab/bob")])).toBe(
      "https://example.com/gitlab/help/user/markdown",
    );
  });

  it("falls back to the public documentation without a usable user URL", () => {
    const docs = "https://docs.gitlab.com/ee/user/markdown.html";
    expect(markdownHelpUrl([])).toBe(docs);
    expect(markdownHelpUrl([user("bob", "https://gitlab.example.com/other")])).toBe(docs);
    expect(markdownHelpUrl([user("bob", "javascript:/bob")])).toBe(docs);
  });
});
