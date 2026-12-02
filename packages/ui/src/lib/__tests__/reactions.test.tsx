import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import { REACTION_CHOICES, reactionTitle, toggledReactions } from "../reactions";
import type { IssueDetail, IssueItem, IssueNote, IssueReaction } from "../types";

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

const reaction = (name: string, emoji: string, users: string[], me = "me"): IssueReaction => ({
  name,
  emoji,
  count: users.length,
  users,
  mine: users.includes(me),
});

const note = (n: number, overrides: Partial<IssueNote> = {}): IssueNote => ({
  id: `gid://gitlab/Note/${n}`,
  note_id: n,
  discussion_id: `${n}`.repeat(40),
  author: BOB,
  body: `body ${n}`,
  body_html: `<p>text ${n}</p>`,
  system: false,
  created_at: `2026-01-0${n}T00:00:00Z`,
  can_edit: false,
  reactions: [],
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
    reactions: [],
    current_username: "me",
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

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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
const REACTIONS = `POST ${P}/issues/7/reactions`;
const base = (detail: IssueDetail): Record<string, Handler> => ({
  "GET /api/gitlab/user": () => json(ME),
  [`GET ${P}/issues/7`]: () => json(detail),
  [`GET ${P}/issues/7/edit`]: () => json({}, 404),
  [`POST ${P}/sync`]: () => json({ success: true }),
});

const bodiesOf = (fetchMock: ReturnType<typeof mockFetch>): unknown[] =>
  fetchMock.mock.calls
    .filter(([url, init]) => String(url) === `${P}/issues/7/reactions` && (init as RequestInit | undefined)?.method === "POST")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

function renderDrawer(onClose = vi.fn()) {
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
  return onClose;
}

const comments = () => Array.from(document.querySelectorAll<HTMLElement>(".issue-activity-comment"));
const bars = () => screen.getAllByRole("group", { name: "Reactions" });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const THUMBS = "\u{1F44D}";

describe("reaction helpers", () => {
  it("offers GitLab's eight common emoji by their GitLab names", () => {
    expect(REACTION_CHOICES.map((c) => c.name)).toEqual([
      "thumbsup", "thumbsdown", "smile", "tada", "confused", "heart", "rocket", "eyes",
    ]);
  });

  it("names who reacted in the title", () => {
    expect(reactionTitle(reaction("thumbsup", THUMBS, ["alice", "bob"]))).toBe("alice, bob reacted with :thumbsup:");
  });

  it("adds the user to an emoji, starts a new emoji last, and removes the user again", () => {
    const start = [reaction("thumbsup", THUMBS, ["bob"])];
    const added = toggledReactions(start, "thumbsup", THUMBS, "me");
    expect(added).toEqual([{ name: "thumbsup", emoji: THUMBS, count: 2, users: ["bob", "me"], mine: true }]);
    const fresh = toggledReactions(added, "tada", "T", "me");
    expect(fresh.map((r) => r.name)).toEqual(["thumbsup", "tada"]);
    expect(fresh[1]).toEqual({ name: "tada", emoji: "T", count: 1, users: ["me"], mine: true });
    expect(toggledReactions(added, "thumbsup", THUMBS, "me")).toEqual(start.map((r) => ({ ...r, mine: false })));
    expect(toggledReactions(fresh, "tada", "T", "me").map((r) => r.name)).toEqual(["thumbsup"]);
    expect(start[0]?.users).toEqual(["bob"]);
  });
});

describe("reactions in the drawer", () => {
  const withReactions = makeDetail({
    reactions: [reaction("thumbsup", THUMBS, ["bob", "me"]), reaction("tada", "T", ["bob"])],
    notes: [note(1, { reactions: [reaction("heart", "H", ["bob"])] }), note(2)],
  });

  it("shows pills under the description and each comment, pressed when they are the user's own", async () => {
    mockFetch(base(withReactions));
    renderDrawer();

    await screen.findByText("text 1");
    const [description, first, second] = bars() as [HTMLElement, HTMLElement, HTMLElement];
    const own = within(description).getByRole("button", { name: ":thumbsup: 2" });
    expect(own).toHaveAttribute("aria-pressed", "true");
    expect(own).toHaveAttribute("title", "bob, me reacted with :thumbsup:");
    expect(own).toHaveTextContent(`${THUMBS} 2`);
    expect(within(description).getByRole("button", { name: ":tada: 1" })).toHaveAttribute("aria-pressed", "false");
    expect(within(first).getByRole("button", { name: ":heart: 1" })).toHaveAttribute("title", "bob reacted with :heart:");
    expect(within(second).queryAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Add reaction"]);
    expect(within(comments()[0] as HTMLElement).getAllByRole("group", { name: "Reactions" })).toHaveLength(1);
  });

  it("toggles an emoji of the description with a POST and shows the refreshed detail, without syncing the project", async () => {
    const after = makeDetail({ ...withReactions, reactions: [reaction("thumbsup", THUMBS, ["bob"]), reaction("tada", "T", ["bob"])] });
    const fetchMock = mockFetch({ ...base(withReactions), [REACTIONS]: () => json(after) });
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(bars()[0] as HTMLElement).getByRole("button", { name: ":thumbsup: 2" }));

    const updated = await screen.findByRole("button", { name: ":thumbsup: 1" });
    expect(updated).toHaveAttribute("aria-pressed", "false");
    expect(bodiesOf(fetchMock)).toEqual([{ name: "thumbsup" }]);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === `${P}/sync`)).toBe(false);
  });

  it("sends the note id when a comment's pill is clicked", async () => {
    const fetchMock = mockFetch({ ...base(withReactions), [REACTIONS]: () => json(withReactions) });
    renderDrawer();

    await screen.findByText("text 1");
    fireEvent.click(within(bars()[1] as HTMLElement).getByRole("button", { name: ":heart: 1" }));

    await waitFor(() => expect(bodiesOf(fetchMock)).toEqual([{ name: "heart", note_id: 1 }]));
  });

  it("adds an emoji from the picker, which closes again", async () => {
    const fetchMock = mockFetch({ ...base(withReactions), [REACTIONS]: () => json(withReactions) });
    renderDrawer();

    await screen.findByText("text 1");
    const second = bars()[2] as HTMLElement;
    const trigger = within(second).getByRole("button", { name: "Add reaction" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);

    const menu = within(second).getByRole("menu", { name: "Add reaction" });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(8);
    fireEvent.click(within(menu).getByRole("menuitem", { name: ":rocket:" }));

    await waitFor(() => expect(bodiesOf(fetchMock)).toEqual([{ name: "rocket", note_id: 2 }]));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("moves through the picker with the arrow keys, and Escape closes it without closing the drawer", async () => {
    mockFetch(base(withReactions));
    const onClose = renderDrawer();

    await screen.findByText("text 1");
    const trigger = within(bars()[0] as HTMLElement).getByRole("button", { name: "Add reaction" });
    fireEvent.click(trigger);
    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();

    const press = (key: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    press("ArrowRight");
    expect(items[1]).toHaveFocus();
    press("ArrowDown");
    expect(items[5]).toHaveFocus();
    press("ArrowDown");
    expect(items[7]).toHaveFocus();
    press("ArrowRight");
    expect(items[0]).toHaveFocus();
    press("ArrowLeft");
    expect(items[7]).toHaveFocus();
    press("ArrowUp");
    expect(items[3]).toHaveFocus();
    press("ArrowUp");
    expect(items[0]).toHaveFocus();
    press("End");
    expect(items[7]).toHaveFocus();
    press("Home");
    expect(items[0]).toHaveFocus();

    press("Escape");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes the picker on a click outside it and on Tab", async () => {
    mockFetch(base(withReactions));
    renderDrawer();

    await screen.findByText("text 1");
    const trigger = within(bars()[0] as HTMLElement).getByRole("button", { name: "Add reaction" });
    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getAllByRole("menuitem")[0] as HTMLElement, { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("marks the bar busy while a toggle is in flight, without taking focus off the button that was used", async () => {
    let finish: (response: Response) => void = () => undefined;
    const fetchMock = mockFetch({
      ...base(withReactions),
      [REACTIONS]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    renderDrawer();

    await screen.findByText("text 1");
    const description = bars()[0] as HTMLElement;
    const tada = within(description).getByRole("button", { name: ":tada: 1" });
    tada.focus();
    fireEvent.click(tada);

    const busy = (name: string) => within(description).getByRole("button", { name }).getAttribute("aria-disabled");
    await waitFor(() => expect(busy(":thumbsup: 2")).toBe("true"));
    expect(busy("Add reaction")).toBe("true");
    expect(tada).toHaveFocus();
    fireEvent.click(tada);
    fireEvent.click(within(description).getByRole("button", { name: "Add reaction" }));
    expect(screen.queryByRole("menu")).toBeNull();
    finish(json(withReactions));
    await waitFor(() => expect(busy(":thumbsup: 2")).toBe("false"));
    expect(within(description).getByRole("button", { name: ":tada: 1" })).toHaveFocus();
    expect(bodiesOf(fetchMock)).toHaveLength(1);
  });

  it("shows GitLab's refusal in the bar and keeps the reactions", async () => {
    mockFetch({ ...base(withReactions), [REACTIONS]: () => json({ detail: "no_such_emoji is not a valid emoji name" }, 422) });
    renderDrawer();

    await screen.findByText("text 1");
    const description = bars()[0] as HTMLElement;
    fireEvent.click(within(description).getByRole("button", { name: ":tada: 1" }));

    expect(await within(description).findByRole("alert")).toHaveTextContent("no_such_emoji is not a valid emoji name");
    expect(within(description).getByRole("button", { name: ":tada: 1" })).toHaveAttribute("aria-disabled", "false");
  });

  it("keeps an older comment, loaded earlier, up to date with the user's own reaction", async () => {
    const older = note(1, { reactions: [reaction("heart", "H", ["bob"])] });
    const newest = makeDetail({ notes: [note(2)], notes_truncated: true, notes_cursor: "c1" });
    const fetchMock = mockFetch({
      ...base(newest),
      [`GET ${P}/issues/7/notes?before=c1`]: () => json({ notes: [older], notes_truncated: false, notes_cursor: null }),
      [REACTIONS]: () => json(newest),
    });
    renderDrawer();

    await screen.findByText("text 2");
    fireEvent.click(screen.getByRole("button", { name: "Show older activity" }));
    await screen.findByText("text 1");
    fireEvent.click(within(bars()[1] as HTMLElement).getByRole("button", { name: ":heart: 1" }));

    const mine = await screen.findByRole("button", { name: ":heart: 2" });
    expect(mine).toHaveAttribute("aria-pressed", "true");
    expect(mine).toHaveAttribute("title", "bob, me reacted with :heart:");
    expect(bodiesOf(fetchMock)).toEqual([{ name: "heart", note_id: 1 }]);
  });

  it("shows the reactions without buttons when no GitLab account is connected", async () => {
    localStorage.clear();
    mockFetch({ ...base(withReactions) });
    renderDrawer();

    await screen.findByText("text 1");
    expect(screen.queryByRole("button", { name: "Add reaction" })).toBeNull();
    const own = screen.getAllByTitle("bob, me reacted with :thumbsup:");
    expect(own).toHaveLength(1);
    expect(own[0]?.tagName).toBe("SPAN");
    expect(own[0]).toHaveAccessibleName("2 reacted with :thumbsup:");
    expect(bars()).toHaveLength(2);
  });

  it("offers no reactions on a system note", async () => {
    const system = note(1, { system: true, note_id: null, reactions: [reaction("heart", "H", ["bob"])] });
    mockFetch(base(makeDetail({ notes: [system], reactions: [] })));
    renderDrawer();

    await screen.findByText(/text 1/);
    expect(screen.queryByTitle("bob reacted with :heart:")).toBeNull();
    expect(screen.queryAllByRole("group", { name: "Reactions" })).toHaveLength(1);
  });

  it("does not show an empty bar of a comment that cannot be reacted to", async () => {
    localStorage.clear();
    mockFetch({ ...base(withReactions) });
    renderDrawer();

    await screen.findByText("text 2");
    expect(within(comments()[1] as HTMLElement).queryByRole("group", { name: "Reactions" })).toBeNull();
  });

  it("copes with a server that sends no reactions at all", async () => {
    const { reactions, current_username, ...old } = makeDetail({ notes: [note(1)] });
    void reactions;
    void current_username;
    mockFetch(base({ ...old, notes: [{ ...note(1), reactions: undefined }] } as IssueDetail));
    renderDrawer();

    await screen.findByText("text 1");
    expect(within(comments()[0] as HTMLElement).getByRole("button", { name: "Add reaction" })).toBeInTheDocument();
  });
});
