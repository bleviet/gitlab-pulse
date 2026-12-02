import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import { IssueSearchInput } from "../../components/IssueSearchInput";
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
  localStorage.setItem("pulse_gitlab_token", "glpat-secret");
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
