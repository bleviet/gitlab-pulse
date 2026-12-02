import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import type { IssueDetail, IssueEditState, IssueItem, IssueMember, IssueMilestone } from "../types";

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

const ADA: IssueMember = { id: 11, name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
const HOPPER: IssueMember = { id: 13, name: "Hopper Jr", username: "hopper", avatar_url: null, web_url: null };
const GRACE: IssueMember = { id: 12, name: "Grace Hopper", username: "grace", avatar_url: null, web_url: null };

function makeDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    project_id: 3,
    iid: 7,
    title: issue.title,
    state: "opened",
    web_url: issue.web_url,
    description_html: "<p>Steps to reproduce</p>",
    author: null,
    assignees: [ADA],
    labels: [{ name: "type::feature", color: "#428bca", text_color: "#ffffff" }],
    milestone: "M1",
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

const EDIT: IssueEditState = {
  description: "Steps to **reproduce**",
  updated_at: "2026-01-02T00:00:00.000Z",
  assignees: [ADA],
  milestone_id: 1,
  due_date: null,
  weight: null,
  weight_available: false,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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
const DETAIL = `GET ${P}/issues/7`;
const EDIT_ROUTE = `GET ${P}/issues/7/edit`;
const SYNC = `POST ${P}/sync`;
const USER = "GET /api/gitlab/user";
const ME = { name: "Me", username: "me", avatar_url: null, web_url: null };

function body(fetchMock: ReturnType<typeof mockFetch>, method: string, suffix: string): unknown {
  const call = fetchMock.mock.calls.find(
    ([url, init]) => String(url) === `${P}${suffix}` && (init as RequestInit | undefined)?.method === method,
  );
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : undefined;
}

/** The Edit or Preview button of one field; the comment box has its own pair. */
function viewButton(field: string, name: "Edit" | "Preview"): HTMLElement {
  return within(screen.getByRole("group", { name: `${field} view` })).getByRole("button", { name });
}

function renderDrawer(open: IssueItem = issue, issues: IssueItem[] = [issue]) {
  const onDataChanged = vi.fn();
  const onClose = vi.fn();
  const onShowIssue = vi.fn();
  render(
    <IssueDrawer
      issue={open}
      issues={issues}
      labelStyles={{}}
      palette={{}}
      onClose={onClose}
      onShowIssue={onShowIssue}
      onDataChanged={onDataChanged}
    />,
  );
  return { onDataChanged, onClose, onShowIssue };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("scoped labels in the drawer", () => {
  it("shows a scoped label as scope and value with the accessible text 'type: feature'", async () => {
    mockFetch({ [USER]: () => json(ME), [DETAIL]: () => json(makeDetail()), [EDIT_ROUTE]: () => json({}, 404) });
    renderDrawer();

    expect(await screen.findByText("type: feature")).toBeInTheDocument();
  });

  it("lets two labels of one scope be selected and sends both changes in one update", async () => {
    const labels = [
      { name: "sprint::1126", color: "#428bca", text_color: "#ffffff" },
      { name: "sprint::1226", color: "#d9534f", text_color: "#ffffff" },
      { name: "priority::1", color: "#5cb85c", text_color: "#ffffff" },
    ];
    const fetchMock = mockFetch({
      [USER]: () => json(ME),
      [DETAIL]: () => json(makeDetail({ labels: [labels[0]] })),
      [EDIT_ROUTE]: () => json({}, 404),
      [`GET ${P}/labels`]: () => json(labels),
      [`PUT ${P}/issues/7/labels`]: () => json(makeDetail({ labels })),
      [SYNC]: () => json({ success: true }),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit labels/i }));
    const next = await screen.findByRole("checkbox", { name: /sprint: 1226/ });
    expect(screen.getByRole("checkbox", { name: /sprint: 1126/ })).toBeChecked();

    fireEvent.click(next);
    expect(next).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /sprint: 1126/ })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /priority: 1/ }));
    expect(screen.getByRole("checkbox", { name: /priority: 1/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/labels")).toEqual({
      add: ["sprint::1226", "priority::1"],
      remove: [],
    });
  });
});

describe("edit controls", () => {
  it("are hidden when the server has no edit endpoint", async () => {
    mockFetch({ [USER]: () => json(ME), [DETAIL]: () => json(makeDetail()), [EDIT_ROUTE]: () => json({ detail: "Not Found" }, 404) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /edit labels/i })).toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(`${P}/issues/7/edit`, expect.anything()));
    for (const name of [/edit assignees/i, /edit milestone/i, /edit due date/i, /^close issue$/i, /edit description/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("are hidden without a token to write with, and no edit state is requested", async () => {
    localStorage.clear();
    const fetchMock = mockFetch({ [DETAIL]: () => json(makeDetail()) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit assignees/i })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/edit"))).toBe(false);
  });

  it.each([401, 403, 502])("explain a %i from the edit state instead of hiding the editors silently", async (status) => {
    mockFetch({
      [USER]: () => json(ME),
      [DETAIL]: () => json(makeDetail()),
      [EDIT_ROUTE]: () => json({ detail: "GitLab denied this action for your account." }, status),
    });
    renderDrawer();

    expect(await screen.findByText(/Editing assignees, milestone and description is unavailable: GitLab denied/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit assignees/i })).not.toBeInTheDocument();
  });

  it.each([404, 405])("stay silently hidden for a %i, a server without editors", async (status) => {
    mockFetch({ [USER]: () => json(ME), [DETAIL]: () => json(makeDetail()), [EDIT_ROUTE]: () => json({ detail: "Not Found" }, status) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(`${P}/issues/7/edit`, expect.anything()));
    expect(screen.queryByText(/is unavailable/)).not.toBeInTheDocument();
  });

  it("appear when the server answers the edit state", async () => {
    mockFetch({ [USER]: () => json(ME), [DETAIL]: () => json(makeDetail()), [EDIT_ROUTE]: () => json(EDIT) });
    renderDrawer();

    for (const name of [/edit assignees/i, /edit milestone/i, /edit due date/i, /^close issue$/i, /edit description/i]) {
      expect(await screen.findByRole("button", { name })).toBeInTheDocument();
    }
  });
});

describe("edit state loading", () => {
  const editCalls = (fetchMock: ReturnType<typeof mockFetch>) =>
    fetchMock.mock.calls.filter(([url]) => String(url) === `${P}/issues/7/edit`);

  it("is requested once, before the detail resolves, and again after a write", async () => {
    let resolveDetail: (r: Response) => void = () => {};
    const detailGate = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = mockFetch({
      [USER]: () => json(ME),
      [DETAIL]: () => detailGate,
      [EDIT_ROUTE]: () => json(EDIT),
      [`GET ${P}/members?query=`]: () => json([ADA, GRACE]),
      [`GET ${P}/labels`]: () => json([]),
      [`GET ${P}/milestones`]: () => json([]),
      [`PUT ${P}/issues/7/assignees`]: () => json(makeDetail({ assignees: [] })),
      [SYNC]: () => json({ success: true }),
    });
    renderDrawer();

    await waitFor(() => expect(editCalls(fetchMock)).toHaveLength(1));
    resolveDetail(json(makeDetail()));

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    expect(editCalls(fetchMock)).toHaveLength(1);

    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Ada Lovelace/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(editCalls(fetchMock)).toHaveLength(2));
  });
});

describe("assignee editor", () => {
  const routes = (put: Handler) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [`GET ${P}/members?query=`]: () => json([ADA, GRACE]),
    [`GET ${P}/members?query=gra`]: () => json([GRACE]),
    [`PUT ${P}/issues/7/assignees`]: put,
    [SYNC]: () => json({ success: true }),
  });

  it("selects several members and sends their ids", async () => {
    const fetchMock = mockFetch(
      routes(() => json(makeDetail({ assignees: [ADA, GRACE] }))),
    );
    const { onDataChanged } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    expect(await within(panel).findByRole("checkbox", { name: /Grace Hopper/ })).not.toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: /Ada Lovelace/ })).toBeChecked();
    const save = within(panel).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.click(within(panel).getByRole("checkbox", { name: /Grace Hopper/ }));
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole("group", { name: "Edit assignees" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/assignees")).toEqual({ assignee_ids: [12, 11], expected_assignee_ids: [11] });
    expect(screen.queryByText(/GitLab kept/)).not.toBeInTheDocument();
    await waitFor(() => expect(onDataChanged).toHaveBeenCalled());
  });

  it("sends newly ticked members first, so a plan that keeps one assignee keeps the new person", async () => {
    const fetchMock = mockFetch({
      ...routes(() => json(makeDetail({ assignees: [GRACE] }))),
      [`GET ${P}/members?query=`]: () => json([ADA, GRACE, HOPPER]),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Hopper Jr/ }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: /Grace Hopper/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/GitLab kept 1 of 3 assignees \(@grace\)/)).toBeInTheDocument();
    expect(body(fetchMock, "PUT", "/issues/7/assignees")).toEqual({ assignee_ids: [13, 12, 11], expected_assignee_ids: [11] });
  });

  it("searches the members by the typed text", async () => {
    const fetchMock = mockFetch(routes(() => json(makeDetail())));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    fireEvent.change(await screen.findByLabelText("Search project members"), { target: { value: "gra" } });

    const panel = screen.getByRole("group", { name: "Edit assignees" });
    await waitFor(() => expect(within(panel).queryByRole("checkbox", { name: /Ada Lovelace/ })).toBeNull());
    expect(within(panel).getByRole("checkbox", { name: /Grace Hopper/ })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`${P}/members?query=gra`, expect.anything());
  });

  it("unassigns with an empty list", async () => {
    const fetchMock = mockFetch(routes(() => json(makeDetail({ assignees: [] }))));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Ada Lovelace/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Edit assignees" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/assignees")).toEqual({ assignee_ids: [], expected_assignee_ids: [11] });
    expect(await screen.findByText("Unassigned")).toBeInTheDocument();
  });

  it("shows what GitLab kept when it saves fewer assignees than asked for", async () => {
    mockFetch(routes(() => json(makeDetail({ assignees: [ADA] }))));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Grace Hopper/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/GitLab kept 1 of 2 assignees \(@ada\)/)).toBeInTheDocument();
    expect(screen.getByText("@ada")).toBeInTheDocument();
  });

  it("shows a failed save and keeps the editor open", async () => {
    mockFetch(routes(() => json({ detail: "GitLab denied this action for your account." }, 403)));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit assignees/i }));
    const panel = await screen.findByRole("group", { name: "Edit assignees" });
    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Grace Hopper/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));

    expect(await within(panel).findByRole("alert")).toHaveTextContent("GitLab denied this action");
  });
});

describe("milestone editor", () => {
  const milestones: IssueMilestone[] = [
    { id: 1, title: "M1", state: "active", due_date: "2026-03-01", from_group: false },
    { id: 2, title: "Q2 Group", state: "active", due_date: null, from_group: true },
    { id: 3, title: "Old", state: "closed", due_date: null, from_group: false },
  ];
  const routes = (put: Handler) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [`GET ${P}/milestones`]: () => json(milestones),
    [`PUT ${P}/issues/7/milestone`]: put,
    [SYNC]: () => json({ success: true }),
  });

  it("lists active milestones before closed ones and sends the chosen id", async () => {
    const fetchMock = mockFetch(routes(() => json(makeDetail({ milestone: "Q2 Group" }))));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit milestone/i }));
    const select = await screen.findByRole("combobox", { name: "Milestone" });
    await waitFor(() => expect(select).toBeEnabled());
    const options = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["No milestone", "M1 (due 2026-03-01)", "Q2 Group (group)", "Old"]);
    expect(select).toHaveValue("1");

    fireEvent.change(select, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Milestone" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/milestone")).toEqual({ milestone_id: 2, expected_milestone_id: 1 });
  });

  it("clears the milestone with null", async () => {
    const fetchMock = mockFetch(routes(() => json(makeDetail({ milestone: null }))));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit milestone/i }));
    const select = await screen.findByRole("combobox", { name: "Milestone" });
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Milestone" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/milestone")).toEqual({ milestone_id: null, expected_milestone_id: 1 });
  });

  it("still lets the user clear the milestone when the list could not be loaded", async () => {
    const fetchMock = mockFetch({
      ...routes(() => json(makeDetail({ milestone: null }))),
      [`GET ${P}/milestones`]: () => json({ detail: "GitLab request failed." }, 502),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit milestone/i }));
    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    const select = screen.getByRole("combobox", { name: "Milestone" });
    expect(select).toBeEnabled();
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Milestone" })).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/milestone")).toEqual({ milestone_id: null, expected_milestone_id: 1 });
  });

  it("keeps a current milestone the list does not contain", async () => {
    mockFetch({
      ...routes(() => json(makeDetail())),
      [EDIT_ROUTE]: () => json({ ...EDIT, milestone_id: 99 }),
      [DETAIL]: () => json(makeDetail({ milestone: "Archived" })),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit milestone/i }));
    const select = await screen.findByRole("combobox", { name: "Milestone" });
    await waitFor(() => expect(within(select).getByRole("option", { name: "Archived" })).toBeInTheDocument());
    expect(select).toHaveValue("99");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("state, due date and weight", () => {
  const routes = (extra: Record<string, Handler>, edit: IssueEditState = EDIT) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(edit),
    [SYNC]: () => json({ success: true }),
    ...extra,
  });

  it("closes an open issue, then reads the edit state and syncs like the other writes", async () => {
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/state`]: () => json(makeDetail({ state: "closed" })) }),
    );
    const { onDataChanged } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Close issue" }));

    expect(await screen.findByRole("button", { name: "Reopen issue" })).toBeInTheDocument();
    expect(body(fetchMock, "PUT", "/issues/7/state")).toEqual({ state_event: "close" });
    await waitFor(() => expect(onDataChanged).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(`${P}/sync`, expect.objectContaining({ method: "POST" }));
  });

  it("reopens a closed issue", async () => {
    const fetchMock = mockFetch(
      routes({
        [DETAIL]: () => json(makeDetail({ state: "closed" })),
        [`PUT ${P}/issues/7/state`]: () => json(makeDetail({ state: "opened" })),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Reopen issue" }));

    expect(await screen.findByRole("button", { name: "Close issue" })).toBeInTheDocument();
    expect(body(fetchMock, "PUT", "/issues/7/state")).toEqual({ state_event: "reopen" });
  });

  it("shows the error when closing fails and keeps the button", async () => {
    mockFetch(routes({ [`PUT ${P}/issues/7/state`]: () => json({ detail: "GitLab denied this action for your account." }, 403) }));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Close issue" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab denied this action");
    expect(screen.getByRole("button", { name: "Close issue" })).toBeEnabled();
  });

  it("shows the live state in the header after closing", async () => {
    mockFetch(routes({ [`PUT ${P}/issues/7/state`]: () => json(makeDetail({ state: "closed" })) }));
    renderDrawer();
    const badge = () => document.querySelector(".issue-drawer-state");

    fireEvent.click(await screen.findByRole("button", { name: "Close issue" }));

    await waitFor(() => expect(badge()).toHaveTextContent("closed"));
    expect(badge()).toHaveClass("closed");
  });

  it("posts the comment first when closing with text, and labels the button accordingly", async () => {
    const note = {
      id: "n1",
      note_id: 1,
      discussion_id: "d1",
      author: ME,
      body: "Done",
      body_html: "<p>Done</p>",
      system: false,
      created_at: "2026-01-03T00:00:00Z",
      can_edit: true,
    };
    const calls: string[] = [];
    mockFetch(
      routes({
        [`POST ${P}/issues/7/notes`]: () => {
          calls.push("note");
          return json(makeDetail({ notes: [note] }));
        },
        [`PUT ${P}/issues/7/state`]: () => {
          calls.push("state");
          return json(makeDetail({ state: "closed", notes: [note] }));
        },
      }),
    );
    renderDrawer();

    const textarea = await screen.findByRole("textbox", { name: "Comment" });
    fireEvent.change(textarea, { target: { value: "Done" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment & close issue" }));

    expect(await screen.findByRole("button", { name: "Reopen issue" })).toBeInTheDocument();
    expect(calls).toEqual(["note", "state"]);
    expect(textarea).toHaveValue("");
    expect(screen.getByText("Done", { selector: "p" })).toBeInTheDocument();
  });

  it("keeps the posted comment and says the issue was not closed when the state change fails", async () => {
    mockFetch(
      routes({
        [`POST ${P}/issues/7/notes`]: () => json(makeDetail()),
        [`PUT ${P}/issues/7/state`]: () => json({ detail: "GitLab denied this action for your account." }, 403),
      }),
    );
    renderDrawer();

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "Done" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment & close issue" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Comment posted, but the issue was not changed");
    expect(screen.getByRole("button", { name: "Close issue" })).toBeEnabled();
  });

  it("shows None for a missing due date and sets one with Apply", async () => {
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/due-date`]: () => json(makeDetail()) }),
    );
    renderDrawer();

    const row = (await screen.findByText("Due date")).nextElementSibling as HTMLElement;
    expect(within(row).getByText("None")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: /edit due date/i }));
    const input = await screen.findByLabelText("Due date");
    expect(input).toHaveAttribute("type", "date");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "2030-05-06" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(screen.queryByLabelText("Due date")).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/due-date")).toEqual({ due_date: "2030-05-06", expected_due_date: null });
  });

  it("shows the current due date and clears it with null", async () => {
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/due-date`]: () => json(makeDetail()) }, { ...EDIT, due_date: "2030-05-06" }),
    );
    renderDrawer();

    const row = (await screen.findByText("Due date")).nextElementSibling as HTMLElement;
    expect(row).toHaveTextContent("May 6, 2030");
    fireEvent.click(within(row).getByRole("button", { name: /edit due date/i }));
    expect(await screen.findByLabelText("Due date")).toHaveValue("2030-05-06");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(screen.queryByLabelText("Due date")).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/due-date")).toEqual({ due_date: null, expected_due_date: "2030-05-06" });
  });

  it("closes the due date editor with Cancel without writing", async () => {
    const fetchMock = mockFetch(routes({}));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit due date/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Due date")).toBeNull();
    expect(body(fetchMock, "PUT", "/issues/7/due-date")).toBeUndefined();
  });

  it("hides the weight row when GitLab sends no weight", async () => {
    mockFetch(routes({}));
    renderDrawer();

    await screen.findByText("Due date");
    expect(screen.queryByText("Weight")).toBeNull();
    expect(screen.queryByRole("button", { name: /edit weight/i })).toBeNull();
  });

  it("shows None for an unset weight and sets zero or more with Apply", async () => {
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/weight`]: () => json(makeDetail()) }, { ...EDIT, weight_available: true }),
    );
    renderDrawer();

    const row = (await screen.findByText("Weight")).nextElementSibling as HTMLElement;
    expect(within(row).getByText("None")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: /edit weight/i }));
    const input = await screen.findByLabelText("Weight");
    expect(input).toHaveAttribute("type", "number");
    fireEvent.change(input, { target: { value: "-1" } });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(screen.queryByLabelText("Weight")).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/weight")).toEqual({ weight: 0, expected_weight: null });
  });

  it("shows the current weight and clears it with null", async () => {
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/weight`]: () => json(makeDetail()) }, { ...EDIT, weight: 5, weight_available: true }),
    );
    renderDrawer();

    const row = (await screen.findByText("Weight")).nextElementSibling as HTMLElement;
    expect(row).toHaveTextContent("5");
    fireEvent.click(within(row).getByRole("button", { name: /edit weight/i }));
    expect(await screen.findByLabelText("Weight")).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(screen.queryByLabelText("Weight")).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/weight")).toEqual({ weight: null, expected_weight: 5 });
  });

  it("shows a failed weight write inside the editor", async () => {
    mockFetch(
      routes(
        { [`PUT ${P}/issues/7/weight`]: () => json({ detail: "GitLab denied this action for your account." }, 403) },
        { ...EDIT, weight_available: true },
      ),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit weight/i }));
    fireEvent.change(await screen.findByLabelText("Weight"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    const panel = screen.getByRole("group", { name: "Edit weight" });
    expect(await within(panel).findByRole("alert")).toHaveTextContent("GitLab denied this action");
  });
});

describe("title editor", () => {
  const routes = (extra: Record<string, Handler> = {}) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [SYNC]: () => json({ success: true }),
    ...extra,
  });
  const PUT_TITLE = `PUT ${P}/issues/7/title`;
  const heading = () => screen.getByRole("heading", { level: 2 });

  it("offers Edit title only where the edit endpoint works", async () => {
    mockFetch(routes({ [EDIT_ROUTE]: () => json({ detail: "Not Found" }, 404) }));
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(`${P}/issues/7/edit`, expect.anything()));
    expect(screen.queryByRole("button", { name: "Edit title" })).toBeNull();
  });

  it("starts from the current title, keeps Save off until the text changes, and shows the new title after saving", async () => {
    const fetchMock = mockFetch(routes({ [PUT_TITLE]: () => json(makeDetail({ title: "Login fails on Firefox" })) }));
    const { onDataChanged } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    const input = screen.getByLabelText("Title");
    expect(input).toHaveValue("Login fails on Safari");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "   " } });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "  Login fails on Firefox " } });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    expect(body(fetchMock, "PUT", "/issues/7/title")).toEqual({ title: "Login fails on Firefox", expected_title: "Login fails on Safari" });
    expect(heading()).toHaveTextContent("Login fails on Firefox");
    expect(screen.getByRole("button", { name: "Edit title" })).toHaveFocus();
    await waitFor(() => expect(onDataChanged).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(`${P}/sync`, expect.objectContaining({ method: "POST" }));
  });

  it("saves on Enter", async () => {
    const fetchMock = mockFetch(routes({ [PUT_TITLE]: () => json(makeDetail({ title: "Renamed" })) }));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    const input = screen.getByLabelText("Title");
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(heading()).toHaveTextContent("Renamed"));
    expect(body(fetchMock, "PUT", "/issues/7/title")).toEqual({ title: "Renamed", expected_title: "Login fails on Safari" });
  });

  it("cancels on Escape and on Cancel without writing or closing the drawer", async () => {
    const fetchMock = mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Changed" } });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));

    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    expect(heading()).toHaveTextContent("Login fails on Safari");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Edit title" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(body(fetchMock, "PUT", "/issues/7/title")).toBeUndefined();
  });

  it("shows a failed save inside the editor and keeps the typed text", async () => {
    mockFetch(routes({ [PUT_TITLE]: () => json({ detail: "GitLab denied this action for your account." }, 403) }));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab denied this action");
    expect(screen.getByLabelText("Title")).toHaveValue("Renamed");
    expect(screen.getByLabelText("Title")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("does not save on Enter while an input method is composing", async () => {
    const fetchMock = mockFetch(routes({ [PUT_TITLE]: () => json(makeDetail({ title: "Renamed" })) }));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    const input = screen.getByLabelText("Title");
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });

    expect(body(fetchMock, "PUT", "/issues/7/title")).toBeUndefined();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(body(fetchMock, "PUT", "/issues/7/title")).toEqual({ title: "Renamed", expected_title: "Login fails on Safari" }));
  });
});

describe("issue links in the drawer", () => {
  const GL = "https://gitlab.example.com/g/p/-";
  const issue20 = { ...issue, id: 1020, iid: 20, title: "Other issue 20", web_url: `${GL}/issues/20` } as IssueItem;
  const task30 = { ...issue, id: 1030, iid: 30, title: "Task 30", web_url: `${GL}/work_items/30` } as IssueItem;
  const all = [issue, issue20, task30];
  const html = (
    `<p><a href="${GL}/issues/20" data-issue="1020">#20</a> ` +
    `<a href="${GL}/issues/20?foo=1#note_5">with query</a> ` +
    `<a href="${GL}/work_items/20">as work item</a> ` +
    `<a href="${GL}/issues/30">task as issue</a> ` +
    `<a href="${GL}/work_items/30/">task as work item</a> ` +
    `<a href="${GL}/issues/999">unknown issue</a> ` +
    `<a href="${GL}/merge_requests/20">a merge request</a> ` +
    `<a href="https://example.org/-/issues/20">elsewhere</a> ` +
    `<a href="${GL}/issues/999" data-issue="1020">stale url, known id</a></p>`
  );
  const open = async (description = html, notes: IssueDetail["notes"] = []) => {
    mockFetch({
      [USER]: () => json(ME),
      [DETAIL]: () => json(makeDetail({ description_html: description, notes })),
      [EDIT_ROUTE]: () => json({ detail: "Not Found" }, 404),
    });
    const rendered = renderDrawer(issue, all);
    await screen.findByText("#20");
    return rendered;
  };
  const click = (name: string, init: MouseEventInit = {}) =>
    fireEvent.click(screen.getByRole("link", { name }), init);

  it("opens the issue named by data-issue in the drawer instead of GitLab", async () => {
    const { onShowIssue } = await open();

    expect(click("#20")).toBe(false);
    expect(onShowIssue).toHaveBeenCalledWith(1020);
  });

  it("matches /-/issues/ and /-/work_items/ URLs alike and ignores query and hash", async () => {
    const { onShowIssue } = await open();

    for (const name of ["with query", "as work item"]) {
      expect(click(name), name).toBe(false);
      expect(onShowIssue).toHaveBeenLastCalledWith(1020);
    }
    for (const name of ["task as issue", "task as work item"]) {
      expect(click(name), name).toBe(false);
      expect(onShowIssue).toHaveBeenLastCalledWith(1030);
    }
    expect(onShowIssue).toHaveBeenCalledTimes(4);
  });

  it("prefers data-issue over the URL", async () => {
    const { onShowIssue } = await open();

    click("stale url, known id");

    expect(onShowIssue).toHaveBeenCalledWith(1020);
  });

  it("leaves an unknown issue, other links and another host to the browser", async () => {
    const { onShowIssue } = await open();

    for (const name of ["unknown issue", "a merge request", "elsewhere"]) {
      expect(click(name), name).toBe(true);
    }
    expect(onShowIssue).not.toHaveBeenCalled();
  });

  it("does not intercept a modified or non-primary click", async () => {
    const { onShowIssue } = await open();

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(click("#20", init), JSON.stringify(init)).toBe(true);
    }
    expect(onShowIssue).not.toHaveBeenCalled();
  });

  it("works for links in comments", async () => {
    const note = {
      id: "n1",
      note_id: 1,
      discussion_id: "d1",
      author: ME,
      body: "See #30",
      body_html: `<p>See <a href="${GL}/issues/30">task 30 in a comment</a></p>`,
      system: false,
      created_at: "2026-01-03T00:00:00Z",
      can_edit: false,
    };
    const { onShowIssue } = await open(html, [note]);

    click("task 30 in a comment");

    expect(onShowIssue).toHaveBeenCalledWith(1030);
  });

  it("leaves links to the open issue itself, such as #note_123, to the browser", async () => {
    const self = `<p><a href="${GL}/issues/7#note_123">a comment</a> <a href="${GL}/work_items/7">self as work item</a> <a href="${GL}/issues/20">#20</a></p>`;
    const { onShowIssue } = await open(self);

    expect(click("a comment")).toBe(true);
    expect(click("self as work item")).toBe(true);
    expect(onShowIssue).not.toHaveBeenCalled();
  });

  it("leaves links in the comment and description previews alone, so unsaved text is not lost", async () => {
    mockFetch({
      [USER]: () => json(ME),
      [DETAIL]: () => json(makeDetail()),
      [EDIT_ROUTE]: () => json(EDIT),
      [`POST ${P}/markdown`]: () => json({ html: `<p><a href="${GL}/issues/20" data-issue="1020">see 20</a></p>` }),
    });
    const { onShowIssue } = renderDrawer(issue, all);

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "#20" } });
    fireEvent.click(viewButton("Comment", "Preview"));
    expect(fireEvent.click(await within(await screen.findByLabelText("Comment preview")).findByRole("link"))).toBe(true);

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.click(viewButton("Description", "Preview"));
    expect(fireEvent.click(await within(await screen.findByLabelText("Description preview")).findByRole("link"))).toBe(true);

    expect(onShowIssue).not.toHaveBeenCalled();
  });

  it("keeps Open in GitLab in the header pointing at GitLab", async () => {
    const { onShowIssue } = await open();

    expect(fireEvent.click(screen.getByRole("link", { name: /Open in GitLab/ }))).toBe(true);
    expect(onShowIssue).not.toHaveBeenCalled();
  });
});

describe("linked items and child items", () => {
  const other = (iid: number, extra: Partial<IssueItem> = {}): IssueItem =>
    ({ ...issue, id: 1000 + iid, iid, title: `Other issue ${iid}`, ...extra }) as IssueItem;
  const routes = (extra: Record<string, Handler> = {}, detail: IssueDetail = makeDetail(), edit = EDIT) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(detail),
    [EDIT_ROUTE]: () => json(edit),
    [SYNC]: () => json({ success: true }),
    ...extra,
  });
  const options = () => within(screen.getByRole("listbox")).getAllByRole("option");
  const link = (id: number, iid: number, type: string) => ({
    issue_link_id: id,
    project_id: 3,
    iid,
    title: `Other issue ${iid}`,
    state: "opened",
    web_url: null,
    reference: `g/p#${iid}`,
    link_type: type,
  });

  it("offers Add and remove buttons only when the issue can be edited", async () => {
    mockFetch(routes({ [EDIT_ROUTE]: () => json({ detail: "Not Found" }, 404) }, makeDetail({ linked_items: [link(9, 20, "relates_to")] })));
    renderDrawer(issue, [issue, other(20)]);

    expect(await screen.findByText("Other issue 20")).toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(`${P}/issues/7/edit`, expect.anything()));
    expect(screen.queryByRole("button", { name: "Add linked item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add child item" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove link to/ })).toBeNull();
  });

  it("shows no Child items card on a task, but keeps Linked items", async () => {
    mockFetch(routes({}, makeDetail({ linked_items: [link(9, 20, "relates_to")] })));
    const task = { ...issue, work_item_type: "Task", issue_type: "Task" } as IssueItem;
    renderDrawer(task, [task, other(20)]);

    expect(await screen.findByText("Other issue 20")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Add linked item" })).toBeInTheDocument();
    expect(screen.queryByText("Child items")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add child item" })).toBeNull();
  });

  it("shows the Child items card and Add child item on an issue", async () => {
    mockFetch(routes());
    renderDrawer(issue, [issue, other(20)]);

    expect(await screen.findByRole("button", { name: "Add child item" })).toBeInTheDocument();
    expect(screen.getByText("Child items")).toBeInTheDocument();
  });

  it("links an issue chosen with the keyboard, with the chosen type, then syncs", async () => {
    const fetchMock = mockFetch(
      routes({ [`POST ${P}/issues/7/links`]: () => json(makeDetail({ linked_items: [link(9, 21, "blocks")] })) }),
    );
    const { onDataChanged } = renderDrawer(issue, [issue, other(20), other(21)]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Link type" }), { target: { value: "blocks" } });
    const picker = screen.getByRole("combobox", { name: "Issue to link" });
    fireEvent.focus(picker);
    expect(options()).toHaveLength(2);
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(picker).toHaveValue("#21 Other issue 21");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Add linked item" })).toBeNull());
    expect(body(fetchMock, "POST", "/issues/7/links")).toEqual({
      target_project_id: 3,
      target_issue_iid: 21,
      link_type: "blocks",
    });
    expect(await screen.findByRole("button", { name: "Remove link to #21" })).toBeInTheDocument();
    await waitFor(() => expect(onDataChanged).toHaveBeenCalled());
  });

  it("matches #iid, iid and title, leaves out the issue itself and linked issues, and shows at most eight", async () => {
    const many = Array.from({ length: 12 }, (_, i) => other(30 + i));
    mockFetch(routes({}, makeDetail({ linked_items: [link(9, 30, "relates_to")] })));
    renderDrawer(issue, [issue, ...many]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    const picker = screen.getByRole("combobox", { name: "Issue to link" });
    fireEvent.focus(picker);
    expect(options()).toHaveLength(8);
    expect(options().map((o) => o.textContent)).not.toContain("#30Other issue 30");
    expect(options().map((o) => o.textContent)).not.toContain("#7Login fails on Safari");

    fireEvent.change(picker, { target: { value: "#41" } });
    expect(options().map((o) => o.textContent)).toEqual(["#41Other issue 41"]);
    fireEvent.change(picker, { target: { value: "issue 35" } });
    expect(options().map((o) => o.textContent)).toEqual(["#35Other issue 35"]);
    fireEvent.change(picker, { target: { value: "zzz" } });
    expect(screen.getByText("No matching issues.")).toBeInTheDocument();
  });

  it("tags an issue of another project with its project id", async () => {
    mockFetch(routes());
    renderDrawer(issue, [issue, other(20, { project_id: 4 })]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    fireEvent.focus(screen.getByRole("combobox", { name: "Issue to link" }));

    expect(options()).toHaveLength(1);
    expect(options()[0]).toHaveTextContent("#20Other issue 20 (project 4)");
  });

  it("shows GitLab's refusal of a link inside the form and keeps it open", async () => {
    mockFetch(
      routes({
        [`POST ${P}/issues/7/links`]: () => json({ detail: "Blocked issues not available for current license" }, 422),
      }),
    );
    renderDrawer(issue, [issue, other(20)]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    const picker = screen.getByRole("combobox", { name: "Issue to link" });
    fireEvent.focus(picker);
    fireEvent.mouseDown(options()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));

    const form = screen.getByRole("group", { name: "Add linked item" });
    expect(await within(form).findByRole("alert")).toHaveTextContent("Blocked issues not available for current license");
    expect(screen.getByRole("button", { name: "Add link" })).toBeEnabled();
  });

  it("removes a link by its link id", async () => {
    const fetchMock = mockFetch(
      routes(
        { [`DELETE ${P}/issues/7/links/9`]: () => json(makeDetail({ linked_items: [] })) },
        makeDetail({ linked_items: [link(9, 20, "relates_to")] }),
      ),
    );
    renderDrawer(issue, [issue, other(20)]);

    fireEvent.click(await screen.findByRole("button", { name: "Remove link to #20" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove link to #20" })).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith(`${P}/issues/7/links/9`, expect.objectContaining({ method: "DELETE" }));
  });

  it("creates a task under the issue from a title", async () => {
    const fetchMock = mockFetch(
      routes({ [`POST ${P}/issues/7/children/new`]: () => json(makeDetail()) }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Add child item" }));
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), { target: { value: "  Write docs " } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Add child item" })).toBeNull());
    expect(body(fetchMock, "POST", "/issues/7/children/new")).toEqual({ title: "Write docs" });
  });

  it("offers only tasks of the same project that have no parent, and adds the chosen one", async () => {
    const open = { ...issue, child_ids: [21] } as IssueItem;
    const task = (iid: number, extra: Partial<IssueItem> = {}) => other(iid, { work_item_type: "Task", ...extra });
    const fetchMock = mockFetch(routes({ [`POST ${P}/issues/7/children`]: () => json(makeDetail()) }));
    renderDrawer(open, [
      open,
      other(20),
      task(21, { parent_id: 7 }),
      task(22, { parent_id: 20 }),
      task(23),
      task(24, { project_id: 4 }),
      other(25, { work_item_type: "ISSUE", issue_type: "Task" }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Add child item" }));
    fireEvent.click(screen.getByRole("button", { name: "Existing" }));
    const picker = screen.getByRole("combobox", { name: "Task to add" });
    fireEvent.focus(picker);
    expect(options().map((o) => o.textContent)).toEqual(["#23Other issue 23", "#25Other issue 25"]);
    fireEvent.change(picker, { target: { value: "zzz" } });
    expect(screen.getByText("No matching issues.").closest("[role=listbox]")).toBeNull();
    fireEvent.change(picker, { target: { value: "23" } });
    fireEvent.mouseDown(options()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Add child item" })).toBeNull());
    expect(body(fetchMock, "POST", "/issues/7/children")).toEqual({ child_iid: 23 });
  });

  it("uses a compact switch between a new task and an existing one", async () => {
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Add child item" }));
    const choice = screen.getByRole("group", { name: "Child item source" });
    expect(choice).toHaveClass("insights-segmented", "compact");
    expect(within(choice).getByRole("button", { name: "New task" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(choice).getByRole("button", { name: "Existing" }));
    expect(within(choice).getByRole("button", { name: "Existing" })).toHaveAttribute("aria-pressed", "true");
  });

  it("explains that blocking links need Premium when GitLab Free answers with its invalid link_type wording", async () => {
    mockFetch(
      routes({
        [`POST ${P}/issues/7/links`]: () => json({ detail: "link_type does not have a valid value" }, 422),
      }),
    );
    renderDrawer(issue, [issue, other(20)]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Link type" }), { target: { value: "is_blocked_by" } });
    fireEvent.focus(screen.getByRole("combobox", { name: "Issue to link" }));
    fireEvent.mouseDown(options()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));

    const form = screen.getByRole("group", { name: "Add linked item" });
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Blocks and Is blocked by links need GitLab Premium or Ultimate.",
    );
  });

  it("keeps GitLab's text for that message on a plain relates-to link", async () => {
    mockFetch(
      routes({
        [`POST ${P}/issues/7/links`]: () => json({ detail: "link_type does not have a valid value" }, 422),
      }),
    );
    renderDrawer(issue, [issue, other(20)]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    fireEvent.focus(screen.getByRole("combobox", { name: "Issue to link" }));
    fireEvent.mouseDown(options()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));

    const form = screen.getByRole("group", { name: "Add linked item" });
    expect(await within(form).findByRole("alert")).toHaveTextContent("link_type does not have a valid value");
  });

  it("shows GitLab's message when a child cannot be added", async () => {
    mockFetch(
      routes({
        [`POST ${P}/issues/7/children/new`]: () => json({ detail: "Title can't be blank" }, 422),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Add child item" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const form = screen.getByRole("group", { name: "Add child item" });
    expect(await within(form).findByRole("alert")).toHaveTextContent("Title can't be blank");
  });

  it("removes a child item", async () => {
    const open = { ...issue, child_ids: [21] } as IssueItem;
    const fetchMock = mockFetch(routes({ [`DELETE ${P}/issues/7/children/21`]: () => json(makeDetail()) }));
    renderDrawer(open, [open, other(21)]);

    fireEvent.click(await screen.findByRole("button", { name: "Remove #21 from child items" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`${P}/issues/7/children/21`, expect.objectContaining({ method: "DELETE" })),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${P}/sync`, expect.anything()));
  });

  it("shows why a removal failed under the list", async () => {
    mockFetch(
      routes(
        { [`DELETE ${P}/issues/7/links/9`]: () => json({ detail: "GitLab denied this action for your account." }, 403) },
        makeDetail({ linked_items: [link(9, 20, "relates_to")] }),
      ),
    );
    renderDrawer(issue, [issue, other(20)]);

    fireEvent.click(await screen.findByRole("button", { name: "Remove link to #20" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab denied this action");
  });
});

describe("description editor", () => {
  const routes = (put: Handler, extra: Record<string, Handler> = {}) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [`PUT ${P}/issues/7/description`]: put,
    [SYNC]: () => json({ success: true }),
    ...extra,
  });

  it("starts from the raw Markdown, previews it through GitLab and saves with the loaded updated_at", async () => {
    const fetchMock = mockFetch(
      routes(() => json(makeDetail({ description_html: "<p>New text</p>" })), {
        [`POST ${P}/markdown`]: () => json({ html: "<p>Rendered <strong>New</strong> text</p>" }),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const textarea = await screen.findByRole("textbox", { name: "Description" });
    expect(textarea).toHaveValue("Steps to **reproduce**");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.change(textarea, { target: { value: "New **text**" } });
    fireEvent.click(viewButton("Description", "Preview"));
    expect(await screen.findByText("New", { selector: "strong" })).toBeInTheDocument();
    expect(body(fetchMock, "POST", "/markdown")).toEqual({ text: "New **text**" });
    expect(screen.queryByRole("textbox", { name: "Description" })).not.toBeInTheDocument();

    fireEvent.click(viewButton("Description", "Edit"));
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("New **text**");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("New text")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Edit description" })).not.toBeInTheDocument();
    expect(body(fetchMock, "PUT", "/issues/7/description")).toEqual({
      description: "New **text**",
      updated_at: "2026-01-02T00:00:00.000Z",
    });
  });

  it("sanitizes the preview like the description", async () => {
    mockFetch(
      routes(() => json(makeDetail()), {
        [`POST ${P}/markdown`]: () => json({ html: '<p>safe</p><img src="x" onerror="alert(1)"><script>alert(1)</script>' }),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Description" }), { target: { value: "x" } });
    fireEvent.click(viewButton("Description", "Preview"));

    const preview = await screen.findByLabelText("Description preview");
    await waitFor(() => expect(preview).toHaveTextContent("safe"));
    expect(preview.querySelector("script")).toBeNull();
    expect(preview.querySelector("[onerror]")).toBeNull();
  });

  it("does not treat line endings as a change", async () => {
    mockFetch(
      routes(() => json(makeDetail()), {
        [EDIT_ROUTE]: () => json({ ...EDIT, description: "line one\r\nline two" }),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const textarea = await screen.findByRole("textbox", { name: "Description" });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.change(textarea, { target: { value: "line one\nline two" } });
    expect(save).toBeDisabled();
    fireEvent.change(textarea, { target: { value: "line one\nline 2" } });
    expect(save).toBeEnabled();
  });

  it("discards the draft on Cancel without a request", async () => {
    const fetchMock = mockFetch(routes(() => json(makeDetail())));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Description" }), { target: { value: "draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("group", { name: "Edit description" })).not.toBeInTheDocument();
    expect(screen.getByText("Steps to reproduce")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /edit description/i }));
    expect(await screen.findByRole("textbox", { name: "Description" })).toHaveValue("Steps to **reproduce**");
  });

  it("shows the conflict message and reloads the issue on request", async () => {
    let detailCalls = 0;
    mockFetch(
      routes(
        () =>
          json(
            { detail: "This issue was changed in GitLab since you opened it. Reload to see the latest version." },
            409,
          ),
        {
          [DETAIL]: () => {
            detailCalls += 1;
            return json(makeDetail({ description_html: detailCalls > 1 ? "<p>Changed by someone</p>" : "<p>Steps to reproduce</p>" }));
          },
        },
      ),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Description" }), { target: { value: "mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This issue was changed in GitLab since you opened it. Reload to see the latest version.",
    );
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("mine");

    fireEvent.click(within(alert).getByRole("button", { name: "Reload" }));
    expect(await screen.findByText("Changed by someone")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Edit description" })).not.toBeInTheDocument();
  });

  it("shows a preview error without losing the draft", async () => {
    mockFetch(
      routes(() => json(makeDetail()), {
        [`POST ${P}/markdown`]: () => json({ detail: "GitLab request failed." }, 502),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Description" }), { target: { value: "draft" } });
    fireEvent.click(viewButton("Description", "Preview"));

    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    fireEvent.click(viewButton("Description", "Edit"));
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("draft");
  });
});

describe("comment box", () => {
  const NOTES = `POST ${P}/issues/7/notes`;
  const MARKDOWN = `POST ${P}/markdown`;
  const COMMENT_DRAFT = "insights_draft_comment:3:7";
  const DESCRIPTION_DRAFT = "insights_draft_description:3:7";
  const draftValue = (text: string, updatedAt = EDIT.updated_at) => JSON.stringify({ text, updatedAt });
  const draftText = () => {
    const raw = localStorage.getItem(DESCRIPTION_DRAFT);
    return raw === null ? null : (JSON.parse(raw) as { text: string }).text;
  };

  const routes = (extra: Record<string, Handler> = {}) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [NOTES]: () => json(makeDetail()),
    [SYNC]: () => json({ success: true }),
    ...extra,
  });

  it("previews the comment through GitLab and keeps the text when switching back", async () => {
    const fetchMock = mockFetch(
      routes({ [MARKDOWN]: () => json({ html: "<p>Rendered <strong>note</strong></p>" }) }),
    );
    renderDrawer();

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "a **note**" } });
    fireEvent.click(viewButton("Comment", "Preview"));

    expect(await screen.findByText("note", { selector: "strong" })).toBeInTheDocument();
    expect(body(fetchMock, "POST", "/markdown")).toEqual({ text: "a **note**" });
    expect(screen.queryByRole("textbox", { name: "Comment" })).not.toBeInTheDocument();

    fireEvent.click(viewButton("Comment", "Edit"));
    expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue("a **note**");
  });

  it("restores a saved comment draft, saves changes and removes the draft when emptied", async () => {
    localStorage.setItem(COMMENT_DRAFT, "half a thought");
    mockFetch(routes());
    renderDrawer();

    const textarea = await screen.findByRole("textbox", { name: "Comment" });
    expect(textarea).toHaveValue("half a thought");

    fireEvent.change(textarea, { target: { value: "a whole thought" } });
    expect(localStorage.getItem(COMMENT_DRAFT)).toBe("a whole thought");

    fireEvent.change(textarea, { target: { value: "" } });
    expect(localStorage.getItem(COMMENT_DRAFT)).toBeNull();
  });

  it("removes the comment draft once the comment is posted", async () => {
    mockFetch(routes());
    renderDrawer();

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "Looks good" } });
    expect(localStorage.getItem(COMMENT_DRAFT)).toBe("Looks good");
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue(""));
    expect(localStorage.getItem(COMMENT_DRAFT)).toBeNull();
  });

  it("keeps the comment draft when posting fails", async () => {
    mockFetch(routes({ [NOTES]: () => json({ detail: "GitLab request failed." }, 502) }));
    renderDrawer();

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "Looks good" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    expect(localStorage.getItem(COMMENT_DRAFT)).toBe("Looks good");
  });

  it("offers a restored description draft, saves edits to it and discards it on request", async () => {
    localStorage.setItem(DESCRIPTION_DRAFT, draftValue("Unsaved **text**"));
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const textarea = await screen.findByRole("textbox", { name: "Description" });
    expect(textarea).toHaveValue("Unsaved **text**");
    expect(screen.getByText(/Restored unsaved draft\./)).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "Unsaved **text** more" } });
    expect(draftText()).toBe("Unsaved **text** more");

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(textarea).toHaveValue("Steps to **reproduce**");
    expect(localStorage.getItem(DESCRIPTION_DRAFT)).toBeNull();
    expect(screen.queryByText(/Restored unsaved draft\./)).not.toBeInTheDocument();
  });

  it("shows no restore note when the draft equals the description, and removes the draft on Cancel", async () => {
    localStorage.setItem(DESCRIPTION_DRAFT, draftValue("Steps to **reproduce**"));
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    await screen.findByRole("textbox", { name: "Description" });
    expect(screen.queryByText(/Restored unsaved draft\./)).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(localStorage.getItem(DESCRIPTION_DRAFT)).toBeNull();
  });

  it("treats a draft in an unreadable format as no draft", async () => {
    localStorage.setItem(DESCRIPTION_DRAFT, "plain text from an older version");
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));

    expect(await screen.findByRole("textbox", { name: "Description" })).toHaveValue("Steps to **reproduce**");
    expect(screen.queryByText(/Restored unsaved draft\./)).not.toBeInTheDocument();
  });

  it("saves a restored draft against the updated_at it was written for, so a GitLab change conflicts", async () => {
    localStorage.setItem(DESCRIPTION_DRAFT, draftValue("Unsaved **text**", "2025-12-31T00:00:00.000Z"));
    const fetchMock = mockFetch(
      routes({
        [`PUT ${P}/issues/7/description`]: () => json({ detail: "The issue changed in GitLab." }, 409),
      }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    await screen.findByRole("textbox", { name: "Description" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(body(fetchMock, "PUT", "/issues/7/description")).toEqual({
      description: "Unsaved **text**",
      updated_at: "2025-12-31T00:00:00.000Z",
    });
  });

  it("follows the loaded updated_at when a restored draft was written against it", async () => {
    localStorage.setItem(DESCRIPTION_DRAFT, draftValue("Unsaved **text**"));
    const fetchMock = mockFetch(
      routes({ [`PUT ${P}/issues/7/description`]: () => json(makeDetail()) }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    await screen.findByRole("textbox", { name: "Description" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(body(fetchMock, "PUT", "/issues/7/description")).toEqual({
      description: "Unsaved **text**",
      updated_at: EDIT.updated_at,
    }));
  });

  it("removes the description draft after a successful save", async () => {
    mockFetch(
      routes({ [`PUT ${P}/issues/7/description`]: () => json(makeDetail()) }),
    );
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Description" }), { target: { value: "new" } });
    expect(draftText()).toBe("new");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Edit description" })).not.toBeInTheDocument());
    await waitFor(() => expect(localStorage.getItem(DESCRIPTION_DRAFT)).toBeNull());
  });

  it("reloads the edit state and syncs after a comment with a quick action", async () => {
    let editReads = 0;
    const fetchMock = mockFetch(
      routes({
        [EDIT_ROUTE]: () => {
          editReads += 1;
          return json(editReads === 1 ? EDIT : { ...EDIT, milestone_id: null });
        },
        [NOTES]: () => json(makeDetail({ state: "closed", milestone: null })),
      }),
    );
    const { onDataChanged } = renderDrawer();

    fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), {
      target: { value: "Done here\n/close\n/remove_milestone" },
    });
    await waitFor(() => expect(editReads).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => expect(editReads).toBe(2));
    await waitFor(() => expect(onDataChanged).toHaveBeenCalledTimes(1));
    expect(body(fetchMock, "POST", "/issues/7/notes")).toEqual({ body: "Done here\n/close\n/remove_milestone" });
    expect(fetchMock.mock.calls.some(([url]) => String(url) === `${P}/sync`)).toBe(true);
  });
});

describe("editor focus", () => {
  const routes = {
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [`GET ${P}/labels`]: () => json([]),
    [`GET ${P}/members?query=`]: () => json([ADA]),
    [`GET ${P}/milestones`]: () => json([]),
  };

  it.each([
    [/edit labels/i, "Filter labels"],
    [/edit assignees/i, "Search project members"],
    [/edit milestone/i, "Milestone"],
    [/edit due date/i, "Due date"],
  ])("puts the cursor in the first field after %s", async (button, field) => {
    mockFetch(routes);
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: button }));
    await waitFor(() => expect(screen.getByLabelText(field)).toHaveFocus());
  });
});

describe("Escape in the editors", () => {
  const ESC = { key: "Escape" };
  const routes = (extra: Record<string, Handler> = {}) => ({
    [USER]: () => json(ME),
    [DETAIL]: () => json(makeDetail()),
    [EDIT_ROUTE]: () => json(EDIT),
    [`GET ${P}/labels`]: () => json([{ name: "bug", color: "#d9534f", text_color: "#ffffff" }]),
    [`GET ${P}/members?query=`]: () => json([ADA, GRACE]),
    [`GET ${P}/milestones`]: () => json([]),
    [SYNC]: () => json({ success: true }),
    ...extra,
  });
  const writes = (fetchMock: ReturnType<typeof mockFetch>) =>
    fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method !== undefined && (init as RequestInit).method !== "GET");

  it.each([
    [/edit assignees/i, "Search project members"],
    [/edit labels/i, "Filter labels"],
    [/edit milestone/i, "Milestone"],
    [/edit due date/i, "Due date"],
  ])("cancels the %s editor, returns focus to its Edit button and keeps the drawer open", async (name, field) => {
    const fetchMock = mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name }));
    await waitFor(() => expect(screen.getByLabelText(field)).toHaveFocus());
    fireEvent.keyDown(screen.getByLabelText(field), ESC);

    await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name })).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
    expect(writes(fetchMock)).toEqual([]);

    fireEvent.keyDown(screen.getByRole("button", { name }), ESC);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cancels when the focus sits on an option button inside the editor", async () => {
    mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit labels/i }));
    const option = await screen.findByRole("checkbox", { name: /bug/ });
    fireEvent.click(option);
    option.focus();
    fireEvent.keyDown(option, ESC);

    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /bug/ })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: /edit labels/i })).toHaveFocus());
  });

  it("cancels the description at once when it is unchanged", async () => {
    mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Description" }), ESC);

    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: /edit description/i })).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks before it drops a changed description, and Escape on the question keeps editing", async () => {
    const fetchMock = mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.keyDown(field, ESC);

    expect(screen.getByRole("alertdialog", { name: "Discard changes" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: "Keep editing" }), ESC);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Changed");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Description" }), ESC);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /edit description/i })).toHaveFocus());
    expect(writes(fetchMock)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores Escape while the editor is saving", async () => {
    let finish: () => void = () => undefined;
    const saved = new Promise<Response>((resolve) => {
      finish = () => resolve(json(makeDetail()));
    });
    mockFetch(routes({ [`PUT ${P}/issues/7/description`]: () => saved }));
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Saving..." });

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Description" }), ESC);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Saving..." })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving..." })).toBeNull());
  });

  it("closes an open suggestion list first, then cancels the form", async () => {
    mockFetch(routes());
    const other = { ...issue, id: 1020, iid: 20, title: "Other issue 20" } as IssueItem;
    const { onClose } = renderDrawer(issue, [issue, other]);

    fireEvent.click(await screen.findByRole("button", { name: "Add linked item" }));
    const picker = await screen.findByRole("combobox", { name: "Issue to link" });
    fireEvent.change(picker, { target: { value: "Other" } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(picker, ESC);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("group", { name: "Add linked item" })).toBeInTheDocument();

    fireEvent.keyDown(picker, ESC);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Add linked item" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add linked item" })).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks before it drops a typed child task title", async () => {
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Add child item" }));
    const title = await screen.findByLabelText("Task title");
    fireEvent.keyDown(title, ESC);
    await waitFor(() => expect(screen.queryByLabelText("Task title")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Add child item" }));
    const typed = await screen.findByLabelText("Task title");
    fireEvent.change(typed, { target: { value: "Write tests" } });
    fireEvent.keyDown(typed, ESC);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByLabelText("Task title")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add child item" })).toHaveFocus());
  });

  it("drops the question when its editor is saved in the meantime", async () => {
    mockFetch(routes({ [`PUT ${P}/issues/7/description`]: () => json(makeDetail({ description_html: "<p>Changed</p>" })) }));
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.keyDown(field, ESC);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("leaves an Escape inside another dialog to that dialog while the question is open", async () => {
    mockFetch(routes());
    const { onClose } = renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.keyDown(field, ESC);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    other.innerHTML = "<button>inner</button>";
    document.body.appendChild(other);
    fireEvent.keyDown(other.querySelector("button") as HTMLElement, ESC);
    other.remove();

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Changed");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks before it drops typed link or value text, and returns to the active tab on Keep editing", async () => {
    mockFetch(routes());
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit due date/i }));
    const date = await screen.findByLabelText("Due date");
    fireEvent.change(date, { target: { value: "2026-05-05" } });
    fireEvent.keyDown(date, ESC);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Due date")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(await screen.findByRole("button", { name: /edit description/i }));
    const field = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(field, { target: { value: "Changed" } });
    fireEvent.click(viewButton("Description", "Preview"));
    fireEvent.keyDown(viewButton("Description", "Preview"), ESC);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(viewButton("Description", "Preview")).toHaveFocus();
  });
});
