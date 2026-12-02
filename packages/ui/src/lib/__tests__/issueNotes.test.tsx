import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import type { IssueDetail, IssueItem, IssueNote } from "../types";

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
  labels: [],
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

const ME = { name: "Me", username: "me", avatar_url: null, web_url: null };
const BOB = { name: "Bob", username: "bob", avatar_url: null, web_url: null };

const note = (n: number, discussion: string, overrides: Partial<IssueNote> = {}): IssueNote => ({
  id: `gid://gitlab/Note/${n}`,
  note_id: n,
  discussion_id: discussion,
  author: ME,
  body: `body ${n}`,
  body_html: `<p>text ${n}</p>`,
  system: false,
  created_at: `2026-01-0${n}T00:00:00Z`,
  can_edit: true,
  ...overrides,
});

function makeDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    project_id: 3,
    iid: 7,
    title: issue.title,
    state: "opened",
    web_url: issue.web_url,
    description_html: "<p>Steps</p>",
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
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

function mockFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(init);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const P = "/api/gitlab/projects/3";
const D1 = "a".repeat(40);
const D2 = "b".repeat(40);
const base = (detail: IssueDetail): Record<string, Handler> => ({
  "GET /api/gitlab/user": () => json(ME),
  [`GET ${P}/issues/7`]: () => json(detail),
  [`GET ${P}/issues/7/edit`]: () => json({}, 404),
  [`POST ${P}/sync`]: () => json({ success: true }),
});

function sent(fetchMock: ReturnType<typeof mockFetch>, method: string, suffix: string): unknown {
  const call = fetchMock.mock.calls.find(
    ([url, init]) => String(url) === `${P}${suffix}` && (init as RequestInit | undefined)?.method === method,
  );
  return call ? JSON.parse(String((call[1] as RequestInit).body ?? "null")) : undefined;
}

function renderDrawer() {
  const onClose = vi.fn();
  render(
    <IssueDrawer
      issue={issue}
      issues={[issue]}
      labelStyles={{}}
      palette={{}}
      onClose={onClose}
      onShowIssue={vi.fn()}
      onDataChanged={vi.fn()}
    />,
  );
  return { onClose };
}

const comments = () => Array.from(document.querySelectorAll<HTMLElement>(".issue-activity-comment"));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("comment threads", () => {
  const threaded = makeDetail({
    notes: [note(1, D1), note(2, D2, { author: BOB, can_edit: false }), note(3, D1, { author: BOB, can_edit: false })],
  });

  it("shows replies indented under the thread start, inside one card", async () => {
    mockFetch(base(threaded));
    renderDrawer();

    await screen.findByText("text 1");
    expect(comments()).toHaveLength(2);
    const first = comments()[0] as HTMLElement;
    const replies = first.querySelectorAll(".issue-thread-replies > li");
    expect(replies).toHaveLength(1);
    expect(replies[0]).toHaveTextContent("text 3");
    expect(comments()[1]).toHaveTextContent("text 2");
  });

  it("posts a reply to the thread's discussion and shows the refreshed detail", async () => {
    const fetchMock = mockFetch({
      ...base(threaded),
      [`POST ${P}/issues/7/discussions/${D2}/notes`]: () =>
        json(makeDetail({ notes: [...threaded.notes, note(4, D2)] })),
    });
    renderDrawer();

    await screen.findByText("text 2");
    const thread = comments()[1] as HTMLElement;
    fireEvent.click(within(thread).getByRole("button", { name: "Reply to thread" }));
    const submit = within(thread).getByRole("button", { name: "Reply" });
    expect(submit).toBeDisabled();
    fireEvent.change(within(thread).getByRole("textbox", { name: "Reply" }), { target: { value: "Thanks" } });
    fireEvent.click(submit);

    expect(await screen.findByText("text 4")).toBeInTheDocument();
    expect(sent(fetchMock, "POST", `/issues/7/discussions/${D2}/notes`)).toEqual({ body: "Thanks" });
    expect(within(comments()[1] as HTMLElement).queryByRole("textbox")).toBeNull();
    expect((comments()[1] as HTMLElement).querySelectorAll(".issue-thread-replies > li")).toHaveLength(1);
  });

  it("cancels a reply without a request", async () => {
    const fetchMock = mockFetch(base(threaded));
    renderDrawer();

    await screen.findByText("text 2");
    const thread = comments()[1] as HTMLElement;
    fireEvent.click(within(thread).getByRole("button", { name: "Reply to thread" }));
    fireEvent.click(within(thread).getByRole("button", { name: "Cancel" }));

    expect(within(thread).getByRole("button", { name: "Reply to thread" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false);
  });

  it("cancels a reply on Escape, asking first when it holds text, and keeps the drawer open", async () => {
    mockFetch(base(threaded));
    const { onClose } = renderDrawer();

    await screen.findByText("text 2");
    const thread = comments()[1] as HTMLElement;
    fireEvent.click(within(thread).getByRole("button", { name: "Reply to thread" }));
    fireEvent.keyDown(within(thread).getByRole("textbox", { name: "Reply" }), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(within(thread).getByRole("button", { name: "Reply to thread" })).toHaveFocus());

    fireEvent.click(within(thread).getByRole("button", { name: "Reply to thread" }));
    const box = within(thread).getByRole("textbox", { name: "Reply" });
    fireEvent.change(box, { target: { value: "Thanks" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.getByRole("alertdialog", { name: "Discard changes" })).toBeInTheDocument();
    expect(within(thread).getByRole("textbox", { name: "Reply" })).toHaveValue("Thanks");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(within(thread).queryByRole("textbox", { name: "Reply" })).toBeNull());
    await waitFor(() => expect(within(thread).getByRole("button", { name: "Reply to thread" })).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("cancels a comment edit on Escape and returns focus to the edit button", async () => {
    mockFetch(base(threaded));
    const { onClose } = renderDrawer();

    await screen.findByText("text 1");
    const first = comments()[0] as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "Edit comment" }));
    const box = within(first).getByRole("textbox", { name: "Edit comment" });
    fireEvent.keyDown(box, { key: "Escape" });

    await waitFor(() => expect(within(first).queryByRole("textbox", { name: "Edit comment" })).toBeNull());
    await waitFor(() => expect(within(first).getByRole("button", { name: "Edit comment" })).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the reply form open with GitLab's message when the reply is refused", async () => {
    mockFetch({
      ...base(threaded),
      [`POST ${P}/issues/7/discussions/${D2}/notes`]: () => json({ detail: "GitLab denied this action for your account." }, 403),
    });
    renderDrawer();

    await screen.findByText("text 2");
    const thread = comments()[1] as HTMLElement;
    fireEvent.click(within(thread).getByRole("button", { name: "Reply to thread" }));
    fireEvent.change(within(thread).getByRole("textbox", { name: "Reply" }), { target: { value: "No" } });
    fireEvent.click(within(thread).getByRole("button", { name: "Reply" }));

    expect(await within(thread).findByRole("alert")).toHaveTextContent("GitLab denied this action");
    expect(within(thread).getByRole("textbox", { name: "Reply" })).toHaveValue("No");
  });

  it("shows a note without a thread as its own comment with no Reply, and one without an id with no edit or delete", async () => {
    mockFetch(
      base(
        makeDetail({
          notes: [
            note(1, D1, { discussion_id: null }),
            note(2, D2, { note_id: null, can_edit: false, system: false }),
          ],
        }),
      ),
    );
    renderDrawer();

    await screen.findByText("text 1");
    expect(comments()).toHaveLength(2);
    const [first, second] = comments() as [HTMLElement, HTMLElement];
    expect(within(first).queryByRole("button", { name: "Reply to thread" })).toBeNull();
    expect(within(first).getByRole("button", { name: "Edit comment" })).toBeInTheDocument();
    expect(within(second).getByRole("button", { name: "Reply to thread" })).toBeInTheDocument();
    expect(within(second).queryByRole("button", { name: "Edit comment" })).toBeNull();
    expect(within(second).queryByRole("button", { name: "Delete comment" })).toBeNull();
  });

  it("offers no reply, edit or delete without a connected account", async () => {
    localStorage.clear();
    mockFetch(base(threaded));
    renderDrawer();

    await screen.findByText("text 1");
    expect(screen.queryByRole("button", { name: "Reply to thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit comment" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete comment" })).toBeNull();
  });
});

describe("editing and deleting a comment", () => {
  const detail = makeDetail({
    notes: [note(1, D1), note(2, D2, { author: BOB, can_edit: false })],
  });

  it("shows the edit and delete buttons on the user's own comments only", async () => {
    mockFetch(base(detail));
    renderDrawer();

    await screen.findByText("text 1");
    expect(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" })).toBeInTheDocument();
    expect(within(comments()[0] as HTMLElement).getByRole("button", { name: "Delete comment" })).toBeInTheDocument();
    expect(within(comments()[1] as HTMLElement).queryByRole("button", { name: "Edit comment" })).toBeNull();
    expect(within(comments()[1] as HTMLElement).queryByRole("button", { name: "Delete comment" })).toBeNull();
  });

  it("starts the editor with the raw Markdown and saves the new text", async () => {
    const fetchMock = mockFetch({
      ...base(detail),
      [`PUT ${P}/issues/7/notes/1`]: () =>
        json(makeDetail({ notes: [note(1, D1, { body: "new text", body_html: "<p>new rendered</p>" }), (detail.notes[1] as IssueNote)] })),
    });
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" }));
    const field = screen.getByRole("textbox", { name: "Edit comment" });
    expect(field).toHaveValue("body 1");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: "new text" } });
    fireEvent.click(save);

    expect(await screen.findByText("new rendered")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", "/issues/7/notes/1")).toEqual({ body: "new text" });
    expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  });

  it("leaves the text alone on Cancel", async () => {
    mockFetch(base(detail));
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
    expect(screen.getByText("text 1")).toBeInTheDocument();
  });

  it("moves focus into the editor and back to the Edit button", async () => {
    mockFetch(base(detail));
    renderDrawer();

    await screen.findByText("text 1");
    const edit = within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" });
    fireEvent.click(edit);
    expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" })).toHaveFocus();
  });

  it("moves focus to Cancel of the delete question and back to the Delete button", async () => {
    mockFetch(base(detail));
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Delete comment" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(comments()[0] as HTMLElement).getByRole("button", { name: "Delete comment" })).toHaveFocus();
  });

  it("asks inline before deleting, then removes the comment", async () => {
    const fetchMock = mockFetch({
      ...base(detail),
      [`DELETE ${P}/issues/7/notes/1`]: () => json(makeDetail({ notes: [detail.notes[1] as IssueNote] })),
    });
    const confirm = vi.fn();
    vi.stubGlobal("confirm", confirm);
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Delete comment" }));
    expect(screen.getByText("Delete this comment?")).toBeInTheDocument();
    expect(sent(fetchMock, "DELETE", "/issues/7/notes/1")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByText("text 1")).toBeNull());
    expect(sent(fetchMock, "DELETE", "/issues/7/notes/1")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the comment and shows the message when the delete is refused", async () => {
    mockFetch({
      ...base(detail),
      [`DELETE ${P}/issues/7/notes/1`]: () => json({ detail: "GitLab denied this action for your account." }, 403),
    });
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Delete comment" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab denied this action");
    expect(screen.getByText("text 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Delete this comment?")).toBeNull();
  });
});

describe("older activity", () => {
  const newest = makeDetail({
    notes: [note(3, D1, { can_edit: false })],
    notes_truncated: true,
    notes_cursor: "cursor-3",
  });
  const older = { notes: [note(1, D2, { can_edit: false }), note(2, D2, { can_edit: false })], notes_truncated: false, notes_cursor: null };
  const BEFORE = `GET ${P}/issues/7/notes?before=cursor-3`;

  it("loads the previous page, merges it in order and hides the button when nothing is left", async () => {
    const fetchMock = mockFetch({ ...base(newest), [BEFORE]: () => json(older) });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Show older activity" }));

    expect(await screen.findByText("text 1")).toBeInTheDocument();
    expect(comments().map((c) => c.textContent)).toEqual([
      expect.stringContaining("text 1"),
      expect.stringContaining("text 3"),
    ]);
    expect(screen.queryByRole("button", { name: "Show older activity" })).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("before="))).toHaveLength(1);
  });

  it("shows the failure inline and lets the user retry", async () => {
    let attempts = 0;
    mockFetch({
      ...base(newest),
      [BEFORE]: () => (++attempts === 1 ? json({ detail: "GitLab request failed." }, 502) : json(older)),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Show older activity" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab request failed.");

    fireEvent.click(screen.getByRole("button", { name: "Show older activity" }));
    expect(await screen.findByText("text 1")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the loaded older notes when a write returns the newest page again", async () => {
    mockFetch({
      ...base(newest),
      [BEFORE]: () => json(older),
      [`POST ${P}/issues/7/notes`]: () => json({ ...newest, notes: [note(3, D1, { can_edit: false }), note(4, D1, { can_edit: false })] }),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Show older activity" }));
    await screen.findByText("text 1");
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "More" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await screen.findByText("text 4");
    expect(screen.getByText("text 1")).toBeInTheDocument();
    expect(screen.getByText("text 2")).toBeInTheDocument();
  });

  it("keeps the loaded older notes when an older note is edited, and shows its new text", async () => {
    const olderMine = { ...older, notes: [note(1, D2), note(2, "c".repeat(40), { can_edit: false })] };
    const fetchMock = mockFetch({
      ...base(newest),
      [BEFORE]: () => json(olderMine),
      [`PUT ${P}/issues/7/notes/1`]: () => json(newest),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Show older activity" }));
    await screen.findByText("text 1");
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "new words" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull());
    expect(comments()).toHaveLength(3);
    expect(screen.getByText("text 2")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", "/issues/7/notes/1")).toEqual({ body: "new words" });
    fireEvent.click(within(comments()[0] as HTMLElement).getByRole("button", { name: "Edit comment" }));
    expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveValue("new words");
  });

  it("puts the button after the list when the newest comes first", async () => {
    localStorage.setItem("insights_issue_activity_view", JSON.stringify({ filter: "all", order: "newest" }));
    mockFetch({ ...base(newest), [BEFORE]: () => json(older) });
    renderDrawer();

    const button = await screen.findByRole("button", { name: "Show older activity" });
    const list = document.querySelector(".issue-activity") as HTMLElement;
    expect(list.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
