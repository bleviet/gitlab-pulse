import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import type { IssueDetail, IssueItem, IssueMergeRequest } from "../types";

const mermaidInitialize = vi.fn();
const mermaidRender = vi.fn();

vi.mock("mermaid", () => ({
  default: {
    initialize: (...args: unknown[]) => mermaidInitialize(...args),
    render: (...args: unknown[]) => mermaidRender(...args),
  },
}));

const issue: IssueItem = {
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
  assignee: "Ada",
  milestone: "M1",
  milestone_id: 1,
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
  quality_hints: ["Missing estimate"],
};

function makeDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    project_id: 3,
    iid: 7,
    title: issue.title,
    state: "opened",
    web_url: issue.web_url,
    description_html: "<p>Steps to reproduce</p>",
    author: { name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null },
    assignees: [],
    labels: [{ name: "bug", color: "#d9534f", text_color: "#ffffff" }],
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

function jsonResponse(body: unknown, status = 200): Response {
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

function renderDrawer(overrides: Partial<Parameters<typeof IssueDrawer>[0]> = {}) {
  const props = {
    issue,
    issues: [issue],
    labelStyles: {},
    palette: {},
    onClose: vi.fn(),
    onShowIssue: vi.fn(),
    onDataChanged: vi.fn(),
    ...overrides,
  };
  const { unmount } = render(<IssueDrawer {...props} />);
  return { ...props, unmount };
}

const DETAIL_ROUTE = "GET /api/gitlab/projects/3/issues/7";

describe("IssueDrawer", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the Insights fields while the GitLab detail is loading", () => {
    mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
    renderDrawer();

    expect(screen.getByRole("complementary", { name: /issue #7/i })).toBeInTheDocument();
    expect(screen.getByText("Login fails on Safari")).toBeInTheDocument();
    expect(screen.getByText(/In Review/)).toBeInTheDocument();
    expect(screen.getByText(/4d in stage/)).toBeInTheDocument();
    expect(screen.getByText("Missing estimate")).toBeInTheDocument();
    expect(screen.getByText("Core")).toBeInTheDocument();
    expect(screen.getByText(/Loading from GitLab/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open in gitlab/i })).toHaveAttribute(
      "href",
      issue.web_url,
    );
  });

  it("replaces the Insights fact list with a compact strip once the detail loaded", async () => {
    const parent: IssueItem = { ...issue, id: 201, iid: 5, title: "Epic login", parent_id: null };
    const child: IssueItem = { ...issue, id: 202, iid: 9, title: "Fix cookie", parent_id: 7 };
    const withLinks: IssueItem = { ...issue, parent_id: 5, child_ids: [9, 11] };
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    const props = renderDrawer({ issue: withLinks, issues: [withLinks, parent, child] });

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Insights" })).not.toBeInTheDocument();
    expect(screen.queryByText("Assignee")).not.toBeInTheDocument();
    expect(screen.queryByText("Team")).not.toBeInTheDocument();
    expect(screen.queryByText("Core")).not.toBeInTheDocument();

    const strip = screen.getByRole("region", { name: "Insights summary" });
    expect(strip).toHaveTextContent("In Review");
    expect(strip).toHaveTextContent("4d in stage");
    expect(strip).toHaveTextContent("12d old");
    expect(strip).toHaveTextContent("Missing estimate");
    expect(strip).not.toHaveTextContent("Children");
    expect(strip).not.toHaveTextContent("not in the current dataset");

    const children = screen.getByRole("region", { name: "Child items" });
    expect(children).toHaveTextContent("1 not in the current dataset");

    fireEvent.click(within(strip).getByRole("button", { name: "#5 Epic login" }));
    expect(props.onShowIssue).toHaveBeenCalledWith(201);
    fireEvent.click(within(children).getByRole("button", { name: "Fix cookie" }));
    expect(props.onShowIssue).toHaveBeenCalledWith(202);
  });

  it("shows an empty Child items section when the issue has no children", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Child items" })).toHaveTextContent("No child items.");
    expect(screen.getByRole("region", { name: "Linked items" })).toHaveTextContent("No linked items.");
  });

  it("orders the sections description, Child items, Linked items, Activity", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    const names = ["GitLab", "Child items", "Linked items", "Activity"];
    const sections = names.map((name) => screen.getByRole("region", { name }));
    sections.slice(1).forEach((section, index) => {
      const previous = sections[index] as HTMLElement;
      expect(previous.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe("development and participants", () => {
    const mr = (iid: number, overrides: Partial<IssueMergeRequest> = {}): IssueMergeRequest => ({
      iid,
      title: `MR ${iid}`,
      state: "opened",
      draft: false,
      web_url: `https://gitlab.example.com/g/p/-/merge_requests/${iid}`,
      reference: `!${iid}`,
      full_reference: `g/p!${iid}`,
      source_branch: `feat-${iid}`,
      target_branch: "main",
      pipeline_status: null,
      ...overrides,
    });
    const show = async (overrides: Partial<IssueDetail>) => {
      mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail(overrides)) });
      renderDrawer();
      await screen.findByText("Steps to reproduce");
    };

    it("lists closing and related merge requests and branches after Linked items", async () => {
      await show({
        development: {
          closing_merge_requests: [mr(12, { state: "merged", pipeline_status: "success" })],
          related_merge_requests: [
            mr(13, { draft: true, source_branch: null, pipeline_status: "failed" }),
            mr(14, { state: "closed", web_url: null }),
          ],
          related_branches: [
            { name: "7-fix", compare_url: "https://gitlab.example.com/g/p/-/compare/main...7-fix" },
            { name: "7-local", compare_url: null },
          ],
        },
      });

      const section = screen.getByRole("region", { name: "Development" });
      expect(within(section).getByText("5")).toHaveClass("issue-card-count");
      const rows = within(section).getAllByRole("listitem");
      expect(rows).toHaveLength(5);

      const closing = rows[0] as HTMLElement;
      expect(closing).toHaveTextContent("MR 12");
      expect(closing).toHaveTextContent("!12");
      expect(closing).toHaveTextContent("closes");
      expect(closing).toHaveTextContent("feat-12 \u2192 main");
      expect(closing).toHaveTextContent("Merged");
      expect(closing.querySelector(".issue-card-state.is-merged")).not.toBeNull();
      expect(closing.querySelector(".issue-dev-pipeline.is-success")).toHaveTextContent("success");
      const link = within(closing).getByRole("link", { name: "MR 12" });
      expect(link).toHaveAttribute("href", "https://gitlab.example.com/g/p/-/merge_requests/12");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");

      const draft = rows[1] as HTMLElement;
      expect(draft.querySelector(".issue-card-state.is-draft")).not.toBeNull();
      expect(draft).toHaveTextContent("Draft");
      expect(draft).not.toHaveTextContent("closes");
      expect(draft).not.toHaveTextContent("\u2192");
      expect(draft.querySelector(".issue-dev-pipeline.is-failed")).not.toBeNull();

      const closed = rows[2] as HTMLElement;
      expect(closed).toHaveTextContent("Closed");
      expect(within(closed).queryByRole("link")).toBeNull();

      expect(within(rows[3] as HTMLElement).getByRole("link", { name: "7-fix" })).toHaveAttribute(
        "href",
        "https://gitlab.example.com/g/p/-/compare/main...7-fix",
      );
      expect(within(rows[4] as HTMLElement).queryByRole("link")).toBeNull();
      expect(rows[4]).toHaveTextContent("7-local");

      const linked = screen.getByRole("region", { name: "Linked items" });
      expect(linked.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("hides the Development card when it is empty or could not be loaded", async () => {
      await show({ development: { closing_merge_requests: [], related_merge_requests: [], related_branches: [] } });
      expect(screen.queryByRole("region", { name: "Development" })).toBeNull();
      cleanup();
      await show({ development: null });
      expect(screen.queryByRole("region", { name: "Development" })).toBeNull();
    });

    it("shows participants as initials with a count, at most twelve and the rest as +N", async () => {
      const users = Array.from({ length: 14 }, (_, i) => ({
        name: `User ${i}`,
        username: `user${i}`,
        avatar_url: null,
        web_url: i === 1 ? null : `https://gitlab.example.com/user${i}`,
      }));
      await show({ participants: users });

      const sidebar = screen.getByRole("complementary", { name: "Issue attributes" });
      expect(within(sidebar).getByText("Participants (14)")).toBeInTheDocument();
      expect(sidebar.querySelectorAll(".issue-participant")).toHaveLength(12);
      expect(within(sidebar).getByText("+2")).toHaveAttribute("aria-label", "2 more participants");
      expect(within(sidebar).getByText("+2")).toHaveAttribute("title", "2 more participants");
      const first = within(sidebar).getByRole("link", { name: "User 0 @user0" });
      expect(first).toHaveTextContent("U0");
      expect(first).toHaveAttribute("href", "https://gitlab.example.com/user0");
      expect(first).toHaveAttribute("rel", "noopener noreferrer");
      expect(within(sidebar).getByRole("img", { name: "User 1 @user1" })).toBeInTheDocument();
    });

    it("shows no Participants row when there are none or they could not be loaded", async () => {
      await show({ participants: [] });
      expect(screen.queryByText(/^Participants/)).toBeNull();
      cleanup();
      await show({ participants: null });
      expect(screen.queryByText(/^Participants/)).toBeNull();
    });
  });

  it("shows a note instead of the list when the linked items could not be loaded", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ linked_items: null })) });
    renderDrawer();

    const section = await screen.findByRole("region", { name: "Linked items" });
    expect(section).toHaveTextContent("Linked items could not be loaded.");
    expect(section).not.toHaveTextContent("No linked items.");
    expect(within(section).getByRole("heading")).toHaveTextContent(/^Linked items$/);
  });

  it("groups linked items by type and opens in-dataset ones in the drawer", async () => {
    const blocker: IssueItem = { ...issue, id: 301, iid: 15, title: "Rollout" };
    const links = [
      { issue_link_id: 1, project_id: 3, iid: 20, title: "Related one", state: "opened", web_url: "https://gitlab.example.com/g/p/-/issues/20", reference: "g/p#20", link_type: "relates_to" },
      { issue_link_id: 2, project_id: 3, iid: 15, title: "Rollout", state: "opened", web_url: "https://gitlab.example.com/g/p/-/issues/15", reference: "g/p#15", link_type: "blocks" },
      { issue_link_id: 3, project_id: 4, iid: 2, title: "Upstream", state: "closed", web_url: "https://gitlab.example.com/g/q/-/issues/2", reference: "g/q#2", link_type: "is_blocked_by" },
    ];
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ linked_items: links })) });
    const props = renderDrawer({ issues: [issue, blocker] });

    const section = await screen.findByRole("region", { name: "Linked items" });
    const groups = within(section).getAllByText(/^(Blocks|Is blocked by|Relates to)$/);
    expect(groups.map((g) => g.textContent)).toEqual(["Blocks", "Is blocked by", "Relates to"]);

    fireEvent.click(within(section).getByRole("button", { name: "Rollout" }));
    expect(props.onShowIssue).toHaveBeenCalledWith(301);

    const external = within(section).getByRole("link", { name: "Upstream" });
    expect(external).toHaveAttribute("href", "https://gitlab.example.com/g/q/-/issues/2");
    expect(external).toHaveAttribute("target", "_blank");
    expect(external).toHaveAttribute("rel", "noopener noreferrer");
    expect(external.closest("li")).toHaveTextContent("g/q#2");
    expect(external.closest("li")).toHaveTextContent("Closed");
    const related = within(section).getByRole("link", { name: "Related one" }).closest("li");
    expect(related).toHaveTextContent("g/p#20");
    expect(related).toHaveTextContent("Open");
    expect(related).not.toHaveTextContent("Closed");
  });

  it("counts only the listed link types and renders an unlinkable item as plain text", async () => {
    const links = [
      { issue_link_id: 4, project_id: 4, iid: 2, title: "Detached", state: "opened", web_url: null, reference: "g/q#2", link_type: "relates_to" },
      { issue_link_id: 5, project_id: 4, iid: 3, title: "Mystery", state: "opened", web_url: null, reference: "g/q#3", link_type: "duplicates" },
    ];
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ linked_items: links })) });
    renderDrawer();

    const section = await screen.findByRole("region", { name: "Linked items" });
    expect(within(section).getByRole("heading", { name: "Linked items" }).nextElementSibling).toHaveTextContent(/^1$/);
    expect(within(section).queryByText("Mystery")).not.toBeInTheDocument();
    const title = within(section).getByText("Detached");
    expect(title.closest("a, button")).toBeNull();
    expect(title.closest("li")).toHaveTextContent("g/q#2");
  });

  it("lists child items with their labels and state, and collapses the card", async () => {
    const withChildren: IssueItem = { ...issue, child_ids: [9, 10] };
    const open: IssueItem = { ...issue, id: 202, iid: 9, title: "Fix cookie", labels: ["bug", "area::auth"] };
    const done: IssueItem = { ...issue, id: 203, iid: 10, title: "Write test", state: "closed", work_item_type: "TASK" };
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    renderDrawer({
      issue: withChildren,
      issues: [withChildren, open, done],
      labelStyles: { bug: { color: "#d9534f", text_color: "#ffffff" } },
    });

    const section = await screen.findByRole("region", { name: "Child items" });
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("#9");
    expect(rows[0]).toHaveTextContent("bug");
    expect(rows[0]).toHaveTextContent("area: auth");
    expect(rows[0]).toHaveTextContent("Open");
    expect(rows[1]).toHaveTextContent("#10");
    expect(rows[1]).toHaveTextContent("Closed");

    const toggle = within(section).getByRole("button", { name: "Collapse Child items" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(within(section).queryAllByRole("listitem")).toHaveLength(0);
    const expand = within(section).getByRole("button", { name: "Expand Child items" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expand);
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows each child item's assignee as initials of the name when known, else of the username", async () => {
    const withChildren: IssueItem = { ...issue, child_ids: [9, 10, 11] };
    const named: IssueItem = { ...issue, id: 202, iid: 9, title: "Fix cookie", assignee: "bob" };
    const unknown: IssueItem = { ...issue, id: 203, iid: 10, title: "Write test", assignee: "emery.cohen" };
    const unassigned: IssueItem = { ...issue, id: 204, iid: 11, title: "Docs", assignee: "Unassigned" };
    const bob = { name: "Bob Example", username: "bob", avatar_url: null, web_url: null };
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ participants: [bob] })) });
    renderDrawer({ issue: withChildren, issues: [withChildren, named, unknown, unassigned] });

    const section = await screen.findByRole("region", { name: "Child items" });
    await waitFor(() => expect(within(section).getByLabelText("Assignee: Bob Example (@bob)")).toHaveTextContent("BE"));
    const rows = within(section).getAllByRole("listitem");
    const fallback = within(rows[1] as HTMLElement).getByLabelText("Assignee: @emery.cohen");
    expect(fallback).toHaveTextContent("EC");
    expect(fallback).toHaveAttribute("title", "Assignee: @emery.cohen");
    expect(within(rows[2] as HTMLElement).queryByLabelText(/^Assignee:/)).not.toBeInTheDocument();
  });

  it("shows the assignee of linked items from the link, the dataset or not at all", async () => {
    const local: IssueItem = { ...issue, id: 301, iid: 15, title: "Rollout", assignee: "harper_morgan" };
    const link = (id: number, iid: number, extra: object = {}) => ({
      issue_link_id: id, project_id: 3, iid, title: `Item ${iid}`, state: "opened", web_url: null, reference: `g/p#${iid}`, link_type: "relates_to", ...extra,
    });
    const links = [
      link(1, 20, { assignee: { name: "Carol Example", username: "carol" } }),
      link(2, 15),
      link(3, 21, { assignee: null }),
      link(4, 22),
    ];
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ linked_items: links })) });
    renderDrawer({ issues: [issue, local] });

    const section = await screen.findByRole("region", { name: "Linked items" });
    const row = (title: string) => within(section).getByText(title).closest("li") as HTMLElement;
    expect(within(row("Item 20")).getByLabelText("Assignee: Carol Example (@carol)")).toHaveTextContent("CE");
    expect(within(row("Item 15")).getByLabelText("Assignee: @harper_morgan")).toHaveTextContent("HM");
    expect(within(row("Item 21")).queryByLabelText(/^Assignee:/)).not.toBeInTheDocument();
    expect(within(row("Item 22")).queryByLabelText(/^Assignee:/)).not.toBeInTheDocument();
  });

  it("shows the GitLab milestone with its due date", async () => {
    mockFetch({
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ milestone_due_date: "2026-03-01" })),
    });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.getByText("Milestone")).toBeInTheDocument();
    expect(screen.getByText(/due Mar 1, 2026/)).toBeInTheDocument();
  });

  it("keeps the full Insights list in the unavailable state", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse({ detail: "nope" }, 502) });
    renderDrawer();

    expect(await screen.findByText("nope")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Insights" })).toBeInTheDocument();
    expect(screen.getByText("Assignee")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Insights summary" })).not.toBeInTheDocument();
  });

  it("shows the unavailable note when the detail request fails", async () => {
    mockFetch({
      [DETAIL_ROUTE]: () => jsonResponse({ detail: "GitLab request failed." }, 502),
    });
    renderDrawer();

    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    expect(screen.getByText(/Live GitLab details are unavailable/)).toBeInTheDocument();
    expect(screen.getByText("Missing estimate")).toBeInTheDocument();
  });

  it("offers to connect an account when no token is stored", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    renderDrawer();

    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.getByLabelText("Connect GitLab account")).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Comment" })).not.toBeInTheDocument();
  });

  it("notes that a token without the api scope can only read, and keeps the edit controls", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-read");
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null, scopes: ["read_api"] }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
    });
    renderDrawer();

    expect(
      await screen.findByText("This token can only read; editing needs a token with the api scope."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Comment")).toBeInTheDocument();
  });

  it("shows no read-only note when the token has the api scope or its scopes are unknown", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    let scopes: string[] | null = ["api", "read_user"];
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null, scopes }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
    });
    const { unmount } = renderDrawer();
    expect(await screen.findByText("Connected as @ada")).toBeInTheDocument();
    expect(screen.queryByText(/This token can only read/)).not.toBeInTheDocument();
    unmount();

    scopes = null;
    renderDrawer();
    expect(await screen.findByText("Connected as @ada")).toBeInTheDocument();
    expect(screen.queryByText(/This token can only read/)).not.toBeInTheDocument();
  });

  it("posts a comment with the stored token and renders the returned note", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    const withNote = makeDetail({
      notes: [
        {
          id: "gid://gitlab/Note/1",
          note_id: 1,
          discussion_id: "d1",
          author: { name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null },
          body: "Looks good to me",
          body_html: "<p>Looks good to me</p>",
          system: false,
          created_at: "2026-01-03T00:00:00Z",
          can_edit: true,
        },
      ],
    });
    const fetchMock = mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
      "POST /api/gitlab/projects/3/issues/7/notes": () => jsonResponse(withNote),
      "POST /api/gitlab/projects/3/sync": () => jsonResponse({ success: true }),
    });
    const props = renderDrawer();

    expect(await screen.findByText("Connected as @ada")).toBeInTheDocument();
    const textarea = await screen.findByLabelText("Comment");
    const submit = screen.getByRole("button", { name: "Comment" });
    expect(submit).toBeDisabled();
    fireEvent.change(textarea, { target: { value: "Looks good to me" } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(await screen.findByText("Looks good to me", { selector: "p" })).toBeInTheDocument();
    expect(textarea).toHaveValue("");

    const noteCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/notes") && (init as RequestInit | undefined)?.method === "POST",
    );
    const init = noteCall?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["X-GitLab-Token"]).toBe("glpat-secret");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ body: "Looks good to me" });

    await waitFor(() => expect(props.onDataChanged).toHaveBeenCalledTimes(1));
  });

  it("renders the Insights and GitLab attribute rows in the sidebar and the description in the main column", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(makeDetail()) });
    renderDrawer();

    const sidebar = await screen.findByRole("complementary", { name: "Issue attributes" });
    await screen.findByText("Steps to reproduce");
    expect(within(sidebar).getByText("Created")).toBeInTheDocument();
    expect(within(sidebar).getByText("Assignees")).toBeInTheDocument();
    expect(within(sidebar).getByText("Milestone")).toBeInTheDocument();
    expect(within(sidebar).getByText(/In Review/)).toBeInTheDocument();
    expect(within(sidebar).queryByText("Steps to reproduce")).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole("region", { name: "Activity" })).not.toBeInTheDocument();
    const main = sidebar.nextElementSibling as HTMLElement;
    expect(main).toHaveClass("issue-drawer-main");
    expect(within(main).getByText("Steps to reproduce")).toBeInTheDocument();
    expect(within(main).getByRole("region", { name: "Activity" })).toBeInTheDocument();
  });

  it("keeps the Insights fields in the sidebar while the GitLab detail is unavailable", async () => {
    mockFetch({ [DETAIL_ROUTE]: () => jsonResponse({ detail: "Not found in GitLab." }, 404) });
    renderDrawer();

    const sidebar = screen.getByRole("complementary", { name: "Issue attributes" });
    expect(within(sidebar).getByText(/In Review/)).toBeInTheDocument();
    expect(await within(sidebar).findByRole("alert")).toBeInTheDocument();
  });

  describe("activity timeline", () => {
    const ada = { name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
    const bob = { name: "Bob Builder", username: "bob", avatar_url: null, web_url: null };
    const note = (id: string, who: typeof ada, body: string, created_at: string, system = false) => ({
      id,
      note_id: Number(id),
      discussion_id: `d${id}`,
      author: who,
      body,
      body_html: `<p>${body}</p>`,
      system,
      created_at,
      can_edit: false,
    });
    const timeline = makeDetail({
      notes: [
        note("1", bob, "From Bob", "2026-01-02T00:00:00Z"),
        note("2", ada, "From the author", "2026-01-04T00:00:00Z"),
        note("3", bob, "marked as duplicate", "2026-01-03T00:00:00Z", true),
      ],
      events: [
        { kind: "label", id: 1, created_at: "2026-01-02T12:00:00Z", user: ada, action: "add", label: { name: "ui", color: "#0000ff", text_color: "#fff" } },
        { kind: "label", id: 2, created_at: "2026-01-02T12:00:00Z", user: ada, action: "add", label: { name: "p1", color: "#ff0000", text_color: "#fff" } },
        { kind: "label", id: 3, created_at: "2026-01-02T12:00:00Z", user: ada, action: "remove", label: { name: "old", color: "#00ff00", text_color: "#000" } },
        { kind: "milestone", id: 4, created_at: "2026-01-02T13:00:00Z", user: bob, action: "add", milestone: { title: "v1.2" } },
        { kind: "state", id: 5, created_at: "2026-01-05T00:00:00Z", user: bob, state: "closed", source: "!12" },
      ],
    });
    const route = (detail: IssueDetail) => mockFetch({ [DETAIL_ROUTE]: () => jsonResponse(detail) });
    const items = () => Array.from(document.querySelectorAll(".issue-activity > li")).map((li) => li.textContent ?? "");

    it("merges notes and events oldest first, collapsing label events", async () => {
      route(timeline);
      renderDrawer();

      await screen.findByText("From Bob");
      const lines = items();
      expect(lines).toHaveLength(6);
      expect(lines[1]).toContain("Ada Lovelace added");
      expect(lines[1]).toContain("ui");
      expect(lines[1]).toMatch(/labels and removed .*old.* label/);
      expect(lines[2]).toContain("Bob Builder changed milestone to %v1.2");
      expect(lines[3]).toContain("marked as duplicate");
      expect(lines[5]).toContain("Bob Builder closed via !12");
    });

    it("shows the Author badge and initials only for the issue author's comments", async () => {
      route(timeline);
      renderDrawer();

      await screen.findByText("From Bob");
      const comments = document.querySelectorAll(".issue-activity-comment");
      expect(comments).toHaveLength(2);
      expect(comments[0]).not.toHaveTextContent("Author");
      expect(comments[0]).toHaveTextContent("BB");
      expect(comments[1]).toHaveTextContent("Author");
      expect(comments[1]).toHaveTextContent("@ada");
      expect(comments[1].querySelector("time")).toHaveAttribute("title");
    });

    it("filters, reverses and remembers the choice", async () => {
      route(timeline);
      const { unmount } = renderDrawer();
      await screen.findByText("From Bob");

      fireEvent.click(screen.getByRole("button", { name: "Comments only" }));
      expect(items()).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "History only" }));
      expect(items()).toHaveLength(4);
      fireEvent.click(screen.getByRole("button", { name: "All activity" }));
      fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
      expect(items()[0]).toContain("closed via !12");
      unmount();

      route(timeline);
      renderDrawer();
      await screen.findByText("From Bob");
      expect(screen.getByRole("button", { name: "Newest first" })).toHaveAttribute("aria-pressed", "true");
      expect(items()[0]).toContain("closed via !12");
    });

    it("puts the comment form above the activity when newest first", async () => {
      localStorage.setItem("insights_gitlab_token", "glpat-secret");
      localStorage.setItem("insights_issue_activity_view", JSON.stringify({ filter: "all", order: "newest" }));
      mockFetch({
        "GET /api/gitlab/user": () => jsonResponse(ada),
        [DETAIL_ROUTE]: () => jsonResponse(timeline),
      });
      renderDrawer();

      const textarea = await screen.findByLabelText("Comment");
      const list = document.querySelector(".issue-activity") as HTMLElement;
      expect(textarea.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("keeps the notes and says history is missing when the events could not be loaded", async () => {
      route({ ...timeline, events: null });
      renderDrawer();

      await screen.findByText("From Bob");
      expect(items()).toHaveLength(3);
      expect(screen.getByText("Some history could not be loaded.")).toBeInTheDocument();
    });
  });

  it("clears a stored token that GitLab rejects and shows the connect form", async () => {
    localStorage.setItem("insights_gitlab_token", "expired");
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ detail: "GitLab rejected the access token." }, 401),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
    });
    renderDrawer();

    expect(await screen.findByLabelText("Connect GitLab account")).toBeInTheDocument();
    expect(localStorage.getItem("insights_gitlab_token")).toBeNull();
  });

  it("validates the stored token again on a later open and clears it on 401", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    let userStatus = 200;
    const fetchMock = mockFetch({
      "GET /api/gitlab/user": () =>
        userStatus === 200
          ? jsonResponse({ name: "Me", username: "me", avatar_url: null, web_url: null })
          : jsonResponse({ detail: "GitLab rejected the access token." }, 401),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
    });
    renderDrawer();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/gitlab/user", expect.anything()));
    cleanup();

    userStatus = 401;
    renderDrawer();

    expect(await screen.findByLabelText("Connect GitLab account")).toBeInTheDocument();
    expect(localStorage.getItem("insights_gitlab_token")).toBeNull();
  });

  it("does not render scripts from the description", async () => {
    mockFetch({
      [DETAIL_ROUTE]: () =>
        jsonResponse(
          makeDetail({ description_html: "<p>safe text</p><script>window.__pwned = 1</script>" }),
        ),
    });
    renderDrawer();

    expect(await screen.findByText("safe text")).toBeInTheDocument();
    expect(document.body.querySelector("script")).toBeNull();
  });

  it("keeps the drawer open when Escape is pressed in a text field", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
    });
    const props = renderDrawer();

    const textarea = await screen.findByLabelText("Comment");
    fireEvent.change(textarea, { target: { value: "draft" } });
    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(props.onClose).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("draft");
  });

  it("ignores Escape that another handler already consumed", () => {
    mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
    const props = renderDrawer();

    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);

    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("ignores Escape while another dialog is open", () => {
    mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    const props = renderDrawer();

    fireEvent.keyDown(window, { key: "Escape" });
    dialog.remove();

    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("sends only the label diff and disables Apply without a change", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    const labels = [
      { name: "bug", color: "#d9534f", text_color: "#ffffff" },
      { name: "triage", color: "#428bca", text_color: "#ffffff" },
    ];
    const updated = makeDetail({
      labels: [labels[0], { name: "p1", color: "#5cb85c", text_color: "#ffffff" }],
    });
    const fetchMock = mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ labels })),
      "GET /api/gitlab/projects/3/labels": () =>
        jsonResponse([...labels, { name: "p1", color: "#5cb85c", text_color: "#ffffff" }]),
      "PUT /api/gitlab/projects/3/issues/7/labels": () => jsonResponse(updated),
      "POST /api/gitlab/projects/3/sync": () => jsonResponse({ success: true }),
    });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit labels/i }));
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply).toBeDisabled();
    const p1 = await screen.findByRole("checkbox", { name: "p1" });
    expect(screen.getByRole("checkbox", { name: "bug" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "triage" })).toBeChecked();

    fireEvent.click(screen.getByRole("checkbox", { name: "triage" }));
    fireEvent.click(p1);
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
    const putCall = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
    );
    const init = putCall?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ add: ["p1"], remove: ["triage"] });
    expect((init.headers as Record<string, string>)["X-GitLab-Token"]).toBe("glpat-secret");
  });

  it("tells the user the board updates on the next sync when the sync fails", async () => {
    localStorage.setItem("insights_gitlab_token", "glpat-secret");
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
      "POST /api/gitlab/projects/3/issues/7/notes": () => jsonResponse(makeDetail()),
      "POST /api/gitlab/projects/3/sync": () => jsonResponse({ success: false }),
    });
    const props = renderDrawer();

    fireEvent.change(await screen.findByLabelText("Comment"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(await screen.findByText(/board will update on the next sync/i)).toBeInTheDocument();
    expect(props.onDataChanged).not.toHaveBeenCalled();
  });

  it("refetches the detail with the token after connecting", async () => {
    const detailHeaders: Array<Record<string, string>> = [];
    mockFetch({
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
      [DETAIL_ROUTE]: (init) => {
        detailHeaders.push({ ...(init?.headers as Record<string, string>) });
        return jsonResponse(makeDetail());
      },
    });
    renderDrawer();

    const input = await screen.findByLabelText("Connect GitLab account");
    fireEvent.change(input, { target: { value: "glpat-new" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByText("Connected as @ada")).toBeInTheDocument();
    await waitFor(() => expect(detailHeaders).toHaveLength(2));
    expect(detailHeaders[0]["X-GitLab-Token"]).toBeUndefined();
    expect(detailHeaders[1]["X-GitLab-Token"]).toBe("glpat-new");
    expect(localStorage.getItem("insights_gitlab_token")).toBe("glpat-new");
  });

  describe("image preview", () => {
    const FULL = "https://gitlab.example.com/g/p/full.png";
    const THUMB = "https://gitlab.example.com/g/p/thumb.png";

    async function renderWithImage() {
      mockFetch({
        [DETAIL_ROUTE]: () =>
          jsonResponse(
            makeDetail({
              description_html: `<a href="${FULL}"><img src="${THUMB}" alt="shot"></a>`,
            }),
          ),
      });
      const props = renderDrawer();
      await screen.findByAltText("shot");
      const img = document.querySelector<HTMLImageElement>(".gitlab-html img");
      if (!img) throw new Error("image missing");
      return { props, img };
    }

    it("opens a preview of the clicked image without navigating", async () => {
      const { img } = await renderWithImage();

      const notPrevented = fireEvent.click(img);

      expect(notPrevented).toBe(false);
      const dialog = screen.getByRole("dialog", { name: "Image preview" });
      expect(dialog).toHaveAttribute("aria-modal", "true");
      const shown = within(dialog).getByAltText("shot");
      expect(shown).toHaveAttribute("src", THUMB);
      expect(within(dialog).getByRole("button", { name: "Close image preview" })).toHaveFocus();
      expect(within(dialog).getByRole("link", { name: /open original in gitlab/i })).toHaveAttribute(
        "href",
        FULL,
      );
    });

    it("opens the preview when the wrapping link is activated", async () => {
      await renderWithImage();
      const link = document.querySelector<HTMLAnchorElement>(".gitlab-html a");
      if (!link) throw new Error("link missing");

      expect(fireEvent.click(link)).toBe(false);
      expect(screen.getByRole("dialog", { name: "Image preview" })).toBeInTheDocument();
    });

    it("keeps modified clicks as plain link behavior", async () => {
      const { img } = await renderWithImage();

      fireEvent.click(img, { ctrlKey: true });

      expect(screen.queryByRole("dialog", { name: "Image preview" })).not.toBeInTheDocument();
    });

    it("closes on Escape without closing the drawer", async () => {
      const { props, img } = await renderWithImage();
      fireEvent.click(img);

      fireEvent.keyDown(screen.getByRole("button", { name: "Close image preview" }), {
        key: "Escape",
      });

      expect(screen.queryByRole("dialog", { name: "Image preview" })).not.toBeInTheDocument();
      expect(props.onClose).not.toHaveBeenCalled();
    });

    it("closes on a backdrop click but not on a click on the image", async () => {
      const { img } = await renderWithImage();
      fireEvent.click(img);
      const dialog = screen.getByRole("dialog", { name: "Image preview" });

      fireEvent.click(within(dialog).getByAltText("shot"));
      expect(screen.getByRole("dialog", { name: "Image preview" })).toBeInTheDocument();

      fireEvent.click(dialog);
      expect(screen.queryByRole("dialog", { name: "Image preview" })).not.toBeInTheDocument();
    });

    it("closes with the close button", async () => {
      const { img } = await renderWithImage();
      fireEvent.click(img);

      fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));

      expect(screen.queryByRole("dialog", { name: "Image preview" })).not.toBeInTheDocument();
    });
  });

  describe("uploaded images", () => {
    const SECRET = "0123456789abcdef0123456789abcdef";
    const UPLOAD_URL = `https://gitlab.example.com/g/p/uploads/${SECRET}/my%20shot.png`;
    const UPLOAD_ROUTE = `GET /api/gitlab/projects/3/uploads/${SECRET}/my%20shot.png`;
    const withImage = () =>
      makeDetail({
        description_html: `<a href="${UPLOAD_URL}"><img class="lazy" data-src="${UPLOAD_URL}"></a>`,
      });
    const createObjectURL = vi.fn((_blob: Blob) => "blob:insights-image");
    const revokeObjectURL = vi.fn();

    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;

    beforeEach(() => {
      createObjectURL.mockClear();
      revokeObjectURL.mockClear();
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    });

    afterEach(() => {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    });

    it("loads uploads through the proxy with the token and revokes the object URL", async () => {
      localStorage.setItem("insights_gitlab_token", "glpat-secret");
      let uploadHeaders: Record<string, string> = {};
      mockFetch({
        "GET /api/gitlab/user": () =>
          jsonResponse({ name: "Ada", username: "ada", avatar_url: null, web_url: null }),
        [DETAIL_ROUTE]: () => jsonResponse(withImage()),
        [UPLOAD_ROUTE]: (init) => {
          uploadHeaders = { ...(init?.headers as Record<string, string>) };
          return new Response("png", { headers: { "Content-Type": "image/png" } });
        },
      });
      const { unmount } = renderDrawer();

      await waitFor(() =>
        expect(document.querySelector("img")?.getAttribute("src")).toBe("blob:insights-image"),
      );
      expect(uploadHeaders["X-GitLab-Token"]).toBe("glpat-secret");
      expect(document.querySelector(".gitlab-html a")?.getAttribute("href")).toBe(UPLOAD_URL);

      unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:insights-image");
    });

    it("does not open a preview for an upload that has no image yet", async () => {
      mockFetch({
        [DETAIL_ROUTE]: () => jsonResponse(withImage()),
        [UPLOAD_ROUTE]: () => new Promise<Response>(() => {}),
      });
      renderDrawer();
      await waitFor(() => expect(document.querySelector(".gitlab-html img")).not.toBeNull());
      const img = document.querySelector<HTMLImageElement>(".gitlab-html img");
      if (!img) throw new Error("image missing");
      expect(img.hasAttribute("src")).toBe(false);

      fireEvent.click(img);

      expect(screen.queryByRole("dialog", { name: "Image preview" })).not.toBeInTheDocument();
    });

    it("falls back to the GitLab URL when the proxy request fails", async () => {
      mockFetch({
        [DETAIL_ROUTE]: () => jsonResponse(withImage()),
        [UPLOAD_ROUTE]: () => jsonResponse({ detail: "Not found in GitLab." }, 404),
      });
      renderDrawer();

      await waitFor(() =>
        expect(document.querySelector("img")?.getAttribute("src")).toBe(UPLOAD_URL),
      );
      expect(createObjectURL).not.toHaveBeenCalled();
    });

    it("sanitizes uploaded SVG images before creating an object URL", async () => {
      const svgUrl = `https://gitlab.example.com/g/p/uploads/${SECRET}/arch.svg`;
      const svgRoute = `GET /api/gitlab/projects/3/uploads/${SECRET}/arch.svg`;
      let capturedBlob: Blob | null = null;
      createObjectURL.mockImplementation((blob: Blob) => {
        capturedBlob = blob;
        return "blob:insights-svg";
      });
      mockFetch({
        [DETAIL_ROUTE]: () =>
          jsonResponse(
            makeDetail({
              description_html: `<a href="${svgUrl}"><img class="lazy" data-src="${svgUrl}" alt="architecture"></a>`,
            }),
          ),
        [svgRoute]: () =>
          new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="20" height="20"/></svg>',
            { headers: { "Content-Type": "image/svg+xml" } },
          ),
      });
      const { unmount } = renderDrawer();

      await waitFor(() =>
        expect(document.querySelector("img")?.getAttribute("src")).toBe("blob:insights-svg"),
      );
      expect(capturedBlob).not.toBeNull();
      const sanitizedText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(capturedBlob as Blob);
      });
      expect(sanitizedText).toContain("<rect");
      expect(sanitizedText).not.toContain("<script");
      expect(sanitizedText).not.toContain("onload");
      unmount();
    });
  });

  describe("mermaid diagrams", () => {
    beforeEach(() => {
      mermaidInitialize.mockReset();
      mermaidRender.mockReset();
    });

    it("renders GitLab mermaid code blocks as sanitized diagrams and opens preview on click", async () => {
      mermaidRender.mockResolvedValue({
        svg: '<svg id="insights-mermaid-1" xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 600 200" style="max-width: 600px;"><style>#insights-mermaid-1 text{fill:#333}</style><text>Pipeline Flow</text><script>alert(1)</script></svg>',
      });
      mockFetch({
        [DETAIL_ROUTE]: () =>
          jsonResponse(
            makeDetail({
              description_html:
                '<pre data-canonical-lang="mermaid" class="code highlight"><code class="js-render-mermaid"><span class="line">graph LR</span>\n<span class="line">A --&gt; B</span></code></pre>',
            }),
          ),
      });
      renderDrawer();

      const figure = await screen.findByRole("button", { name: "Enlarge Mermaid diagram" });
      expect(mermaidInitialize).toHaveBeenCalledWith(
        expect.objectContaining({ startOnLoad: false, securityLevel: "strict" }),
      );
      expect(mermaidRender).toHaveBeenCalledWith(expect.any(String), "graph LR\nA --> B");
      expect(figure.innerHTML).toContain("Pipeline Flow");
      expect(figure.innerHTML).not.toContain("<script");
      expect(document.querySelector("pre[data-canonical-lang='mermaid']")).toHaveAttribute(
        "hidden",
      );

      fireEvent.click(figure);
      const dialog = screen.getByRole("dialog", { name: "Image preview" });
      const previewContainer = within(dialog).getByRole("img", { name: "Mermaid diagram" });
      expect(previewContainer.innerHTML).toContain("Pipeline Flow");
      const previewSvg = previewContainer.querySelector("svg");
      expect(previewSvg?.getAttribute("id")).toBe("insights-mermaid-1-preview");
      expect(Number(previewSvg?.getAttribute("width"))).toBeGreaterThan(0);
      expect(Number(previewSvg?.getAttribute("height"))).toBeGreaterThan(0);
      expect(previewContainer.innerHTML).toContain("#insights-mermaid-1-preview");
    });

    it("keeps the original code block visible when Mermaid rendering fails", async () => {
      mermaidRender.mockRejectedValue(new Error("Parse error"));
      mockFetch({
        [DETAIL_ROUTE]: () =>
          jsonResponse(
            makeDetail({
              description_html:
                '<pre data-canonical-lang="mermaid"><code class="js-render-mermaid">not valid mermaid</code></pre>',
            }),
          ),
      });
      renderDrawer();

      await screen.findByText("not valid mermaid");
      await waitFor(() => expect(mermaidRender).toHaveBeenCalled());
      expect(screen.queryByRole("button", { name: "Enlarge Mermaid diagram" })).toBeNull();
      expect(document.querySelector("pre[data-canonical-lang='mermaid']")).not.toHaveAttribute(
        "hidden",
      );
    });
  });

  it("enables writes automatically when the server provides a default GitLab token", async () => {
    const fetchMock = mockFetch({
      [DETAIL_ROUTE]: () => jsonResponse(makeDetail({ server_write_enabled: true })),
      "GET /api/gitlab/user": () =>
        jsonResponse({ name: "Administrator", username: "root", avatar_url: null, web_url: null }),
      "POST /api/gitlab/projects/3/issues/7/notes": () =>
        jsonResponse(makeDetail({ server_write_enabled: true })),
      "POST /api/gitlab/projects/3/sync": () => jsonResponse({ success: true }),
    });
    renderDrawer();

    expect(await screen.findByText("Connected as @root (default)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /edit labels/i })).toBeInTheDocument();
    const textarea = screen.getByLabelText("Comment");
    fireEvent.change(textarea, { target: { value: "Default token comment" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => expect(textarea).toHaveValue(""));
    const noteCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/notes") && (init as RequestInit | undefined)?.method === "POST",
    );
    const headers = (noteCall?.[1] as RequestInit).headers as Record<string, string>;
    expect(headers["X-GitLab-Token"]).toBeUndefined();
  });

  describe("Back button", () => {
    const earlier = { ...issue, id: 55, iid: 4, title: "Earlier issue" } as IssueItem;

    it("shows only with a previous issue, names it, and goes back on click", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      const without = renderDrawer();
      expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
      without.unmount();

      const props = renderDrawer({ previous: earlier, onBack: vi.fn() });
      const back = screen.getByRole("button", { name: "Back to #4" });
      expect(back).toHaveAttribute("title", "Earlier issue");
      fireEvent.click(back);

      expect(props.onBack).toHaveBeenCalledTimes(1);
    });

    it("goes back on Alt+Left outside text fields only", async () => {
      localStorage.setItem("insights_gitlab_token", "glpat-secret");
      mockFetch({
        "GET /api/gitlab/user": () =>
          jsonResponse({ name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null }),
        [DETAIL_ROUTE]: () => jsonResponse(makeDetail()),
      });
      const props = renderDrawer({ previous: earlier, onBack: vi.fn() });

      fireEvent.keyDown(await screen.findByLabelText("Comment"), { key: "ArrowLeft", altKey: true });
      expect(props.onBack).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: "ArrowLeft" });
      expect(props.onBack).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
      expect(props.onBack).toHaveBeenCalledTimes(1);
    });

    it("moves focus to the heading when another issue is shown, not on the first one", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      const props = { issues: [issue], labelStyles: {}, palette: {}, onClose: vi.fn(), onShowIssue: vi.fn(), onDataChanged: vi.fn() };
      const { rerender } = render(<IssueDrawer {...props} issue={issue} />);
      expect(screen.getByRole("heading", { level: 2 })).not.toHaveFocus();

      rerender(<IssueDrawer {...props} issue={earlier} />);

      expect(screen.getByRole("heading", { level: 2, name: "Earlier issue" })).toHaveFocus();
    });

    it("ignores Alt+Left without a previous issue", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      const props = renderDrawer({ onBack: vi.fn() });

      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });

      expect(props.onBack).not.toHaveBeenCalled();
    });
  });

  it("closes on Escape", () => {
    mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
    const props = renderDrawer();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  describe("resizing", () => {
    beforeEach(() => {
      document.documentElement.style.removeProperty("--issue-drawer-width");
      Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    });

    it("resizes by dragging the left handle, persists width, and resets on double-click", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      renderDrawer();

      const handle = screen.getByRole("separator", { name: "Resize issue panel" });
      expect(handle).toHaveAttribute("aria-valuenow", "560");
      expect(document.documentElement.style.getPropertyValue("--issue-drawer-width")).toBe("560px");

      fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 880 }));
      fireEvent(window, new MouseEvent("pointermove", { clientX: 700 }));
      fireEvent(window, new MouseEvent("pointerup"));

      expect(handle).toHaveAttribute("aria-valuenow", "740");
      expect(document.documentElement.style.getPropertyValue("--issue-drawer-width")).toBe("740px");
      expect(localStorage.getItem("insights_issue_drawer_width")).toBe("740");

      fireEvent.doubleClick(handle);
      expect(handle).toHaveAttribute("aria-valuenow", "560");
      expect(localStorage.getItem("insights_issue_drawer_width")).toBe("560");
    });

    const widthVar = () => document.documentElement.style.getPropertyValue("--issue-drawer-width");

    it("maximizes to the full viewport, persists the flag and restores the stored width", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      localStorage.setItem("insights_issue_drawer_width", "600");
      const { unmount } = renderDrawer();
      const button = screen.getByRole("button", { name: "Maximize drawer" });
      expect(button).toHaveAttribute("aria-pressed", "false");

      fireEvent.click(button);

      const restore = screen.getByRole("button", { name: "Restore drawer width" });
      expect(restore).toHaveAttribute("aria-pressed", "true");
      expect(widthVar()).toBe("1440px");
      // The page keeps its margin at the dragged width, so the maximized drawer overlays it.
      expect(document.documentElement.style.getPropertyValue("--issue-drawer-reserved-width")).toBe("600px");
      expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("true");
      unmount();

      renderDrawer();
      expect(widthVar()).toBe("1440px");
      fireEvent.click(screen.getByRole("button", { name: "Restore drawer width" }));
      expect(widthVar()).toBe("600px");
      expect(screen.getByRole("button", { name: "Maximize drawer" })).toHaveAttribute("aria-pressed", "false");
      expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("false");
      expect(localStorage.getItem("insights_issue_drawer_width")).toBe("600");
    });

    it("leaves maximized mode when the handle is dragged or double-clicked", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      localStorage.setItem("insights_issue_drawer_maximized", "true");
      renderDrawer();
      const handle = screen.getByRole("separator", { name: "Resize issue panel" });
      expect(handle).toHaveAttribute("aria-valuenow", "1440");

      fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100 }));
      expect(widthVar()).toBe("1440px");
      fireEvent(window, new MouseEvent("pointermove", { clientX: 140 }));
      fireEvent(window, new MouseEvent("pointerup"));

      expect(screen.getByRole("button", { name: "Maximize drawer" })).toHaveAttribute("aria-pressed", "false");
      expect(localStorage.getItem("insights_issue_drawer_maximized")).toBe("false");
      expect(widthVar()).toBe("1224px");

      fireEvent.click(screen.getByRole("button", { name: "Maximize drawer" }));
      fireEvent.doubleClick(handle);
      expect(widthVar()).toBe("560px");
      expect(screen.getByRole("button", { name: "Maximize drawer" })).toBeInTheDocument();
    });

    it("supports keyboard resizing and clamps within bounds", () => {
      mockFetch({ [DETAIL_ROUTE]: () => new Promise<Response>(() => {}) });
      localStorage.setItem("insights_issue_drawer_width", "600");
      renderDrawer();

      const handle = screen.getByRole("separator", { name: "Resize issue panel" });
      expect(handle).toHaveAttribute("aria-valuenow", "600");

      fireEvent.keyDown(handle, { key: "ArrowLeft" });
      expect(handle).toHaveAttribute("aria-valuenow", "624");

      fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
      expect(handle).toHaveAttribute("aria-valuenow", "560");

      fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
      expect(handle).toHaveAttribute("aria-valuenow", "624");

      fireEvent.keyDown(handle, { key: "Home" });
      expect(handle).toHaveAttribute("aria-valuenow", "560");
    });
  });
});
