import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewIssueDialog } from "../../components/NewIssueDialog";
import type { CreatedIssue, IssueItem } from "../types";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const issueOf = (id: number, projectId: number, path: string) =>
  ({
    id,
    iid: id,
    project_id: projectId,
    title: `Issue ${id}`,
    state: "opened",
    labels: [],
    web_url: `https://gitlab.example.com/${path}/-/issues/${id}`,
  }) as unknown as IssueItem;

const WEB = issueOf(1, 3, "acme/web");
const API = issueOf(2, 4, "acme/api");

const CREATED: CreatedIssue = { id: 900, iid: 15, project_id: 3, web_url: "https://gitlab.example.com/acme/web/-/issues/15" };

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

const ADA = { id: 11, name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
const BUG = { name: "bug", color: "#d9534f", text_color: "#ffffff" };
const MILESTONE = { id: 31, title: "v1", state: "active", due_date: null, from_group: false };

/** The reads of one project: its templates and their content, labels, members and milestones. */
function projectRoutes(
  id: number,
  options: { templates?: { key: string; name: string; content: string }[]; labels?: unknown[] } = {},
): Record<string, Handler> {
  const base = `/api/gitlab/projects/${id}`;
  const templates = options.templates ?? [];
  return {
    [`GET ${base}/templates/issues`]: () => json(templates.map(({ key, name }) => ({ key, name }))),
    ...Object.fromEntries(
      templates.map((t) => [`GET ${base}/templates/issues/${encodeURIComponent(t.key)}`, () => json({ content: t.content })]),
    ),
    [`GET ${base}/labels`]: () => json(options.labels ?? [BUG]),
    [`GET ${base}/members?query=`]: () => json([ADA]),
    [`GET ${base}/milestones`]: () => json([MILESTONE]),
  };
}

const TEMPLATES = [
  { key: "Bug report", name: "Bug report", content: "## Bug\n" },
  { key: "default", name: "Default", content: "## Default text\n" },
];

function renderDialog(issues: IssueItem[] = [WEB]) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(<NewIssueDialog issues={issues} onClose={onClose} onCreated={onCreated} />);
  return { onClose, onCreated };
}

const title = () => screen.getByLabelText("Title");
const submit = () => screen.getByRole("button", { name: "Create issue" });
const description = () => screen.getByRole("textbox", { name: "Description" });

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("New issue dialog", () => {
  it("preselects the only project and keeps Create off until the title has text", async () => {
    mockFetch(projectRoutes(3));
    renderDialog();

    expect(screen.getByLabelText("Project")).toHaveValue("3");
    expect(title()).toHaveFocus();
    expect(submit()).toBeDisabled();
    fireEvent.change(title(), { target: { value: "   " } });
    expect(submit()).toBeDisabled();
    fireEvent.change(title(), { target: { value: " Real title " } });
    expect(submit()).toBeEnabled();
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
  });

  it("asks for a project when there are several, and shows nothing else until one is chosen", async () => {
    mockFetch({ ...projectRoutes(3), ...projectRoutes(4) });
    renderDialog([WEB, API]);

    const project = screen.getByLabelText("Project");
    expect(project).toHaveValue("");
    expect(within(project).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Select a project",
      "acme/api",
      "acme/web",
    ]);
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(submit()).toBeDisabled();
    fireEvent.change(project, { target: { value: "3" } });
    expect(await screen.findByLabelText("Title")).toBeInTheDocument();
  });

  it("clears labels, assignees and milestone when the project changes, and loads the new project's templates", async () => {
    const fetchMock = mockFetch({
      ...projectRoutes(3),
      ...projectRoutes(4, { labels: [{ name: "api-only", color: "#336699", text_color: "#ffffff" }] }),
    });
    renderDialog([WEB, API]);

    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "3" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "bug" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Ada Lovelace/ }));
    await screen.findByRole("option", { name: "v1" });
    fireEvent.change(screen.getByLabelText("Milestone"), { target: { value: "31" } });
    expect(screen.getByRole("checkbox", { name: "bug" })).toBeChecked();

    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "4" } });
    await screen.findByRole("checkbox", { name: "api-only" });

    expect(screen.queryByRole("checkbox", { name: "bug" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "api-only" })).not.toBeChecked();
    expect(await screen.findByRole("checkbox", { name: /Ada Lovelace/ })).not.toBeChecked();
    expect(screen.getByLabelText("Milestone")).toHaveValue("");
    expect(fetchMock).toHaveBeenCalledWith("/api/gitlab/projects/4/templates/issues", expect.anything());
  });

  it("preselects a template named Default in any case and fills the description with it", async () => {
    const fetchMock = mockFetch(projectRoutes(3, { templates: TEMPLATES }));
    renderDialog();

    await waitFor(() => expect(description()).toHaveValue("## Default text\n"));
    expect(screen.getByLabelText("Template")).toHaveValue("default");
    expect(fetchMock).toHaveBeenCalledWith("/api/gitlab/projects/3/templates/issues/default", expect.anything());
    expect(within(screen.getByLabelText("Template")).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "No template",
      "Bug report",
      "Default",
    ]);
  });

  it("replaces an untouched template at once, and asks before replacing text the user typed", async () => {
    mockFetch(projectRoutes(3, { templates: TEMPLATES }));
    renderDialog();
    await waitFor(() => expect(description()).toHaveValue("## Default text\n"));

    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "Bug report" } });
    await waitFor(() => expect(description()).toHaveValue("## Bug\n"));
    expect(screen.queryByRole("alertdialog", { name: "Replace the description" })).toBeNull();

    fireEvent.change(description(), { target: { value: "My own words" } });
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "default" } });
    const confirm = await screen.findByRole("alertdialog", { name: "Replace the description" });
    expect(description()).toHaveValue("My own words");

    fireEvent.click(within(confirm).getByRole("button", { name: "Keep my text" }));
    expect(screen.queryByRole("alertdialog", { name: "Replace the description" })).toBeNull();
    expect(description()).toHaveValue("My own words");
    expect(screen.getByLabelText("Template")).toHaveValue("Bug report");

    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "default" } });
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    expect(description()).toHaveValue("## Default text\n");
    expect(screen.getByLabelText("Template")).toHaveValue("default");
  });

  it("does not put the Default template over a description typed while the templates loaded", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockFetch({
      ...projectRoutes(3, { templates: TEMPLATES }),
      "GET /api/gitlab/projects/3/templates/issues": async () => {
        await gate;
        return json(TEMPLATES.map(({ key, name }) => ({ key, name })));
      },
    });
    renderDialog();

    fireEvent.change(description(), { target: { value: "Typed first" } });
    release();
    await waitFor(() => expect(screen.getByLabelText("Template")).toBeEnabled());
    expect(description()).toHaveValue("Typed first");
    expect(screen.getByLabelText("Template")).toHaveValue("");
  });

  it("sends the chosen fields and hands the created issue on", async () => {
    const fetchMock = mockFetch({
      ...projectRoutes(3, { templates: TEMPLATES }),
      "POST /api/gitlab/projects/3/issues": () => json(CREATED),
    });
    const { onCreated } = renderDialog();
    await waitFor(() => expect(description()).toHaveValue("## Default text\n"));

    fireEvent.change(title(), { target: { value: "  Broken login " } });
    fireEvent.change(description(), { target: { value: "Steps" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "bug" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Ada Lovelace/ }));
    await screen.findByRole("option", { name: "v1" });
    fireEvent.change(screen.getByLabelText("Milestone"), { target: { value: "31" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2030-05-06" } });
    fireEvent.change(screen.getByLabelText("Weight"), { target: { value: "3" } });
    fireEvent.click(submit());

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(CREATED));
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      title: "Broken login",
      description: "Steps",
      labels: ["bug"],
      assignee_ids: [11],
      milestone_id: 31,
      due_date: "2030-05-06",
      weight: 3,
    });
  });

  it("sends null for the fields left empty", async () => {
    const fetchMock = mockFetch({
      ...projectRoutes(3),
      "POST /api/gitlab/projects/3/issues": () => json(CREATED),
    });
    const { onCreated } = renderDialog();

    fireEvent.change(title(), { target: { value: "Only a title" } });
    fireEvent.click(submit());

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      title: "Only a title",
      description: "",
      labels: [],
      assignee_ids: [],
      milestone_id: null,
      due_date: null,
      weight: null,
    });
  });

  it("shows a refusal in the form and keeps everything that was typed", async () => {
    mockFetch({
      ...projectRoutes(3),
      "POST /api/gitlab/projects/3/issues": () => json({ detail: "Milestone is not a valid milestone" }, 422),
    });
    const { onCreated } = renderDialog();

    fireEvent.change(title(), { target: { value: "Keep me" } });
    fireEvent.change(description(), { target: { value: "And me" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "bug" }));
    fireEvent.click(submit());

    const alert = await screen.findByText("Milestone is not a valid milestone");
    expect(alert).toHaveAttribute("role", "alert");
    expect(title()).toHaveValue("Keep me");
    expect(description()).toHaveValue("And me");
    expect(screen.getByRole("checkbox", { name: "bug" })).toBeChecked();
    expect(submit()).toBeEnabled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("shows one message instead of four errors when every project load answers 401, and keeps Create off", async () => {
    const base = "/api/gitlab/projects/3";
    const denied = () => json({ detail: "A personal GitLab access token is required for this action." }, 401);
    mockFetch({
      [`GET ${base}/templates/issues`]: () => json({ detail: "No GitLab token available." }, 401),
      [`GET ${base}/labels`]: () => json({ detail: "No GitLab token available." }, 401),
      [`GET ${base}/members?query=`]: denied,
      [`GET ${base}/milestones`]: denied,
    });
    renderDialog();

    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("Creating issues needs a GitLab access token with the api scope.");
    fireEvent.change(title(), { target: { value: "Typed" } });
    expect(submit()).toBeDisabled();
  });

  it("keeps other load errors on their own field", async () => {
    mockFetch({
      ...projectRoutes(3),
      "GET /api/gitlab/projects/3/labels": () => json({ detail: "GitLab request failed." }, 502),
    });
    renderDialog();

    expect(await screen.findByText("GitLab request failed.")).toBeInTheDocument();
    expect(screen.queryByText(/Creating issues needs/)).toBeNull();
    fireEvent.change(title(), { target: { value: "Typed" } });
    expect(submit()).toBeEnabled();
  });

  it("disables the form while the issue is being created", async () => {
    let release: (response: Response) => void = () => undefined;
    const fetchMock = mockFetch({
      ...projectRoutes(3),
      "POST /api/gitlab/projects/3/issues": () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    renderDialog();

    fireEvent.change(title(), { target: { value: "Slow" } });
    fireEvent.click(submit());
    expect(await screen.findByRole("button", { name: "Creating..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(title()).toBeDisabled();
    fireEvent.submit(title().closest("form") as HTMLFormElement);
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
    release(json(CREATED));
  });

  describe("closing", () => {
    it("closes at once when nothing was typed, by Escape, Cancel, the X and the backdrop", async () => {
      mockFetch(projectRoutes(3));
      const { onClose } = renderDialog();
      await screen.findByText("Ada Lovelace");

      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(document.querySelector(".modal-backdrop") as HTMLElement);
      expect(onClose).toHaveBeenCalledTimes(4);
    });

    it("does not count an untouched template as typed text", async () => {
      mockFetch(projectRoutes(3, { templates: TEMPLATES }));
      const { onClose } = renderDialog();
      await waitFor(() => expect(description()).toHaveValue("## Default text\n"));

      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
      ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
      ["the backdrop", () => fireEvent.click(document.querySelector(".modal-backdrop") as HTMLElement)],
    ])("asks before %s discards a title", async (_name, close) => {
      mockFetch(projectRoutes(3));
      const { onClose } = renderDialog();
      fireEvent.change(title(), { target: { value: "Typed" } });

      close();
      const confirm = screen.getByRole("alertdialog", { name: "Discard this issue" });
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.click(within(confirm).getByRole("button", { name: "Keep editing" }));
      expect(screen.queryByRole("alertdialog", { name: "Discard this issue" })).toBeNull();
      expect(title()).toHaveValue("Typed");

      close();
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("asks before discarding a description, and Escape on the question keeps editing", async () => {
      mockFetch(projectRoutes(3));
      const { onClose } = renderDialog();
      fireEvent.change(description(), { target: { value: "Typed" } });

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByRole("alertdialog", { name: "Discard this issue" })).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("alertdialog", { name: "Discard this issue" })).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
