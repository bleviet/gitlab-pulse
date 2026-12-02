import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import type { IssueConflict, IssueDetail, IssueEditState, IssueItem, IssueMember } from "../types";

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

const ADA: IssueMember = { id: 11, name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
const GRACE: IssueMember = { id: 12, name: "Grace Hopper", username: "grace", avatar_url: null, web_url: null };
const HOPPER: IssueMember = { id: 13, name: "Hopper Jr", username: "hopper", avatar_url: null, web_url: null };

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
    labels: [],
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
  description: "Steps to reproduce",
  updated_at: "2026-01-02T00:00:00.000Z",
  assignees: [ADA],
  milestone_id: 1,
  due_date: "2030-05-06",
  weight: 3,
  weight_available: true,
};

const P = "/api/gitlab/projects/3";
const MESSAGE = "This field was changed in GitLab since you opened it.";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function conflictBody(conflict: IssueConflict): Response {
  return json({ detail: { message: MESSAGE, conflict } }, 409);
}

/** Answers the drawer's reads; the field's PUT refuses once with `conflict`, then saves. */
function mockServer(putRoute: string, conflict: IssueConflict) {
  const puts: unknown[] = [];
  let details = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    if (key === "GET /api/gitlab/user") return json({ name: "Me", username: "me", avatar_url: null, web_url: null });
    if (key === `GET ${P}/issues/7`) {
      details += 1;
      return json(makeDetail());
    }
    if (key === `GET ${P}/issues/7/edit`) return json(EDIT);
    if (key === `GET ${P}/members?query=`) return json([ADA, GRACE, HOPPER]);
    if (key === `GET ${P}/milestones`) {
      return json([
        { id: 1, title: "M1", state: "active", due_date: null, from_group: false },
        { id: 2, title: "M2", state: "active", due_date: null, from_group: false },
      ]);
    }
    if (key === `PUT ${P}/issues/7/${putRoute}`) {
      puts.push(JSON.parse(String(init?.body)));
      return puts.length === 1 ? conflictBody(conflict) : json(makeDetail());
    }
    if (key === `POST ${P}/sync`) return json({ success: true });
    throw new Error(`Unexpected request: ${key}`);
  });
  vi.stubGlobal("fetch", fn);
  return { puts, details: () => details };
}

function renderDrawer() {
  render(
    <IssueDrawer
      issue={issue}
      issues={[issue]}
      labelStyles={{}}
      palette={{}}
      onClose={vi.fn()}
      onShowIssue={vi.fn()}
      onDataChanged={vi.fn()}
    />,
  );
}

async function openEditor(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a field someone else changed", () => {
  it("keeps the assignee editor open with their value, and resends mine against it", async () => {
    const server = mockServer("assignees", { field: "assignees", current: [HOPPER] });
    renderDrawer();

    await openEditor(/edit assignees/i);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Grace Hopper/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Changed in GitLab to @hopper since you opened this.");
    expect(server.puts[0]).toEqual({ assignee_ids: [12, 11], expected_assignee_ids: [11] });
    expect(screen.getByRole("group", { name: "Edit assignees" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Apply mine anyway" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Edit assignees" })).toBeNull());
    expect(server.puts[1]).toEqual({ assignee_ids: [12, 11], expected_assignee_ids: [13] });
  });

  it("closes the milestone editor and reloads the detail on Use theirs, without a loading flash", async () => {
    const server = mockServer("milestone", { field: "milestone", current: { id: 5, title: "Sprint 5" } });
    renderDrawer();

    await openEditor(/edit milestone/i);
    const select = await screen.findByRole("combobox", { name: "Milestone" });
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Changed in GitLab to Sprint 5 since you opened this.");
    expect(server.puts[0]).toEqual({ milestone_id: 2, expected_milestone_id: 1 });

    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.queryByRole("group", { name: "Edit milestone" })).toBeNull();
    expect(screen.queryByText("Loading from GitLab...")).toBeNull();
    await waitFor(() => expect(server.details()).toBe(2));
    expect(server.puts).toHaveLength(1);
  });

  it("names a cleared due date and sends it back as the expected value", async () => {
    const server = mockServer("due-date", { field: "due_date", current: null });
    renderDrawer();

    await openEditor(/edit due date/i);
    fireEvent.change(await screen.findByLabelText("Due date"), { target: { value: "2031-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Changed in GitLab to no due date since you opened this.");
    expect(server.puts[0]).toEqual({ due_date: "2031-01-01", expected_due_date: "2030-05-06" });

    fireEvent.click(screen.getByRole("button", { name: "Apply mine anyway" }));
    await waitFor(() => expect(screen.queryByLabelText("Due date")).toBeNull());
    expect(server.puts[1]).toEqual({ due_date: "2031-01-01", expected_due_date: null });
  });

  it("resends a cleared weight (null) against their value", async () => {
    const server = mockServer("weight", { field: "weight", current: 8 });
    renderDrawer();

    await openEditor(/edit weight/i);
    await screen.findByLabelText("Weight");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Changed in GitLab to 8 since you opened this.");
    expect(server.puts[0]).toEqual({ weight: null, expected_weight: 3 });

    fireEvent.click(screen.getByRole("button", { name: "Apply mine anyway" }));
    await waitFor(() => expect(screen.queryByLabelText("Weight")).toBeNull());
    expect(server.puts[1]).toEqual({ weight: null, expected_weight: 8 });
  });

  it("keeps the typed title and closes the title editor on Use theirs", async () => {
    const server = mockServer("title", { field: "title", current: "Their title" });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent('Changed in GitLab to "Their title" since you opened this.');
    expect(server.puts[0]).toEqual({ title: "My title", expected_title: "Login fails on Safari" });
    expect(screen.getByLabelText("Title")).toHaveValue("My title");

    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.queryByLabelText("Title")).toBeNull();
    await waitFor(() => expect(server.details()).toBe(2));
  });

  it("reloads without closing another open editor when the title conflict is dropped", async () => {
    const server = mockServer("title", { field: "title", current: "Their title" });
    renderDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /edit weight/i }));
    await screen.findByLabelText("Weight");
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));

    expect(screen.queryByLabelText("Title")).toBeNull();
    await waitFor(() => expect(server.details()).toBe(2));
    expect(screen.getByLabelText("Weight")).toBeInTheDocument();
  });

  it("treats a conflict body with a wrongly typed current value as an ordinary error", async () => {
    mockServer("weight", { field: "weight", current: "heavy" as unknown as number });
    renderDrawer();

    await openEditor(/edit weight/i);
    await screen.findByLabelText("Weight");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGE);
    expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
  });

  it("shows other refusals as an ordinary error, not as a conflict", async () => {
    mockServer("weight", { field: "weight", current: 8 });
    const fn = vi.mocked(globalThis.fetch);
    const original = fn.getMockImplementation();
    fn.mockImplementation(async (input, init) =>
      String(input) === `${P}/issues/7/weight` && init?.method === "PUT"
        ? json({ detail: "GitLab denied this action for your account." }, 403)
        : (original as NonNullable<typeof original>)(input, init),
    );
    renderDrawer();

    await openEditor(/edit weight/i);
    await screen.findByLabelText("Weight");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab denied this action");
    expect(screen.queryByRole("button", { name: "Apply mine anyway" })).toBeNull();
  });
});
