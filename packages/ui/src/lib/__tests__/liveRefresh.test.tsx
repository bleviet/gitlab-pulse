import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import type { IssueDetail, IssueEditState, IssueItem, IssueMember } from "../types";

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
const OLD = "2026-01-02T00:00:00Z";
const NEWER = "2026-01-03T00:00:00Z";
const REST_MS = "2026-01-02T00:00:00.456Z";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Answers the drawer's reads; `detail` is what the next detail request returns, `hold` delays it. */
function mockServer() {
  const state = {
    detail: makeDetail(),
    details: 0,
    hold: null as Promise<void> | null,
    /** Detail requests that fail like an aborted fetch when their signal fires while they are held. */
    abortable: false,
  };
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    if (key === "GET /api/gitlab/user") return json({ name: "Me", username: "me", avatar_url: null, web_url: null });
    if (key === `GET ${P}/issues/7`) {
      state.details += 1;
      if (state.details > 1 && state.hold) {
        const signal = init?.signal;
        if (state.abortable && signal) {
          await new Promise<void>((resolve, reject) => {
            signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
            void state.hold?.then(resolve);
          });
        } else {
          await state.hold;
        }
      }
      return json(state.detail);
    }
    if (key === `GET ${P}/issues/7/edit`) return json({ ...EDIT, updated_at: state.detail.updated_at });
    if (key === `GET ${P}/members?query=`) return json([ADA]);
    if (key === `PUT ${P}/issues/7/title`) {
      state.detail = makeDetail({ title: "Renamed", updated_at: NEWER });
      return json(state.detail);
    }
    if (key === `POST ${P}/sync`) return json({ success: true });
    throw new Error(`Unexpected request: ${key}`);
  });
  vi.stubGlobal("fetch", fn);
  return state;
}

function drawer(open: IssueItem) {
  return (
    <IssueDrawer
      issue={open}
      issues={[open]}
      labelStyles={{}}
      palette={{}}
      onClose={vi.fn()}
      onShowIssue={vi.fn()}
      onDataChanged={vi.fn()}
    />
  );
}

const withUpdatedAt = (updatedAt: string): IssueItem => ({ ...issue, updated_at: updatedAt });

const BAR = "This issue was updated in GitLab.";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("insights_gitlab_token", "glpat-secret");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a change made in GitLab while the drawer is open", () => {
  it("is fetched quietly when the dashboard has a newer updated_at and nothing is being edited", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(issue));
    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();

    let release = (): void => undefined;
    server.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.detail = makeDetail({ description_html: "<p>Changed by someone</p>", updated_at: NEWER });
    rerender(drawer(withUpdatedAt(NEWER)));

    await waitFor(() => expect(server.details).toBe(2));
    expect(screen.getByText("Steps to reproduce")).toBeInTheDocument();
    expect(screen.queryByText("Loading from GitLab...")).toBeNull();
    release();
    expect(await screen.findByText("Changed by someone")).toBeInTheDocument();
    expect(screen.queryByText(BAR)).toBeNull();
  });

  it("is not stale when the dashboard has milliseconds and the detail only seconds of the same instant", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(withUpdatedAt(REST_MS)));
    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    rerender(drawer(withUpdatedAt("2026-01-02T00:00:00.999Z")));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(server.details).toBe(1);
    expect(screen.queryByText(BAR)).toBeNull();

    server.detail = makeDetail({ updated_at: "2026-01-02T00:00:01Z" });
    rerender(drawer(withUpdatedAt("2026-01-02T00:00:01.000Z")));
    expect(await screen.findByText(BAR)).toBeInTheDocument();
  });

  it("keeps an always-present empty status region while nothing changed", async () => {
    mockServer();
    render(drawer(issue));
    await screen.findByText("Steps to reproduce");
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
  });

  it("ignores a quiet reload that was superseded, and shows no error or bar for it", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(issue));
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    server.detail = makeDetail({ description_html: "<p>Changed by someone</p>", updated_at: NEWER });
    rerender(drawer(withUpdatedAt(NEWER)));
    await screen.findByText(BAR);

    let release = (): void => undefined;
    server.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.abortable = true;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(server.details).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(server.details).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("alert")).toBeNull();
    release();

    expect(await screen.findByText("Changed by someone")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(BAR)).toBeNull();
  });

  it("does not trigger a fetch when the dashboard is not newer, as after the drawer's own write", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(issue));
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Renamed"));

    // The sync after the write brings the dashboard to the same timestamp the write returned.
    rerender(drawer(withUpdatedAt(NEWER)));
    rerender(drawer(withUpdatedAt(OLD)));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(server.details).toBe(1);
    expect(screen.queryByText(BAR)).toBeNull();
  });

  it("shows a bar instead of fetching while an editor is open, and Reload keeps the editor and its text", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(issue));
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My half-typed title" } });

    server.detail = makeDetail({ description_html: "<p>Changed by someone</p>", updated_at: NEWER });
    rerender(drawer(withUpdatedAt(NEWER)));

    expect(await screen.findByText(BAR)).toHaveAttribute("role", "status");
    expect(server.details).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByText("Changed by someone")).toBeInTheDocument();
    expect(screen.queryByText(BAR)).toBeNull();
    expect(screen.getByLabelText("Title")).toHaveValue("My half-typed title");
  });

  it("shows the bar while the comment box has unsent text", async () => {
    const server = mockServer();
    const { rerender } = render(drawer(issue));
    const box = await screen.findByRole("textbox", { name: "Comment" });
    fireEvent.change(box, { target: { value: "Half a thought" } });

    server.detail = makeDetail({ updated_at: NEWER });
    rerender(drawer(withUpdatedAt(NEWER)));
    expect(await screen.findByText(BAR)).toBeInTheDocument();
    expect(server.details).toBe(1);
    expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue("Half a thought");
  });

  it("is checked again when the tab becomes visible after 60 seconds, not before", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-02-01T10:00:00Z") });
    const server = mockServer();
    render(drawer(issue));
    expect(await screen.findByText("Steps to reproduce")).toBeInTheDocument();

    server.detail = makeDetail({ description_html: "<p>Changed by someone</p>", updated_at: NEWER });
    vi.setSystemTime(new Date("2026-02-01T10:00:30Z"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(server.details).toBe(1);

    vi.setSystemTime(new Date("2026-02-01T10:01:01Z"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("Changed by someone")).toBeInTheDocument();
    expect(server.details).toBe(2);
  });

  it("is checked on becoming visible but only announced when an editor is open", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-02-01T10:00:00Z") });
    const server = mockServer();
    render(drawer(issue));
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));

    server.detail = makeDetail({ description_html: "<p>Changed by someone</p>", updated_at: NEWER });
    vi.setSystemTime(new Date("2026-02-01T10:02:00Z"));
    document.dispatchEvent(new Event("visibilitychange"));

    expect(await screen.findByText(BAR)).toBeInTheDocument();
    expect(screen.queryByText("Changed by someone")).toBeNull();
    expect(screen.getByLabelText("Title")).toBeInTheDocument();
  });

  it("says nothing on becoming visible when the issue did not change", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-02-01T10:00:00Z") });
    const server = mockServer();
    render(drawer(issue));
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));

    vi.setSystemTime(new Date("2026-02-01T10:02:00Z"));
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(server.details).toBe(2));

    expect(screen.queryByText(BAR)).toBeNull();
  });
});
