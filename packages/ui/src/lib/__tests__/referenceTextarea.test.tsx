import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IssueSearchInput } from "../../components/IssueSearchInput";
import { ReferenceTextarea } from "../../components/ReferenceTextarea";
import {
  fetchGroupEpics,
  fetchProjectLabels,
  fetchProjectMembers,
  fetchProjectMergeRequests,
  fetchProjectMilestones,
} from "../api";
import type { IssueItem, IssueMember } from "../types";

vi.mock("../api", () => ({
  fetchGroupEpics: vi.fn(),
  fetchProjectMergeRequests: vi.fn(),
  fetchProjectMembers: vi.fn(),
  fetchProjectMilestones: vi.fn(),
  fetchProjectLabels: vi.fn(),
}));

const MARK: IssueMember = { id: 1, name: "Mark Twain", username: "mark", avatar_url: null, web_url: null };

function makeIssue(id: number, iid: number, projectId: number, title: string): IssueItem {
  return { id, iid, project_id: projectId, title } as unknown as IssueItem;
}

interface HarnessProps {
  projectId?: number;
  issues?: IssueItem[];
  onSubmitShortcut?: () => void;
  onParentKeyDown?: () => void;
}

function Harness({ projectId = 3, issues = [], onSubmitShortcut, onParentKeyDown }: HarnessProps) {
  const [value, setValue] = useState("");
  return (
    <div onKeyDown={onParentKeyDown}>
      <ReferenceTextarea
        aria-label="Comment"
        value={value}
        onChange={setValue}
        projectId={projectId}
        issues={issues}
        onSubmitShortcut={onSubmitShortcut}
      />
    </div>
  );
}

function type(text: string): HTMLTextAreaElement {
  const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  fireEvent.change(textarea, { target: { value: text } });
  return textarea;
}

beforeEach(() => {
  vi.mocked(fetchProjectMembers).mockReset().mockResolvedValue([]);
  vi.mocked(fetchProjectMergeRequests).mockReset().mockResolvedValue([]);
  vi.mocked(fetchGroupEpics).mockReset().mockResolvedValue({ available: true, epics: [] });
  vi.mocked(fetchProjectMilestones).mockReset().mockResolvedValue([]);
  vi.mocked(fetchProjectLabels).mockReset().mockResolvedValue([]);
});

describe("ReferenceTextarea", () => {
  it("suggests members for @ and inserts the highlighted one on Enter", async () => {
    vi.mocked(fetchProjectMembers).mockResolvedValue([MARK]);
    render(<Harness />);

    const textarea = type("hi @ma");

    expect(await screen.findByRole("option", { name: /Mark Twain/ })).toHaveAttribute("aria-selected", "true");
    expect(fetchProjectMembers).toHaveBeenCalledWith(3, "ma");
    expect(textarea).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("hi @mark ");
    expect(textarea.selectionStart).toBe("hi @mark ".length);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("ignores a stale @ response that resolves after a newer one", async () => {
    let resolveFirst: (members: IssueMember[]) => void = () => {};
    vi.mocked(fetchProjectMembers).mockImplementation((_, query) =>
      query === "m"
        ? new Promise<IssueMember[]>((resolve) => {
            resolveFirst = resolve;
          })
        : Promise.resolve([MARK]),
    );
    render(<Harness />);

    type("@m");
    await waitFor(() => expect(fetchProjectMembers).toHaveBeenCalledTimes(1));
    type("@ma");
    expect(await screen.findByRole("option", { name: /Mark Twain/ })).toBeInTheDocument();

    resolveFirst([{ ...MARK, id: 2, name: "Mallory", username: "mallory" }]);
    await Promise.resolve();

    expect(screen.queryByRole("option", { name: /Mallory/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Mark Twain/ })).toBeInTheDocument();
  });

  it("does not show members of an earlier query while the new one loads", async () => {
    vi.mocked(fetchProjectMembers).mockResolvedValue([MARK]);
    render(<Harness />);

    type("@ma");
    await screen.findByRole("option", { name: /Mark Twain/ });
    type("@mar");

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("ignores keys while an IME composition is active", async () => {
    vi.mocked(fetchProjectMembers).mockResolvedValue([MARK]);
    render(<Harness />);
    const textarea = type("@ma");
    await screen.findByRole("listbox");

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });

    expect(textarea.value).toBe("@ma");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("opens the list above the field when there is no room below it", async () => {
    render(<Harness issues={[makeIssue(1, 1, 3, "First")]} />);
    const textarea = screen.getByRole("textbox", { name: "Comment" });
    vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue({
      top: window.innerHeight - 120,
      bottom: window.innerHeight - 20,
    } as DOMRect);

    type("#");

    expect(await screen.findByRole("listbox")).toHaveClass("reference-suggest--above");
  });

  it("opens the list below the field when there is room", async () => {
    render(<Harness issues={[makeIssue(1, 1, 3, "First")]} />);

    type("#");

    expect(await screen.findByRole("listbox")).not.toHaveClass("reference-suggest--above");
  });

  it("suggests only issues of the same project for #, by iid prefix or title", async () => {
    render(
      <Harness
        issues={[
          makeIssue(1, 12, 3, "Login fails"),
          makeIssue(2, 13, 4, "Other project"),
          makeIssue(3, 40, 3, "Fix 12 things"),
          makeIssue(4, 50, 3, "Unrelated"),
        ]}
      />,
    );

    const textarea = type("#12");

    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["#12Login fails", "#40Fix 12 things"]);

    fireEvent.mouseDown(options[1] as HTMLElement);
    expect(textarea.value).toBe("#40 ");
  });

  it("suggests quick actions for / at the start of a line and inserts /name with a space", () => {
    render(<Harness />);

    const textarea = type("Done\n/clo");

    expect(screen.getByRole("option", { name: /\/close/ })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("Done\n/close ");
  });

  it("does not suggest quick actions for a / inside a line", () => {
    render(<Harness />);

    type("see /cl");

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("limits the list to eight suggestions", async () => {
    const issues = Array.from({ length: 12 }, (_, i) => makeIssue(i + 1, i + 1, 3, `Issue ${i + 1}`));
    render(<Harness issues={issues} />);

    type("#");

    expect(await screen.findAllByRole("option")).toHaveLength(8);
  });

  it("quotes a label name that contains a space", async () => {
    vi.mocked(fetchProjectLabels).mockResolvedValue([
      { name: "bug", color: "#d9534f", text_color: "#ffffff" },
      { name: "needs review", color: "#428bca", text_color: "#ffffff" },
    ]);
    render(<Harness />);

    const textarea = type("~rev");

    await screen.findByRole("option", { name: /needs review/ });
    expect(screen.queryByRole("option", { name: /bug/ })).not.toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: "Tab" });

    expect(textarea.value).toBe('~"needs review" ');
    expect(textarea.selectionStart).toBe('~"needs review" '.length);
    expect(fetchProjectLabels).toHaveBeenCalledTimes(1);
  });

  it("lists active milestones before closed ones and quotes titles with spaces", async () => {
    vi.mocked(fetchProjectMilestones).mockResolvedValue([
      { id: 1, title: "Old 1.0", state: "closed", due_date: null, from_group: false },
      { id: 2, title: "Next 2.0", state: "active", due_date: null, from_group: false },
    ]);
    render(<Harness />);

    const textarea = type("%");

    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveTextContent("Next 2.0");
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe('%"Old 1.0" ');
  });

  it("suggests open merge requests after ! and inserts the iid, marking a draft", async () => {
    vi.mocked(fetchProjectMergeRequests).mockResolvedValue([
      { iid: 16, title: "Add dark mode toggle", draft: false },
      { iid: 15, title: "harden the session store", draft: true },
      { iid: 14, title: "Draft: already marked", draft: true },
    ]);
    render(<Harness />);

    const textarea = type("see !da");

    const options = await screen.findAllByRole("option");
    expect(fetchProjectMergeRequests).toHaveBeenCalledWith(3, "da");
    expect(options.map((o) => o.textContent)).toEqual([
      "!16Add dark mode toggle",
      "!15Draft: harden the session store",
      "!14Draft: already marked",
    ]);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("see !15 ");
    expect(textarea.selectionStart).toBe("see !15 ".length);
  });

  it("asks for the merge requests of a number once the typing pauses, and ignores a stale answer", async () => {
    vi.mocked(fetchProjectMergeRequests).mockImplementation(async (_, query) =>
      query === "1" ? [{ iid: 1, title: "old answer", draft: false }] : [{ iid: 12, title: "new answer", draft: false }],
    );
    render(<Harness />);

    type("!1");
    type("!12");

    await screen.findByRole("option", { name: /new answer/ });
    expect(fetchProjectMergeRequests).toHaveBeenCalledTimes(1);
    expect(fetchProjectMergeRequests).toHaveBeenCalledWith(3, "12");
  });

  it("suggests the open epics of the group after & and inserts the iid", async () => {
    vi.mocked(fetchGroupEpics).mockResolvedValue({
      available: true,
      epics: [
        { iid: 1, title: "Checkout redesign" },
        { iid: 2, title: "Platform migration" },
      ],
    });
    render(<Harness projectId={31} />);

    const textarea = type("part of &pl");

    const options = await screen.findAllByRole("option");
    expect(fetchGroupEpics).toHaveBeenCalledWith(31, "pl");
    expect(options.map((o) => o.textContent)).toEqual(["&1Checkout redesign", "&2Platform migration"]);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Tab" });

    expect(textarea.value).toBe("part of &2 ");
  });

  it("stops asking for epics of a project that has none, but not for another project", async () => {
    vi.mocked(fetchGroupEpics).mockResolvedValue({ available: false, epics: [] });
    const first = render(<Harness projectId={41} />);

    type("&");
    await waitFor(() => expect(fetchGroupEpics).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    type("&x");
    type("&xy");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fetchGroupEpics).toHaveBeenCalledTimes(1);

    first.unmount();
    render(<Harness projectId={42} />);
    type("&");
    await waitFor(() => expect(fetchGroupEpics).toHaveBeenCalledTimes(2));
    expect(fetchGroupEpics).toHaveBeenLastCalledWith(42, "");
  });

  it("asks for epics again once a personal token is connected", async () => {
    vi.mocked(fetchGroupEpics).mockResolvedValue({ available: false, epics: [] });
    localStorage.removeItem("insights_gitlab_token");
    render(<Harness projectId={45} />);

    type("&");
    await waitFor(() => expect(fetchGroupEpics).toHaveBeenCalledTimes(1));
    type("&a");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fetchGroupEpics).toHaveBeenCalledTimes(1);

    localStorage.setItem("insights_gitlab_token", "glpat-me");
    vi.mocked(fetchGroupEpics).mockResolvedValue({ available: true, epics: [{ iid: 1, title: "Found" }] });
    type("&b");

    await screen.findByRole("option", { name: /Found/ });
    expect(fetchGroupEpics).toHaveBeenCalledTimes(2);
    localStorage.removeItem("insights_gitlab_token");
  });

  it("shows no list and keeps asking when the epic or merge request search fails", async () => {
    vi.mocked(fetchGroupEpics).mockRejectedValue(new Error("offline"));
    vi.mocked(fetchProjectMergeRequests).mockRejectedValue(new Error("offline"));
    render(<Harness projectId={43} />);

    type("&a");
    await waitFor(() => expect(fetchGroupEpics).toHaveBeenCalledTimes(1));
    type("!a");
    await waitFor(() => expect(fetchProjectMergeRequests).toHaveBeenCalledTimes(1));
    type("&b");
    await waitFor(() => expect(fetchGroupEpics).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("does not trigger on an ampersand or a bang inside a word or followed by a space", () => {
    render(<Harness projectId={44} />);

    type("a&b");
    type("Tom & ");
    type("wow!");

    expect(fetchGroupEpics).not.toHaveBeenCalled();
    expect(fetchProjectMergeRequests).not.toHaveBeenCalled();
  });

  it("closes the list on Escape without reaching a parent keydown handler", async () => {
    vi.mocked(fetchProjectMembers).mockResolvedValue([MARK]);
    const onParentKeyDown = vi.fn();
    render(<Harness onParentKeyDown={onParentKeyDown} />);

    const textarea = type("@ma");
    await screen.findByRole("listbox");

    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onParentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onParentKeyDown).toHaveBeenCalledTimes(1);
  });

  it("calls onSubmitShortcut on Ctrl+Enter and Cmd+Enter", () => {
    const onSubmitShortcut = vi.fn();
    render(<Harness onSubmitShortcut={onSubmitShortcut} />);
    const textarea = type("done");

    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });

    expect(onSubmitShortcut).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe("done");
  });

  it("does not open a list for an @ inside a word or when loading fails", async () => {
    vi.mocked(fetchProjectMembers).mockRejectedValue(new Error("offline"));
    render(<Harness />);

    type("user@ma");
    type("@ma");

    await waitFor(() => expect(fetchProjectMembers).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("ReferenceTextarea formatting keys", () => {
  function typeAt(text: string, caret = text.length): HTMLTextAreaElement {
    const textarea = type(text);
    textarea.setSelectionRange(caret, caret);
    return textarea;
  }

  it("applies the toolbar shortcuts with Ctrl or Cmd and prevents the browser's own", () => {
    render(<Harness />);
    const textarea = typeAt("word");
    textarea.setSelectionRange(0, 4);

    expect(fireEvent.keyDown(textarea, { key: "b", ctrlKey: true })).toBe(false);
    expect(textarea.value).toBe("**word**");

    textarea.setSelectionRange(2, 6);
    fireEvent.keyDown(textarea, { key: "I", metaKey: true });
    expect(textarea.value).toBe("**_word_**");

    textarea.setSelectionRange(3, 7);
    fireEvent.keyDown(textarea, { key: "k", ctrlKey: true });
    expect(textarea.value).toBe("**_[word](url)_**");
  });

  it.each([
    ["x", "KeyX", "~~word~~"],
    ["&", "Digit7", "1. word"],
    ["*", "Digit8", "- word"],
    ["(", "Digit9", "- [ ] word"],
  ])("applies Ctrl+Shift+%s", (key, code, expected) => {
    render(<Harness />);
    const textarea = typeAt("word");
    textarea.setSelectionRange(0, 4);

    fireEvent.keyDown(textarea, { key, code, ctrlKey: true, shiftKey: true });

    expect(textarea.value).toBe(expected);
  });

  it("leaves other Ctrl combinations to the browser", () => {
    render(<Harness />);
    const textarea = typeAt("word");

    expect(fireEvent.keyDown(textarea, { key: "z", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: "b", ctrlKey: true, altKey: true })).toBe(true);
    expect(textarea.value).toBe("word");
  });

  it("continues a list on Enter and ends it on an empty item", () => {
    render(<Harness />);
    const textarea = typeAt("- one");

    expect(fireEvent.keyDown(textarea, { key: "Enter" })).toBe(false);
    expect(textarea.value).toBe("- one\n- ");
    expect(textarea.selectionStart).toBe("- one\n- ".length);

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("- one\n");
  });

  it("keeps the default Enter outside a list and on Shift+Enter", () => {
    render(<Harness />);
    const textarea = typeAt("plain");
    expect(fireEvent.keyDown(textarea, { key: "Enter" })).toBe(true);

    const list = typeAt("- one");
    expect(fireEvent.keyDown(list, { key: "Enter", shiftKey: true })).toBe(true);
    expect(list.value).toBe("- one");
  });

  it("indents a list item on Tab and outdents it on Shift+Tab", () => {
    render(<Harness />);
    const textarea = typeAt("- a\n- b");

    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(false);
    expect(textarea.value).toBe("- a\n  - b");

    expect(fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true })).toBe(false);
    expect(textarea.value).toBe("- a\n- b");
  });

  it("does not trap Tab outside a list", () => {
    render(<Harness />);
    const textarea = typeAt("plain text");

    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true })).toBe(true);
    expect(textarea.value).toBe("plain text");
  });

  it("still inserts the highlighted suggestion on Enter and Tab inside a list item", async () => {
    vi.mocked(fetchProjectMembers).mockResolvedValue([MARK]);
    render(<Harness />);
    const textarea = typeAt("- hi @ma");
    await screen.findByRole("option", { name: /Mark Twain/ });

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("- hi @mark ");

    type("- a\n- b @ma");
    await screen.findByRole("option", { name: /Mark Twain/ });
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("- a\n- b @mark ");
  });

  it("still submits on Ctrl/Cmd+Enter inside a list item", () => {
    const onSubmitShortcut = vi.fn();
    render(<Harness onSubmitShortcut={onSubmitShortcut} />);
    const textarea = typeAt("- one");

    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });

    expect(onSubmitShortcut).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe("- one");
  });

  it("ignores the formatting keys while an IME composition is active", () => {
    render(<Harness />);
    const textarea = typeAt("- one");

    expect(fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: "b", ctrlKey: true, keyCode: 229 })).toBe(true);
    expect(textarea.value).toBe("- one");
  });

  it("turns a pasted URL over a selection into a link and pastes anything else as usual", () => {
    render(<Harness />);
    const textarea = typeAt("see docs");
    textarea.setSelectionRange(4, 8);

    const url = { clipboardData: { getData: () => "https://x.test/a" } };
    expect(fireEvent.paste(textarea, url)).toBe(false);
    expect(textarea.value).toBe("see [docs](https://x.test/a)");

    textarea.setSelectionRange(0, 3);
    expect(fireEvent.paste(textarea, { clipboardData: { getData: () => "plain" } })).toBe(true);
    textarea.setSelectionRange(8, 8);
    expect(fireEvent.paste(textarea, url)).toBe(true);
  });

  it("keeps Ctrl+K for the link, while elsewhere it still focuses the issue search", () => {
    render(
      <>
        <IssueSearchInput
          value=""
          onChange={() => {}}
          source={{ assignees: [], labels: [], milestones: [] }}
          onPickField={() => {}}
        />
        <Harness />
      </>,
    );
    const search = screen.getByRole("combobox", { name: "Search issues" });
    const textarea = typeAt("word");
    textarea.setSelectionRange(0, 4);

    fireEvent.keyDown(textarea, { key: "k", ctrlKey: true });
    expect(textarea.value).toBe("[word](url)");
    expect(search).not.toHaveFocus();

    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(search).toHaveFocus();
  });
});
