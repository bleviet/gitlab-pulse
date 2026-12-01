import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReferenceTextarea } from "../../components/ReferenceTextarea";
import { fetchProjectLabels, fetchProjectMembers, fetchProjectMilestones } from "../api";
import type { IssueItem, IssueMember } from "../types";

vi.mock("../api", () => ({
  fetchProjectMembers: vi.fn(),
  fetchProjectMilestones: vi.fn(),
  fetchProjectLabels: vi.fn(),
}));

const MARK: IssueMember = { id: 1, name: "Mark Twain", username: "mark", avatar_url: null, web_url: null };

function makeIssue(id: number, iid: number, projectId: number, title: string): IssueItem {
  return { id, iid, project_id: projectId, title } as unknown as IssueItem;
}

interface HarnessProps {
  issues?: IssueItem[];
  onSubmitShortcut?: () => void;
  onParentKeyDown?: () => void;
}

function Harness({ issues = [], onSubmitShortcut, onParentKeyDown }: HarnessProps) {
  const [value, setValue] = useState("");
  return (
    <div onKeyDown={onParentKeyDown}>
      <ReferenceTextarea
        aria-label="Comment"
        value={value}
        onChange={setValue}
        projectId={3}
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
