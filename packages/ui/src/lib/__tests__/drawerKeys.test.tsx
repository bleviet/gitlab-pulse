import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import { IssueSearchInput } from "../../components/IssueSearchInput";
import { installEscapeAlias } from "../escapeAlias";
import { useVimKeys } from "../vimKeys";
import type { IssueDetail, IssueEditState, IssueItem } from "../types";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const issue = {
  id: 101,
  iid: 7,
  project_id: 3,
  title: "Login fails on Safari",
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: ["bug"],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  web_url: "https://gitlab.example.com/g/p/-/issues/7",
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
} as unknown as IssueItem;

const detail: IssueDetail = {
  project_id: 3,
  iid: 7,
  title: issue.title,
  state: "opened",
  web_url: issue.web_url,
  description_html: "<p>Steps to reproduce</p>",
  author: null,
  assignees: [],
  labels: [],
  milestone: null,
  milestone_due_date: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  linked_items: [],
  events: [],
  development: null,
  participants: null,
  notes: [],
  notes_truncated: false,
  notes_cursor: null,
};

const edit: IssueEditState = {
  description: "Steps",
  updated_at: "2026-01-02T00:00:00.000Z",
  assignees: [],
  milestone_id: null,
  due_date: null,
  weight: null,
  weight_available: false,
};

const P = "/api/gitlab/projects/3";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function mockApi({ editable }: { editable: boolean }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${P}/issues/7`) return json(detail);
      if (url === `${P}/issues/7/edit`) return editable ? json(edit) : json({ detail: "Not Found" }, 404);
      if (url === "/api/gitlab/user") return json({ name: "Me", username: "me", avatar_url: null, web_url: null });
      return json([]);
    }),
  );
}

function Keys({ enabled = true }: { enabled?: boolean }) {
  useVimKeys({ enabled, context: "drawer" });
  return null;
}

function renderDrawer(options: { onClose?: () => void; onBack?: () => void; previous?: IssueItem } = {}) {
  render(
    <>
      <Keys />
      <IssueSearchInput
        value=""
        source={{ assignees: [], labels: [], milestones: [] }}
        onChange={() => undefined}
        onPickField={() => undefined}
      />
      <IssueDrawer
        issue={issue}
        issues={[issue]}
        labelStyles={{}}
        palette={{}}
        onClose={options.onClose ?? vi.fn()}
        onShowIssue={vi.fn()}
        onDataChanged={vi.fn()}
        previous={options.previous}
        onBack={options.onBack}
      />
    </>,
  );
}

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });
const editButton = (name: RegExp) => screen.queryByRole("button", { name });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("editor keys in the drawer", () => {
  it.each([
    ["a", /edit assignees/i],
    ["l", /edit labels/i],
    ["m", /edit milestone/i],
    ["d", /edit due date/i],
    ["e", /edit description/i],
  ])("%s opens the editor the Edit button opens", async (key, name) => {
    mockApi({ editable: true });
    renderDrawer();
    await screen.findByRole("button", { name });

    let notPrevented = true;
    await act(async () => {
      notPrevented = press(key);
    });
    expect(notPrevented).toBe(false);
    expect(editButton(name)).toBeNull();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("opens an editor without writing anything", async () => {
    mockApi({ editable: true });
    renderDrawer();
    await screen.findByRole("button", { name: /edit assignees/i });
    await act(async () => {
      press("a");
      press("m");
    });
    const writes = vi.mocked(fetch).mock.calls.filter(([, init]) => init && init.method && init.method !== "GET");
    expect(writes).toEqual([]);
  });

  it("r focuses the comment box without typing the key into it", async () => {
    mockApi({ editable: true });
    renderDrawer();
    const box = await screen.findByLabelText("Comment");
    expect(press("r")).toBe(false);
    expect(box).toHaveFocus();
    expect(box).toHaveValue("");
  });

  it("Escape leaves the comment box with its draft and the next Escape closes the drawer", async () => {
    mockApi({ editable: true });
    const onClose = vi.fn();
    renderDrawer({ onClose });
    const box = await screen.findByLabelText("Comment");
    press("r");
    fireEvent.change(box, { target: { value: "a draft" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).not.toHaveFocus();
    expect(box).toHaveValue("a draft");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Activity" })).toHaveFocus();
    // The drawer keys work again, and r returns to the draft.
    press("a");
    expect(screen.getByRole("group", { name: "Edit assignees" })).toBeInTheDocument();
    press("Escape");
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(box).toHaveValue("a draft");
  });

  it("Ctrl+[ leaves the comment box like Escape", async () => {
    mockApi({ editable: true });
    const onClose = vi.fn();
    renderDrawer({ onClose });
    const box = await screen.findByLabelText("Comment");
    const uninstall = installEscapeAlias(window);
    onTestFinished(uninstall);
    press("r");
    fireEvent.change(box, { target: { value: "draft" } });
    fireEvent.keyDown(box, { key: "[", ctrlKey: true });
    expect(box).not.toHaveFocus();
    expect(box).toHaveValue("draft");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("an open suggestion list takes the first Escape", async () => {
    mockApi({ editable: true });
    const onClose = vi.fn();
    renderDrawer({ onClose });
    const box = await screen.findByLabelText("Comment");
    press("r");
    fireEvent.change(box, { target: { value: "see #7" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).not.toHaveFocus();
    expect(box).toHaveValue("see #7");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does nothing for the editors the server does not offer", async () => {
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByRole("button", { name: /edit labels/i });

    for (const key of ["a", "m", "d", "e"]) expect(press(key)).toBe(true);
    expect(editButton(/cancel/i)).toBeNull();
    await act(async () => {
      expect(press("l")).toBe(false);
    });
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("does nothing without a GitLab account to write with", async () => {
    localStorage.clear();
    mockApi({ editable: true });
    renderDrawer();
    await screen.findByText("Steps to reproduce");

    for (const key of ["a", "l", "m", "d", "e", "r"]) expect(press(key)).toBe(true);
    expect(screen.queryByLabelText("Comment")).toBeNull();
    expect(editButton(/cancel/i)).toBeNull();
  });

  it("does not take the keys typed in a text field of the drawer", async () => {
    mockApi({ editable: true });
    renderDrawer();
    const box = await screen.findByLabelText("Comment");
    box.focus();
    for (const key of ["a", "l", "m", "d", "e", "r"]) expect(press(key, {}, box)).toBe(true);
    expect(editButton(/cancel/i)).toBeNull();
  });
});

describe("existing drawer shortcuts", () => {
  it("closes on Escape even while the issue search sits in the page, and goes back with Alt+ArrowLeft", async () => {
    mockApi({ editable: true });
    const onClose = vi.fn();
    const onBack = vi.fn();
    renderDrawer({ onClose, onBack, previous: { ...issue, id: 5, iid: 5 } });
    await screen.findByText("Steps to reproduce");

    press("ArrowLeft", { altKey: true });
    expect(onBack).toHaveBeenCalledTimes(1);
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Escape and the drawer unchanged while the shortcuts are off", async () => {
    mockApi({ editable: true });
    const onClose = vi.fn();
    render(
      <>
        <Keys enabled={false} />
        <IssueDrawer
          issue={issue}
          issues={[issue]}
          labelStyles={{}}
          palette={{}}
          onClose={onClose}
          onShowIssue={vi.fn()}
          onDataChanged={vi.fn()}
        />
      </>,
    );
    await screen.findByRole("button", { name: /edit assignees/i });
    press("a");
    expect(editButton(/edit assignees/i)).not.toBeNull();
    await act(async () => {
      press("Escape");
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the discard question", () => {
  it("ends with its editor and gives the keys back", async () => {
    mockApi({ editable: true });
    renderDrawer();
    await screen.findByRole("button", { name: /edit description/i });
    await act(async () => {
      press("e");
    });
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => {
      press("a");
    });
    expect(screen.getByRole("group", { name: "Edit assignees" })).toBeInTheDocument();
  });
});

describe("scrolling and resizing the drawer", () => {
  const scroller = () => {
    const body = document.querySelector<HTMLElement>(".issue-drawer-body");
    if (!body) throw new Error("no drawer body");
    let top = 0;
    Object.defineProperty(body, "scrollTop", { get: () => top, set: (value: number) => void (top = Math.max(0, value)), configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(body, "scrollHeight", { value: 2000, configurable: true });
    return body;
  };
  const width = () => Number(screen.getByRole("separator", { name: "Resize issue panel" }).getAttribute("aria-valuenow"));

  it("scrolls the content with gg, G, Ctrl-d, Ctrl-u, PageDown and PageUp", async () => {
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");
    const body = scroller();

    expect(press("G", { shiftKey: true })).toBe(false);
    expect(body.scrollTop).toBe(2000);
    press("g");
    press("g");
    expect(body.scrollTop).toBe(0);
    press("d", { ctrlKey: true });
    expect(body.scrollTop).toBe(200);
    press("PageDown");
    expect(body.scrollTop).toBe(400);
    press("u", { ctrlKey: true });
    expect(body.scrollTop).toBe(200);
    press("PageUp");
    expect(body.scrollTop).toBe(0);
  });

  it("closes the drawer with Space and leaves Space to a focused button", async () => {
    mockApi({ editable: false });
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByText("Steps to reproduce");
    expect(press(" ", {}, screen.getByRole("button", { name: "Close issue details" }))).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(press(" ")).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("enters the description, child items, linked items and activity with 1, 2, 3 and 5", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");

    for (const [key, name, section] of [
      ["1", "Description", "description"],
      ["2", "Child items", "children"],
      ["3", "Linked items", "linked"],
      ["5", "Activity", "activity"],
    ] as const) {
      scrollIntoView.mockClear();
      expect(press(key)).toBe(false);
      expect(document.activeElement).toHaveTextContent(name);
      expect(document.activeElement?.closest("[data-drawer-section]")).toHaveAttribute("data-drawer-section", section);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    }
  });

  it("does not move the focus to a section the drawer does not show", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "Not Found" }, 404)));
    renderDrawer();
    await screen.findByText(/unavailable/i);
    const before = document.activeElement;
    // The key is still taken (it says so in a toast); the focus stays where it was.
    for (const key of ["1", "3", "4", "5"]) expect(press(key)).toBe(false);
    expect(document.activeElement).toBe(before);
  });

  it("makes the drawer narrower with <, wider with > and default with =, and remembers the width", async () => {
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");
    expect(width()).toBe(560);

    press(">", { shiftKey: true });
    expect(width()).toBe(640);
    expect(localStorage.getItem("insights_issue_drawer_width")).toBe("640");
    press("<", { shiftKey: true });
    press("<");
    expect(width()).toBe(480);
    press("=");
    expect(width()).toBe(560);
    expect(localStorage.getItem("insights_issue_drawer_width")).toBe("560");
  });

  it("stops at the minimum and the maximum width", async () => {
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");
    for (let i = 0; i < 6; i += 1) press("<", { shiftKey: true });
    expect(width()).toBe(360);
    for (let i = 0; i < 20; i += 1) press(">", { shiftKey: true });
    expect(width()).toBe(Math.floor(window.innerWidth * 0.85));
  });

  it("leaves the maximized mode with < and >, and with =", async () => {
    localStorage.setItem("insights_issue_drawer_maximized", "true");
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");
    const maximize = () => screen.getByRole("button", { name: /Restore drawer width|Maximize drawer/ });
    expect(maximize()).toHaveAttribute("aria-pressed", "true");

    press(">", { shiftKey: true });
    expect(maximize()).toHaveAttribute("aria-pressed", "true");

    press("<", { shiftKey: true });
    expect(maximize()).toHaveAttribute("aria-pressed", "false");
    expect(width()).toBe(Math.floor(window.innerWidth * 0.85));
    expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("false");

    fireEvent.click(maximize());
    press("=");
    expect(maximize()).toHaveAttribute("aria-pressed", "false");
    expect(width()).toBe(560);
  });

  it("toggles the maximized mode with z and keeps the width it restores", async () => {
    mockApi({ editable: false });
    renderDrawer();
    await screen.findByText("Steps to reproduce");
    const maximize = () => screen.getByRole("button", { name: /Restore drawer width|Maximize drawer/ });
    const before = width();
    press("z");
    expect(maximize()).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("true");
    press("z");
    expect(maximize()).toHaveAttribute("aria-pressed", "false");
    expect(width()).toBe(before);
    expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("false");
  });

  it("ignores the keys typed in a text field", async () => {
    mockApi({ editable: true });
    renderDrawer();
    const box = await screen.findByLabelText("Comment");
    press("<", { shiftKey: true }, box);
    press("=", {}, box);
    expect(localStorage.getItem("insights_issue_drawer_width")).toBeNull();
  });
});
