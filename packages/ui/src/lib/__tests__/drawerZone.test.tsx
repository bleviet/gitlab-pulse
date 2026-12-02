import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import { useVimKeys } from "../vimKeys";
import type { IssueDetail, IssueItem, IssueNote } from "../types";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const base = {
  project_id: 3,
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: [],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  assignee: null,
  milestone: null,
  milestone_id: null,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 12,
  cycle_time: null,
  is_stale: false,
  issue_type: "Bug",
  impact: null,
  priority: "High",
  priority_rank: 1,
  team: "Core",
  stage: "In Review",
  stage_type: "active",
  stage_order: 2,
  days_in_stage: 4,
  quality_signals: [],
  quality_hints: [],
};
const item = (id: number, iid: number, title: string, extra: Partial<IssueItem> = {}): IssueItem =>
  ({ ...base, id, iid, title, web_url: `https://gitlab.example.com/g/p/-/issues/${iid}`, ...extra }) as unknown as IssueItem;

// Child 13 and the link to #99 are not in the dataset.
const issue = item(101, 7, "Login fails on Safari", { child_ids: [11, 12, 13] });
const other = item(102, 8, "Another issue");
const child11 = item(111, 11, "Fix cookie");
const child12 = item(112, 12, "Rewrite session", { state: "closed" });
const local20 = item(120, 20, "Linked local");
const issues = [issue, other, child11, child12, local20];

const ADA = { name: "Ada", username: "ada", avatar_url: null, web_url: null };
const BOB = { name: "Bob", username: "bob", avatar_url: null, web_url: null };

const note = (n: number, discussion: string | null, overrides: Partial<IssueNote> = {}): IssueNote => ({
  id: `gid://gitlab/Note/${n}`,
  note_id: n,
  discussion_id: discussion,
  author: ADA,
  body: `body ${n}`,
  body_html: `<p>text ${n}</p>`,
  system: false,
  created_at: `2026-01-0${n}T00:00:00Z`,
  can_edit: true,
  ...overrides,
});

const link = (type: string, iid: number, title: string, id: number, extra = {}) => ({
  issue_link_id: id,
  project_id: 3,
  iid,
  title,
  state: "opened",
  web_url: `https://gitlab.example.com/g/${iid === 99 ? "other" : "p"}/-/issues/${iid}`,
  reference: iid === 99 ? `g/other#${iid}` : `#${iid}`,
  link_type: type,
  ...extra,
});

const mr = (iid: number, title: string, state: "opened" | "merged", branch: string) => ({
  iid,
  title,
  state,
  draft: false,
  web_url: `https://gitlab.example.com/g/p/-/merge_requests/${iid}`,
  reference: `!${iid}`,
  full_reference: `g/p!${iid}`,
  source_branch: branch,
  target_branch: "main",
  pipeline_status: null,
});

function makeDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    project_id: 3,
    iid: 7,
    title: issue.title,
    state: "opened",
    web_url: issue.web_url,
    description_html:
      "<h2>Summary</h2><p>Intro needle</p><h3>Steps to reproduce</h3><p>Click the button</p>",
    author: null,
    assignees: [],
    labels: [],
    milestone: null,
    milestone_due_date: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    closed_at: null,
    linked_items: [link("blocks", 20, "Linked local", 1), link("relates_to", 99, "Linked elsewhere", 2)],
    events: [],
    development: {
      closing_merge_requests: [mr(34, "Add login", "merged", "feat/login")],
      related_merge_requests: [mr(35, "Cookie spike", "opened", "spike/cookie")],
      related_branches: [{ name: "fix/cookie", compare_url: "https://gitlab.example.com/g/p/-/compare/main...fix%2Fcookie" }],
    },
    participants: null,
    notes: [
      note(1, "d1", { body_html: "<p>Needle in the first comment</p>" }),
      note(2, "d1", { author: BOB, can_edit: false, body_html: "<p>nothing here</p>" }),
      note(3, "d1", { body_html: "<p>&lt;b&gt;needle&lt;/b&gt; again</p>" }),
      note(4, null, { system: true, body_html: "<p>changed the description</p>", can_edit: false }),
      note(5, "d2", { author: BOB, can_edit: false, body_html: "<p>Second comment</p>" }),
    ],
    notes_truncated: false,
    notes_cursor: null,
    ...overrides,
  } as IssueDetail;
}

const P = "/api/gitlab/projects/3";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function mockApi(detail: IssueDetail = makeDetail()) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${P}/issues/7`) return json(detail);
      if (url === `${P}/issues/8`) {
        return json({ ...makeDetail(), iid: 8, title: other.title, description_html: "<p>needle again</p>", notes: [] });
      }
      if (url.endsWith("/edit")) return json({ detail: "Not Found" }, 404);
      if (url === "/api/gitlab/user") return json({ name: "Ada", username: "ada", avatar_url: null, web_url: null });
      return json([]);
    }),
  );
}

interface HarnessProps {
  shown?: IssueItem;
  enabled?: boolean;
  previous?: IssueItem | null;
  next?: IssueItem | null;
  onShowIssue?: (id: number) => void;
  onClose?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  onNotify?: (text: string, tone?: "error") => void;
  onZone?: (active: boolean) => void;
  all?: IssueItem[];
}

/** The drawer with the keymap context the way `App` derives it: `zone` while the drawer reports a zone. */
function Harness({ shown = issue, enabled = true, all = issues, onZone, ...rest }: HarnessProps) {
  const [zone, setZone] = useState(false);
  useVimKeys({ enabled, context: zone ? "zone" : "drawer" });
  return (
    <IssueDrawer
      issue={shown}
      issues={all}
      labelStyles={{}}
      palette={{}}
      onClose={rest.onClose ?? vi.fn()}
      onShowIssue={rest.onShowIssue ?? vi.fn()}
      onDataChanged={vi.fn()}
      previous={rest.previous}
      onBack={rest.onBack}
      next={rest.next}
      onForward={rest.onForward}
      shortcutsEnabled={enabled}
      onNotify={rest.onNotify}
      onZoneChange={(active) => {
        setZone(active);
        onZone?.(active);
      }}
    />
  );
}

async function setup(props: HarnessProps = {}, detail?: IssueDetail) {
  mockApi(detail);
  const view = render(<Harness {...props} />);
  await screen.findByText("Second comment");
  return view;
}

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });
const keys = (...sequence: string[]) => sequence.forEach((key) => press(key));
const cursorOf = () => document.querySelector("[data-zone-cursor]");
const announced = () => document.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent ?? "";
const heading = (name: string) => screen.getByRole("heading", { name });

let writeText: ReturnType<typeof vi.fn>;
let windowOpen: MockInstance<Window["open"]>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  windowOpen = vi.spyOn(window, "open").mockImplementation(() => null);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("section numbers", () => {
  it("shows the number of each rendered section in its heading while the shortcuts are on", async () => {
    await setup();
    expect(heading("Child items").textContent).toContain("[2]");
    expect(heading("Linked items").textContent).toContain("[3]");
    expect(heading("Development").textContent).toContain("[4]");
    expect(heading("Activity").textContent).toContain("[5]");
    expect(document.querySelector('[data-drawer-section="description"]')?.textContent).toContain("[1]");
    expect(document.querySelectorAll(".panel-badge")).toHaveLength(5);
    for (const badge of document.querySelectorAll(".panel-badge")) expect(badge).toHaveAttribute("aria-hidden", "true");
  });

  it("hides the badges and the keys while the shortcuts are off", async () => {
    await setup({ enabled: false });
    expect(document.querySelectorAll(".panel-badge")).toHaveLength(0);
    press("3");
    expect(cursorOf()).toBeNull();
  });

  it("keeps a section's number when another section is absent, and says so", async () => {
    const onNotify = vi.fn();
    await setup({ onNotify }, makeDetail({ linked_items: [], development: null }));
    // Linked items stays 3 (empty list), Development is absent: 4 does nothing but toast.
    press("4");
    expect(onNotify).toHaveBeenCalledWith("No development items on this issue");
    expect(cursorOf()).toBeNull();
    press("5");
    expect(heading("Activity")).toHaveFocus();
  });
});

describe("zone mode", () => {
  it("enters a section with its number, scrolls it to the top, focuses its heading and marks the first item", async () => {
    const onZone = vi.fn();
    await setup({ onZone });
    press("3");
    expect(heading("Linked items")).toHaveFocus();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(cursorOf()).toHaveTextContent("Linked local");
    expect(announced()).toBe("Linked item #20 Linked local, open");
    expect(onZone).toHaveBeenLastCalledWith(true);
  });

  it("moves with j, k and the arrows, stays at the ends, and jumps with gg and G", async () => {
    await setup();
    press("2");
    expect(announced()).toBe("Child item #11 Fix cookie, open");
    press("j");
    expect(announced()).toBe("Child item #12 Rewrite session, closed");
    press("j");
    press("ArrowDown");
    expect(announced()).toBe("Child item #12 Rewrite session, closed");
    press("k");
    expect(announced()).toBe("Child item #11 Fix cookie, open");
    press("ArrowUp");
    expect(announced()).toBe("Child item #11 Fix cookie, open");
    press("G");
    expect(announced()).toBe("Child item #12 Rewrite session, closed");
    keys("g", "g");
    expect(announced()).toBe("Child item #11 Fix cookie, open");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("leaves with Escape, which then no longer closes the drawer once, and the next Escape closes it", async () => {
    const onClose = vi.fn();
    const onZone = vi.fn();
    await setup({ onClose, onZone });
    press("2");
    press("Escape");
    expect(cursorOf()).toBeNull();
    expect(onZone).toHaveBeenLastCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("switches section with a digit or { and }, and keeps the zone", async () => {
    await setup();
    press("2");
    press("}");
    expect(heading("Linked items")).toHaveFocus();
    expect(cursorOf()).toHaveTextContent("Linked local");
    press("5");
    expect(heading("Activity")).toHaveFocus();
    press("{");
    expect(heading("Development")).toHaveFocus();
    expect(announced()).toBe("Merge request !34 Add login, merged");
  });

  it("jumps with { and } in drawer mode without entering the zone, and stays at the ends", async () => {
    const onZone = vi.fn();
    await setup({ onZone });
    press("}");
    expect(screen.getByRole("heading", { name: "Description" })).toHaveFocus();
    press("}");
    expect(heading("Child items")).toHaveFocus();
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    press("{");
    expect(screen.getByRole("heading", { name: "Description" })).toHaveFocus();
    press("{");
    expect(screen.getByRole("heading", { name: "Description" })).toHaveFocus();
    for (let i = 0; i < 6; i += 1) press("}");
    expect(heading("Activity")).toHaveFocus();
    expect(cursorOf()).toBeNull();
    expect(onZone).not.toHaveBeenCalledWith(true);
  });

  it("is not entered by the mouse", async () => {
    await setup();
    fireEvent.click(screen.getByText("Fix cookie"));
    fireEvent.mouseDown(screen.getByText("Linked local"));
    press("j");
    expect(cursorOf()).toBeNull();
  });

  it("ends when focus goes elsewhere, when the issue changes, when its section disappears and when the drawer closes", async () => {
    const onZone = vi.fn();
    const { rerender, unmount } = await setup({ onZone });
    press("3");
    await act(async () => {
      screen.getByRole("button", { name: "Collapse Linked items" }).focus();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(cursorOf()).toBeNull();
    expect(onZone).toHaveBeenLastCalledWith(false);

    press("2");
    expect(cursorOf()).not.toBeNull();
    rerender(<Harness shown={{ ...issue, work_item_type: "TASK" }} onZone={onZone} />);
    expect(cursorOf()).toBeNull();

    rerender(<Harness shown={issue} onZone={onZone} />);
    press("3");
    expect(cursorOf()).not.toBeNull();
    rerender(<Harness shown={other} onZone={onZone} />);
    expect(cursorOf()).toBeNull();
    expect(onZone).toHaveBeenLastCalledWith(false);

    rerender(<Harness shown={issue} onZone={onZone} />);
    await screen.findByText("Second comment");
    press("3");
    unmount();
    expect(onZone).toHaveBeenLastCalledWith(false);
  });

  it("takes no keys from a text field and keeps the drawer keys that do not clash", async () => {
    await setup();
    press("2");
    const box = await screen.findByLabelText("Comment");
    press("j", {}, box);
    expect(announced()).toBe("Child item #11 Fix cookie, open");
    press("r");
    expect(box).toHaveFocus();
    expect(box).toHaveValue("");
  });
});

describe("child and linked items", () => {
  it("opens an item of the dataset in the drawer with Enter and one outside it in GitLab", async () => {
    const onShowIssue = vi.fn();
    await setup({ onShowIssue });
    press("2");
    press("Enter");
    expect(onShowIssue).toHaveBeenCalledWith(111);
    press("3");
    press("j");
    press("Enter");
    expect(windowOpen).toHaveBeenCalledWith("https://gitlab.example.com/g/other/-/issues/99", "_blank", "noopener,noreferrer");
    expect(onShowIssue).toHaveBeenCalledTimes(1);
  });

  it("copies the reference with yy and the link with yu, and opens it with gx", async () => {
    await setup();
    press("2");
    keys("y", "y");
    expect(writeText).toHaveBeenLastCalledWith("g/p#11");
    keys("y", "u");
    expect(writeText).toHaveBeenLastCalledWith("https://gitlab.example.com/g/p/-/issues/11");
    keys("g", "x");
    expect(windowOpen).toHaveBeenCalledWith("https://gitlab.example.com/g/p/-/issues/11", "_blank", "noopener,noreferrer");
  });

  it("does nothing on Space", async () => {
    const onClose = vi.fn();
    await setup({ onClose });
    press("2");
    expect(press(" ")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(announced()).toBe("Child item #11 Fix cookie, open");
  });
});

describe("development", () => {
  it("lists merge requests and branches, opens them in GitLab and copies the branch name or link", async () => {
    await setup();
    press("4");
    expect(announced()).toBe("Merge request !34 Add login, merged");
    keys("y", "y");
    expect(writeText).toHaveBeenLastCalledWith("feat/login");
    keys("y", "u");
    expect(writeText).toHaveBeenLastCalledWith("https://gitlab.example.com/g/p/-/merge_requests/34");
    press("Enter");
    expect(windowOpen).toHaveBeenCalledWith("https://gitlab.example.com/g/p/-/merge_requests/34", "_blank", "noopener,noreferrer");
    press("j");
    expect(announced()).toBe("Merge request !35 Cookie spike, open");
    press("G");
    expect(announced()).toBe("Branch fix/cookie");
    keys("y", "y");
    expect(writeText).toHaveBeenLastCalledWith("fix/cookie");
  });
});

describe("description", () => {
  it("steps from heading to heading, scrolling each to the top, and Enter does nothing", async () => {
    await setup();
    press("1");
    expect(announced()).toBe("Heading: Summary");
    press("j");
    expect(announced()).toBe("Heading: Steps to reproduce");
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    press("j");
    expect(announced()).toBe("Heading: Steps to reproduce");
    press("Enter");
    expect(cursorOf()).toHaveTextContent("Steps to reproduce");
    press("k");
    expect(cursorOf()).toHaveTextContent("Summary");
  });

  it("falls back to the paragraphs without headings", async () => {
    await setup({}, makeDetail({ description_html: "<p>First paragraph</p><p>Second paragraph</p>" }));
    press("1");
    expect(announced()).toBe("Paragraph: First paragraph");
    press("j");
    expect(announced()).toBe("Paragraph: Second paragraph");
  });

  it("copies the issue reference and link, and e edits the description", async () => {
    mockApi();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${P}/issues/7`) return json(makeDetail());
      if (url.endsWith("/edit")) {
        return json({ description: "x", updated_at: "2026-01-02T00:00:00.000Z", assignees: [], milestone_id: null, due_date: null, weight: null, weight_available: false });
      }
      if (url === "/api/gitlab/user") return json({ name: "Ada", username: "ada", avatar_url: null, web_url: null });
      return json([]);
    });
    render(<Harness />);
    await screen.findByRole("button", { name: /edit description/i });
    press("1");
    keys("y", "y");
    expect(writeText).toHaveBeenLastCalledWith("g/p#7");
    keys("y", "u");
    expect(writeText).toHaveBeenLastCalledWith(issue.web_url);
    await act(async () => {
      press("e");
    });
    expect(screen.getByRole("textbox", { name: "Description" })).toBeInTheDocument();
  });
});

describe("activity", () => {
  it("visits the comments and skips the system notes, and announces author and replies", async () => {
    await setup();
    press("5");
    expect(announced()).toBe("Comment by Ada, 2 replies");
    press("j");
    expect(announced()).toBe("Comment by Bob");
    press("j");
    expect(announced()).toBe("Comment by Bob");
    press("G");
    keys("g", "g");
    expect(announced()).toBe("Comment by Ada, 2 replies");
  });

  it("steps into the replies with Enter and back to the thread with Escape", async () => {
    const onClose = vi.fn();
    const onZone = vi.fn();
    await setup({ onClose, onZone });
    press("5");
    press("Enter");
    expect(announced()).toBe("Reply by Bob");
    press("j");
    expect(announced()).toBe("Reply by Ada");
    press("j");
    expect(announced()).toBe("Reply by Ada");
    press("Enter");
    press("Escape");
    expect(announced()).toBe("Comment by Ada, 2 replies");
    expect(onZone).not.toHaveBeenLastCalledWith(false);
    press("j");
    expect(announced()).toBe("Comment by Bob");
    press("Escape");
    expect(onZone).toHaveBeenLastCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("hides and shows the replies of a thread with Space and shows them again when stepping in", async () => {
    await setup();
    const replies = () => document.querySelector<HTMLElement>(".issue-thread-replies");
    press("5");
    press(" ");
    expect(replies()).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Show 2 replies" })).toBeInTheDocument();
    press("Enter");
    expect(replies()).not.toHaveAttribute("hidden");
    expect(announced()).toBe("Reply by Bob");
    press("Escape");
    press(" ");
    press(" ");
    expect(replies()).not.toHaveAttribute("hidden");
    press("j");
    expect(press(" ")).toBe(false);
  });

  it("replies to the thread under the cursor instead of writing the main comment", async () => {
    await setup();
    press("5");
    press("j");
    await act(async () => {
      press("r");
    });
    const form = screen.getByRole("textbox", { name: "Reply" });
    expect(form).toHaveFocus();
    expect(screen.getByLabelText("Comment")).not.toHaveFocus();
    expect(form.closest("li")).toHaveTextContent("Second comment");
  });

  it("edits a comment only where the Edit button exists", async () => {
    await setup();
    press("5");
    await act(async () => {
      press("e");
    });
    expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveValue("body 1");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit comment" }), { key: "Escape" });
    press("5");
    press("j");
    press("e");
    expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  });

  it("copies the comment link with yy, and the reply's link at the reply level", async () => {
    await setup();
    press("5");
    keys("y", "y");
    expect(writeText).toHaveBeenLastCalledWith("https://gitlab.example.com/g/p/-/issues/7#note_1");
    press("Enter");
    press("j");
    keys("y", "u");
    expect(writeText).toHaveBeenLastCalledWith("https://gitlab.example.com/g/p/-/issues/7#note_3");
    keys("g", "x");
    expect(windowOpen).toHaveBeenCalledWith("https://gitlab.example.com/g/p/-/issues/7#note_3", "_blank", "noopener,noreferrer");
  });

  it("f switches the filter and o the order, keeping the cursor on its comment", async () => {
    await setup();
    const pressed = (name: string) => within(screen.getByRole("group", { name })).getByRole("button", { pressed: true });
    press("5");
    press("j");
    expect(pressed("Activity filter")).toHaveTextContent("All activity");
    expect(screen.getByText("changed the description")).toBeInTheDocument();
    press("f");
    expect(pressed("Activity filter")).toHaveTextContent("Comments only");
    expect(screen.queryByText("changed the description")).toBeNull();
    expect(cursorOf()).toHaveTextContent("Second comment");
    press("f");
    expect(pressed("Activity filter")).toHaveTextContent("All activity");

    press("o");
    expect(pressed("Activity order")).toHaveTextContent("Newest first");
    expect(cursorOf()).toHaveTextContent("Second comment");
    expect(document.querySelector('[data-drawer-section="activity"] [data-zone-item]')).toHaveTextContent("Second comment");
    press("o");
    expect(pressed("Activity order")).toHaveTextContent("Oldest first");
  });

  it("leaves o to the covered-today key in drawer mode: it does not switch the order", async () => {
    await setup();
    press("o");
    expect(cursorOf()).toBeNull();
    expect(within(screen.getByRole("group", { name: "Activity order" })).getByRole("button", { pressed: true })).toHaveTextContent("Oldest first");
  });
});

describe("editors opened from a zone", () => {
  const foreign = makeDetail({
    notes: [
      note(6, "d3", { author: BOB, can_edit: false, body_html: "<p>Bob asks</p>" }),
      note(7, "d3", { can_edit: true, body_html: "<p>My own reply</p>" }),
    ],
  });

  it("e at the thread level never reaches the user's own reply, and says so", async () => {
    const onNotify = vi.fn();
    mockApi(foreign);
    render(<Harness onNotify={onNotify} />);
    await screen.findByText("My own reply");
    press("5");
    await act(async () => {
      press("e");
    });
    expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
    expect(onNotify).toHaveBeenCalledWith("You can only edit your own comments");
    press("Enter");
    await act(async () => {
      press("e");
    });
    expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveValue("body 7");
  });

  it("says so when there is no reply option", async () => {
    localStorage.clear();
    const onNotify = vi.fn();
    await setup({ onNotify });
    press("5");
    press("r");
    expect(onNotify).toHaveBeenCalledWith("You can't reply here");
  });

  it("returns to the thread when the reply composer closes, and keeps the keys working", async () => {
    const onClose = vi.fn();
    const onZone = vi.fn();
    await setup({ onClose, onZone });
    press("5");
    press("j");
    await act(async () => {
      press("r");
    });
    const form = screen.getByRole("textbox", { name: "Reply" });
    expect(onZone).toHaveBeenLastCalledWith(false);
    await act(async () => {
      fireEvent.keyDown(form, { key: "Escape" });
    });
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(cursorOf()).toHaveTextContent("Second comment");
    press("k");
    expect(announced()).toBe("Comment by Ada, 2 replies");
    press("Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(onZone).toHaveBeenLastCalledWith(false);
  });

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

  it("resumes on the same thread after Discard in the discard question, and Escape then leaves the zone only", async () => {
    const onClose = vi.fn();
    const onShowIssue = vi.fn();
    const onZone = vi.fn();
    await setup({ onClose, onZone, onShowIssue });
    press("5");
    press("j");
    await act(async () => {
      press("r");
    });
    const form = screen.getByRole("textbox", { name: "Reply" });
    fireEvent.change(form, { target: { value: "Checking now" } });
    fireEvent.keyDown(form, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    });
    await settle();
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(cursorOf()).toHaveTextContent("Second comment");
    press("k");
    expect(announced()).toBe("Comment by Ada, 2 replies");
    press("Escape");
    expect(onZone).toHaveBeenLastCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("resumes after Keep editing followed by Cancel", async () => {
    const onZone = vi.fn();
    await setup({ onZone });
    press("5");
    await act(async () => {
      press("r");
    });
    const form = screen.getByRole("textbox", { name: "Reply" });
    fireEvent.change(form, { target: { value: "Draft" } });
    fireEvent.keyDown(form, { key: "Escape" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    });
    expect(onZone).toHaveBeenLastCalledWith(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    await settle();
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(announced()).toBe("Comment by Ada, 2 replies");
  });

  it("resumes on the comment after Discard of a changed comment edit", async () => {
    const onZone = vi.fn();
    await setup({ onZone });
    press("5");
    await act(async () => {
      press("e");
    });
    const form = screen.getByRole("textbox", { name: "Edit comment" });
    fireEvent.change(form, { target: { value: "changed" } });
    fireEvent.keyDown(form, { key: "Escape" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    });
    await settle();
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(announced()).toBe("Comment by Ada, 2 replies");
    press("j");
    expect(announced()).toBe("Comment by Bob");
  });

  it("resumes the description zone after Discard of a changed description", async () => {
    mockApi();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${P}/issues/7`) return json(makeDetail());
      if (url.endsWith("/edit")) {
        return json({ description: "x", updated_at: "2026-01-02T00:00:00.000Z", assignees: [], milestone_id: null, due_date: null, weight: null, weight_available: false });
      }
      if (url === "/api/gitlab/user") return json({ name: "Ada", username: "ada", avatar_url: null, web_url: null });
      return json([]);
    });
    const onZone = vi.fn();
    const onClose = vi.fn();
    render(<Harness onZone={onZone} onClose={onClose} />);
    await screen.findByRole("button", { name: /edit description/i });
    press("1");
    press("j");
    await act(async () => {
      press("e");
    });
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    });
    await settle();
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(cursorOf()).toHaveTextContent("Steps to reproduce");
    press("Escape");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns to the comment after an edit is cancelled", async () => {
    const onZone = vi.fn();
    await setup({ onZone });
    press("5");
    await act(async () => {
      press("e");
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit comment" }), { key: "Escape" });
    });
    expect(onZone).toHaveBeenLastCalledWith(true);
    expect(announced()).toBe("Comment by Ada, 2 replies");
  });
});

describe("the issue trail", () => {
  it("goes back with H and forward with L, in the drawer and in a zone, and says at the ends", async () => {
    const onBack = vi.fn();
    const onForward = vi.fn();
    const onNotify = vi.fn();
    const { rerender } = await setup({ onNotify });
    press("H");
    press("L");
    expect(onNotify).toHaveBeenNthCalledWith(1, "No previous issue");
    expect(onNotify).toHaveBeenNthCalledWith(2, "No next issue");

    rerender(<Harness previous={other} next={child11} onBack={onBack} onForward={onForward} onNotify={onNotify} />);
    press("H");
    press("L");
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onForward).toHaveBeenCalledTimes(1);
    press("3");
    press("H");
    press("L");
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(onForward).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Forward to #11" })).toBeInTheDocument();
  });

  it("goes forward with Alt+ArrowRight like Alt+ArrowLeft goes back", async () => {
    const onBack = vi.fn();
    const onForward = vi.fn();
    await setup({ previous: other, next: child11, onBack, onForward });
    press("ArrowLeft", { altKey: true });
    press("ArrowRight", { altKey: true });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onForward).toHaveBeenCalledTimes(1);
  });
});

describe("search in the drawer", () => {
  const marks = () => [...document.querySelectorAll("mark[data-drawer-hit]")];
  const status = () => screen.getByRole("search").querySelector('[role="status"]')?.textContent;
  const field = () => screen.getByRole("textbox", { name: "Search the description and comments" });
  /** Typing highlights after a pause. */
  const type = async (text: string) => {
    fireEvent.change(field(), { target: { value: text } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
  };
  const search = async (text: string) => {
    press("/");
    await type(text);
  };

  it("highlights the matches in the description and the comments while typing, case-insensitively", async () => {
    await setup();
    press("/");
    expect(field()).toHaveFocus();
    await type("NEEDLE");
    expect(marks()).toHaveLength(3);
    expect(status()).toBe("3 matches");
    expect(marks().map((mark) => mark.textContent)).toEqual(["needle", "Needle", "needle"]);
    await type("nomatch");
    expect(marks()).toHaveLength(0);
    expect(status()).toBe("No matches");
  });

  it("never turns matched text into markup", async () => {
    await setup();
    await search("<b>");
    expect(marks()).toHaveLength(1);
    expect(document.querySelector(".issue-drawer b")).toBeNull();
    expect(document.querySelector(".issue-drawer mark b")).toBeNull();
    await type("<img src=x onerror=alert(1)>");
    expect(document.querySelector(".issue-drawer img")).toBeNull();
    await type("(");
    expect(marks()).toHaveLength(0);
  });

  it("Enter jumps to the first match, closes the field and keeps the highlights; n and N step and wrap", async () => {
    const onNotify = vi.fn();
    await setup({ onNotify });
    await search("needle");
    press("Enter", {}, field());
    expect(screen.queryByRole("textbox", { name: "Search the description and comments" })).toBeNull();
    expect(marks()).toHaveLength(3);
    expect(status()).toBe("1 of 3");
    expect(marks()[0]).toHaveAttribute("data-drawer-hit-current");
    expect(marks()[0]?.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(screen.getByRole("heading", { name: "Login fails on Safari" })).toHaveFocus();

    press("n");
    expect(status()).toBe("2 of 3");
    press("n");
    expect(status()).toBe("3 of 3");
    expect(onNotify).not.toHaveBeenCalled();
    press("n");
    expect(status()).toBe("1 of 3");
    expect(onNotify).toHaveBeenLastCalledWith("Search wrapped");
    press("N");
    expect(status()).toBe("3 of 3");
    expect(onNotify).toHaveBeenCalledTimes(2);
    press("N");
    expect(status()).toBe("2 of 3");
  });

  it("does nothing on n without highlights and leaves Ctrl+F alone", async () => {
    await setup();
    expect(press("n")).toBe(true);
    expect(press("f", { ctrlKey: true })).toBe(true);
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("Escape in the field removes the highlights and keeps the drawer", async () => {
    const onClose = vi.fn();
    await setup({ onClose });
    await search("needle");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(marks()).toHaveLength(0);
    expect(screen.queryByRole("search")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/Intro needle/)).toBeInTheDocument();
    expect(document.querySelectorAll(".gitlab-html mark")).toHaveLength(0);
  });

  it("Escape in the drawer clears the highlights before it closes the drawer", async () => {
    const onClose = vi.fn();
    await setup({ onClose });
    await search("needle");
    press("Enter", {}, field());
    press("Escape");
    expect(marks()).toHaveLength(0);
    expect(screen.queryByRole("search")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("restores the text exactly when the highlights go", async () => {
    await setup();
    const before = document.querySelector('[data-drawer-section="description"] .gitlab-html')?.innerHTML;
    await search("e");
    expect(marks().length).toBeGreaterThan(3);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(document.querySelector('[data-drawer-section="description"] .gitlab-html')?.innerHTML).toBe(before);
  });

  it("opens a collapsed thread that holds the match it jumps to", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Hide replies" }));
    const replies = document.querySelector(".issue-thread-replies");
    expect(replies).toHaveAttribute("hidden");
    await search("again");
    expect(marks()).toHaveLength(1);
    press("Enter", {}, field());
    expect(document.querySelector(".issue-thread-replies")).not.toHaveAttribute("hidden");
    expect(status()).toBe("1 of 1");
  });

  it("works from a zone, and a zone is left by the field taking focus", async () => {
    await setup();
    press("5");
    press("/");
    expect(field()).toHaveFocus();
    expect(cursorOf()).toBeNull();
  });

  it("keeps the field open and says so when nothing matches", async () => {
    const onNotify = vi.fn();
    await setup({ onNotify });
    await search("zzz");
    press("Enter", {}, field());
    expect(field()).toBeInTheDocument();
    expect(status()).toBe("No matches");
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("brings the field back into focus with / when it is open but not focused, keeping the return focus", async () => {
    await setup();
    press("5");
    const heading5 = document.activeElement;
    press("/");
    field().blur();
    press("/");
    expect(field()).toHaveFocus();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(document.activeElement).toBe(heading5);
  });

  it("counts again when the text changed under the highlights", async () => {
    await setup();
    await search("needle");
    press("Enter", {}, field());
    marks()[2]?.replaceWith("needle");
    expect(marks()).toHaveLength(2);
    press("n");
    expect(marks()).toHaveLength(3);
    expect(status()).toBe("2 of 3");
  });

  it("ignores a blank query and waits for a pause before it highlights", async () => {
    await setup();
    press("/");
    fireEvent.change(field(), { target: { value: "needle" } });
    expect(marks()).toHaveLength(0);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
    expect(marks()).toHaveLength(3);
    await type("   ");
    expect(marks()).toHaveLength(0);
    expect(status()).toBe("");
  });

  it("clears the highlights when the issue changes", async () => {
    const { rerender } = await setup();
    await search("needle");
    press("Enter", {}, field());
    expect(marks()).toHaveLength(3);
    rerender(<Harness shown={other} />);
    await screen.findByText("needle again");
    expect(marks()).toHaveLength(0);
    expect(screen.queryByRole("search")).toBeNull();
  });
});
