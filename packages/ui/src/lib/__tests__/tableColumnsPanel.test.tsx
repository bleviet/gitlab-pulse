import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssuePanel } from "../../components/IssuePanel";
import {
  DEFAULT_LAYOUT,
  serializeLayout,
  TABLE_COLUMNS_STORAGE_KEY,
  toggleColumn,
  type TableLayout,
} from "../tableColumns";
import type { IssueFacets, IssueItem } from "../types";

const downloadTextFile = vi.hoisted(() => vi.fn());

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: () => Promise.resolve({ hits: [{ id: 3 }, { id: 2 }, { id: 1 }] }),
  fetchIssueTextSnippets: () => Promise.resolve({ snippets: [] }),
}));

vi.mock("../ruleFile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ruleFile")>()),
  downloadTextFile,
}));

function makeIssue(id: number, title: string, over: Partial<IssueItem> = {}): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title,
    state: "opened",
    created_at: "2026-11-01T00:00:00+00:00",
    updated_at: "2026-11-02T00:00:00+00:00",
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "Ann Lee",
    milestone: "v1",
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 1,
    cycle_time: null,
    is_stale: false,
    issue_type: "Bug",
    impact: "High",
    priority: "P1",
    priority_rank: 0,
    team: "default",
    stage: "Review",
    stage_type: "waiting",
    stage_order: 1,
    days_in_stage: 1,
    quality_signals: [],
    quality_hints: [],
    ...over,
  };
}

// Open by default: Beta, Zeta, then Alpha (a child of Zeta). Sorted by assignee: Alpha, Beta, Zeta. Gamma is closed.
const issues = [
  makeIssue(1, "Zeta", {
    contexts: ["proj::a"],
    labels: ["bug", "ui::x"],
    priority: "P2",
    priority_rank: 1,
    assignee: "Zed",
    created_at: "2026-11-02T23:30:00-05:00",
    age_days: 12,
    cycle_time: 5,
    milestone_due_date: "2026-11-02",
    team: null,
  }),
  makeIssue(2, "Alpha", {
    parent_id: 1,
    assignee: "Abe",
    created_at: "2026-11-01T12:00:00+00:00",
    issue_type: null,
  }),
  makeIssue(3, "Beta", { assignee: "Max", days_in_stage: 5, cycle_time: 9 }),
  makeIssue(4, "Gamma", { state: "closed", closed_at: "2026-11-05T10:00:00+00:00", priority_rank: 2 }),
];

function renderPanel(options: { viewMode?: "table" | "board"; facets?: IssueFacets; data?: IssueItem[] } = {}) {
  const onChangeFacets = vi.fn();
  render(
    <IssuePanel
      issues={options.data ?? issues}
      overviewStages={["Review"]}
      facets={options.facets ?? {}}
      globalFilters={{ team: "All", context: "All", milestone: "All", startDate: "", endDate: "", preset: "all" }}
      defaultStartDate=""
      defaultEndDate=""
      chartsVisible={false}
      viewMode={options.viewMode ?? "table"}
      labelStyles={{}}
      palette={{}}
      priorityOrder={[]}
      theme="dark"
      valueMode="count"
      onChangeViewMode={vi.fn()}
      onChangeFacets={onChangeFacets}
      onRemoveSidebarFilter={vi.fn()}
      onSetMilestone={vi.fn()}
      onClearAll={vi.fn()}
      onShowIssue={vi.fn()}
    />,
  );
  return onChangeFacets;
}

const headers = () => screen.getAllByRole("columnheader").map((th) => th.textContent);
const titles = () =>
  Array.from(document.querySelectorAll("tbody tr .issue-title-text")).map((el) => el.textContent);
const openPicker = () => fireEvent.click(screen.getByRole("button", { name: "Columns" }));
const dialog = () => screen.getByRole("dialog", { name: "Table columns" });
const box = (name: string) => within(dialog()).getByRole("checkbox", { name });
const stored = () => localStorage.getItem(TABLE_COLUMNS_STORAGE_KEY);

function cellText(issueId: number, header: string): string {
  const index = headers().indexOf(header);
  const row = document.querySelector(`tr[data-issue-id="${issueId}"]`);
  return row?.querySelectorAll("td")[index]?.textContent ?? "";
}

const everyColumn: TableLayout = DEFAULT_LAYOUT.map((column) => ({ ...column, visible: true }));

const rect = (top: number, bottom: number) =>
  ({ top, bottom, left: 0, right: 900, width: 100, height: bottom - top, x: 0, y: top }) as DOMRect;

function stubPointerEvents() {
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    },
  );
}

function layoutFile(layout: TableLayout, name = "insights-table-columns.json"): File {
  const text = serializeLayout(layout);
  const file = new File([text], name, { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => text });
  return file;
}

function chooseFile(file: File) {
  fireEvent.change(screen.getByLabelText("Column layout file"), { target: { files: [file] } });
}

describe("table columns", () => {
  beforeEach(() => downloadTextFile.mockReset());
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the same headers as before with the default layout", () => {
    renderPanel();
    expect(headers()).toEqual(["Title", "Context", "Stage", "Priority", "In stage", "Milestone", "Assignee"]);
    expect(titles()).toEqual(["Beta", "Zeta", "↳Alpha"]);
  });

  it("lists Title as fixed, then every column with its hint, and a dialog role", () => {
    renderPanel();
    openPicker();
    const title = box("Title");
    expect(title).toBeChecked();
    expect(title).toBeDisabled();
    expect(dialog()).toHaveTextContent("Always shown");
    expect(dialog()).toHaveTextContent("Hidden while no issue has one");
    expect(dialog()).toHaveTextContent("Hidden while filtered to one stage");
    expect(dialog()).toHaveTextContent("Hidden while no issue on the page has one");
    expect(within(dialog()).getAllByRole("checkbox")).toHaveLength(19);
    expect(box("Stage")).toBeChecked();
    expect(box("Team")).not.toBeChecked();
  });

  it("hides a column at once and keeps the choice", () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Stage"));
    expect(headers()).toEqual(["Title", "Context", "Priority", "In stage", "Milestone", "Assignee"]);
    expect(stored()).not.toBeNull();
  });

  it("shows a new column with its cells in the existing style", () => {
    renderPanel({ facets: { state: "all" } });
    openPicker();
    for (const name of ["Type", "Created", "Closed", "Age", "Cycle time", "Milestone due", "State", "Team"]) {
      fireEvent.click(box(name));
    }
    expect(headers().slice(-8)).toEqual([
      "Type",
      "Team",
      "State",
      "Age",
      "Created",
      "Closed",
      "Cycle time",
      "Milestone due",
    ]);
    expect(cellText(1, "Type")).toBe("Bug");
    expect(cellText(2, "Type")).toBe("—");
    expect(cellText(1, "Team")).toBe("—");
    expect(cellText(1, "State")).toBe("Open");
    expect(cellText(4, "State")).toBe("Closed");
    expect(cellText(1, "Age")).toBe("12 d");
    expect(cellText(1, "Cycle time")).toBe("5 d");
    expect(cellText(4, "Cycle time")).toBe("—");
    expect(cellText(1, "Closed")).toBe("—");
    expect(cellText(4, "Closed")).toBe("Nov 5, 2026");
  });

  it("shows dates as UTC calendar days and a plain due date without a time zone shift", () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Created"));
    fireEvent.click(box("Milestone due"));
    expect(cellText(1, "Created")).toBe("Nov 3, 2026");
    expect(cellText(3, "Created")).toBe("Nov 1, 2026");
    expect(cellText(1, "Milestone due")).toBe("Nov 2, 2026");
    expect(cellText(3, "Milestone due")).toBe("—");
  });

  it("sorts dates chronologically and empty values last in both directions", () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Created"));
    fireEvent.click(box("Cycle time"));
    const sortCycle = screen.getByRole("button", { name: "Cycle time" });
    fireEvent.click(sortCycle);
    expect(titles()).toEqual(["Beta", "Zeta", "Alpha"]);
    fireEvent.click(sortCycle);
    expect(titles()).toEqual(["Zeta", "Beta", "Alpha"]);
    const sortCreated = screen.getByRole("button", { name: "Created" });
    fireEvent.click(sortCreated);
    expect(titles()).toEqual(["Zeta", "Alpha", "Beta"]);
    fireEvent.click(sortCreated);
    expect(titles()).toEqual(["Beta", "Alpha", "Zeta"]);
  });

  it("shows labels as pills that filter like the context ones", () => {
    const onChangeFacets = renderPanel();
    openPicker();
    fireEvent.click(box("Labels"));
    expect(cellText(1, "Labels")).toContain("bug");
    expect(cellText(3, "Labels")).toBe("—");
    const buttons = screen.getAllByTitle("Filter by this label");
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1] ?? document.body);
    expect(onChangeFacets).toHaveBeenLastCalledWith({ label: "bug" });
  });

  it("moves a column with the buttons and keeps the focus on the button", () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Move Priority up" }));
    expect(headers().slice(0, 4)).toEqual(["Title", "Context", "Priority", "Stage"]);
    expect(screen.getByRole("button", { name: "Move Priority up" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Move Priority down" }));
    expect(headers().slice(0, 4)).toEqual(["Title", "Context", "Stage", "Priority"]);
    expect(screen.getByRole("button", { name: "Move Priority down" })).toHaveFocus();
  });

  it("moves the focus to the other button when the pressed one reaches the edge", () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Move Stage up" }));
    expect(headers().slice(0, 3)).toEqual(["Title", "Stage", "Context"]);
    expect(screen.getByRole("button", { name: "Move Stage up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Stage down" })).toHaveFocus();
  });

  it("repeats the move for clicks at the same spot until the mouse leaves it", () => {
    stubPointerEvents();
    renderPanel();
    openPicker();
    const spot = () => document.querySelector(".column-picker-repeat");
    fireEvent.click(screen.getByRole("button", { name: "Move Assignee up" }), { detail: 1, clientX: 300, clientY: 200 });
    fireEvent.click(spot() as Element, { detail: 2 });
    fireEvent.click(spot() as Element, { detail: 3 });
    expect(headers().slice(0, 4)).toEqual(["Title", "Context", "Stage", "Assignee"]);
    for (let i = 0; i < 5; i++) fireEvent.click(spot() as Element, { detail: 1 });
    expect(headers().slice(0, 4)).toEqual(["Title", "Assignee", "Context", "Stage"]);
    fireEvent.pointerLeave(spot() as Element);
    expect(spot()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move Stage up" }), { detail: 0 });
    expect(spot()).toBeNull();
  });

  it("drags a row by its grip with pointer events", () => {
    vi.stubGlobal(
      "PointerEvent",
      class extends MouseEvent {
        readonly pointerId: number;
        constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "UL") return rect(0, 600);
      const index = this.tagName === "LI" ? Array.from(this.parentElement?.children ?? []).indexOf(this) : 0;
      return { top: index * 30, bottom: index * 30 + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: 0 } as DOMRect;
    });
    renderPanel();
    openPicker();
    const grip = document.querySelector('[data-column-id="milestone"] .column-picker-grip');
    expect(grip).toHaveAttribute("aria-hidden", "true");
    expect(grip).not.toHaveAttribute("tabindex");
    fireEvent.pointerDown(grip as Element, { pointerId: 1, button: 0, clientY: 150 });
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 45 });
    expect(headers()).toEqual(["Title", "Milestone", "Context", "Stage", "Priority", "In stage", "Assignee"]);
    fireEvent.pointerUp(document, { pointerId: 1 });
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 100 });
    expect(headers()[1]).toBe("Milestone");
    expect(stored()).toContain('"id":"milestone"');
  });

  it("moves a column only when the pointer would lie inside it after the swap, with rows of unequal height", () => {
    stubPointerEvents();
    const heights: Record<string, number> = { context: 41, stage: 31, priority: 41 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "UL") return rect(0, 600);
      if (this.tagName !== "LI") return rect(0, 0);
      const rows = Array.from(this.parentElement?.children ?? []) as HTMLElement[];
      const height = (row: HTMLElement) => heights[row.dataset.columnId ?? ""] ?? 31;
      const top = rows.slice(0, rows.indexOf(this)).reduce((sum, row) => sum + height(row), 0);
      return rect(top, top + height(this));
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const layoutWrites = () => setItem.mock.calls.filter(([key]) => key === TABLE_COLUMNS_STORAGE_KEY).length;
    renderPanel();
    openPicker();
    // Title 0-31, Context 31-72, Stage 72-103, Priority 103-144.
    const grip = document.querySelector('[data-column-id="stage"] .column-picker-grip') as Element;
    fireEvent.pointerDown(grip, { pointerId: 1, button: 0, clientY: 90 });
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 65 });
    expect(headers().slice(0, 3)).toEqual(["Title", "Context", "Stage"]);
    expect(layoutWrites()).toBe(0);
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 60 });
    expect(headers().slice(0, 3)).toEqual(["Title", "Stage", "Context"]);
    expect(layoutWrites()).toBe(1);
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 65 });
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 61 });
    expect(headers().slice(0, 3)).toEqual(["Title", "Stage", "Context"]);
    expect(layoutWrites()).toBe(1);
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 1000 });
    expect(headers().slice(-1)).toEqual(["Stage"]);
    fireEvent.pointerMove(document, { pointerId: 1, clientY: -50 });
    expect(headers()[1]).toBe("Stage");
    fireEvent.pointerUp(document, { pointerId: 1 });
    // Stage 31-62, Context 62-103: the tall row past the short one, then held still.
    const tall = document.querySelector('[data-column-id="context"] .column-picker-grip') as Element;
    fireEvent.pointerDown(tall, { pointerId: 1, button: 0, clientY: 80 });
    for (const [clientY, order] of [
      [66, ["Stage", "Context"]],
      [60, ["Context", "Stage"]],
      [66, ["Context", "Stage"]],
      [74, ["Stage", "Context"]],
    ] as const) {
      for (let i = 0; i < 3; i++) {
        fireEvent.pointerMove(document, { pointerId: 1, clientY });
        expect(headers().slice(1, 3)).toEqual(order);
      }
    }
    fireEvent.pointerUp(document, { pointerId: 1 });
  });

  it("opens upward when there is no room below, inside the window", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(500);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(470, 500));
    renderPanel();
    openPicker();
    expect(dialog().style.bottom).toBe("38px");
    expect(dialog().style.top).toBe("auto");
    expect(dialog().style.maxHeight).toBe("450px");
  });

  it("opens downward when there is room below, even with more above, and limits the height to it", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(500, 530));
    renderPanel();
    openPicker();
    expect(dialog().style.top).toBe("538px");
    expect(dialog().style.maxHeight).toBe("350px");
  });

  it("fills the window, overlapping the button, when neither side has room", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(100, 130));
    renderPanel();
    openPicker();
    expect(dialog().style.top).toBe("12px");
    expect(dialog().style.maxHeight).toBe("276px");
  });

  it("stays in the window when the page scrolls the button out of it", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
    const button = vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(-80, -50));
    renderPanel();
    openPicker();
    expect(dialog().style.top).toBe("12px");
    expect(dialog().style.maxHeight).toBe("876px");
    button.mockReturnValue(rect(1000, 1030));
    fireEvent.scroll(document);
    expect(dialog().style.bottom).toBe("12px");
    expect(dialog().style.maxHeight).toBe("876px");
  });

  it("returns the focus to the button when closed with the X", () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Close columns" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Columns" })).toHaveFocus();
  });

  it("sorts text columns A to Z on the first click, also when the first row has no value", () => {
    renderPanel({ data: [makeIssue(1, "One", { team: null, days_in_stage: 9 }), makeIssue(2, "Two", { team: "Beta" }), makeIssue(3, "Three", { team: "Alpha" })] });
    openPicker();
    fireEvent.click(box("Team"));
    fireEvent.click(screen.getByRole("button", { name: "Team" }));
    expect(titles()).toEqual(["Three", "Two", "One"]);
  });

  it("scrolls the list while a row is held at its end", async () => {
    stubPointerEvents();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect(0, 100));
    renderPanel();
    openPicker();
    const list = document.querySelector(".column-picker-list") as HTMLElement;
    fireEvent.pointerDown(document.querySelector('[data-column-id="stage"] .column-picker-grip') as Element, { button: 0 });
    fireEvent.pointerMove(document, { clientY: 95 });
    await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0));
    fireEvent.pointerUp(document);
  });

  it("stays below the top bar, which is drawn over it", () => {
    const bar = document.createElement("header");
    bar.className = "insights-topbar";
    bar.getBoundingClientRect = () => rect(0, 120);
    document.body.append(bar);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(480);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(300, 330));
    renderPanel();
    openPicker();
    expect(dialog().style.top).toBe("132px");
    expect(dialog().style.maxHeight).toBe("336px");
    bar.remove();
  });

  it("keeps the Quality hints column, and its sort, while it is the sorted column on a page without hints", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      makeIssue(10 + i, `Issue ${10 + i}`, {
        days_in_stage: 100 - i,
        quality_hints: i === 3 ? ["No owner"] : [],
      }),
    );
    renderPanel({ data: many });
    fireEvent.click(screen.getByRole("button", { name: "10" }));
    expect(headers()).toContain("Quality hints");
    const sort = screen.getByRole("button", { name: "Quality hints" });
    fireEvent.click(sort);
    expect(titles()[0]).toBe("Issue 13");
    fireEvent.click(sort);
    expect(titles()[0]).toBe("Issue 13");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(titles()).toHaveLength(2);
    expect(headers()).toContain("Quality hints");
    fireEvent.click(screen.getByRole("button", { name: "Quality hints" }));
    expect(headers()).not.toContain("Quality hints");
  });

  it("keeps the layout across a remount", () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Stage"));
    fireEvent.click(box("Team"));
    cleanup();
    renderPanel();
    expect(headers()).toEqual(["Title", "Context", "Priority", "In stage", "Milestone", "Assignee", "Team"]);
  });

  it("resets to the default layout and forgets the stored one", () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Stage"));
    fireEvent.click(screen.getByRole("button", { name: "Move Assignee up" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(headers()).toEqual(["Title", "Context", "Stage", "Priority", "In stage", "Milestone", "Assignee"]);
    expect(box("Stage")).toBeChecked();
    expect(stored()).toBeNull();
  });

  it("behaves as unsorted when the sorted column is hidden: default order and indentation", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    expect(titles()).toEqual(["Alpha", "Beta", "Zeta"]);
    openPicker();
    fireEvent.click(box("Assignee"));
    expect(titles()).toEqual(["Beta", "Zeta", "↳Alpha"]);
  });

  it("counts the group row across the columns when Quality hints is removed", async () => {
    localStorage.setItem(
      TABLE_COLUMNS_STORAGE_KEY,
      serializeLayout(toggleColumn(DEFAULT_LAYOUT, "quality_hints")),
    );
    renderPanel({ facets: { query: "zeta", desc: true } });
    const cell = await waitFor(() => {
      const found = document.querySelector(".issue-group-row td");
      expect(found).not.toBeNull();
      return found as Element;
    });
    expect(headers()).toHaveLength(7);
    expect(cell.getAttribute("colspan")).toBe(String(headers().length));
  });

  it("counts the group row as before while Quality hints is a column without hints", async () => {
    renderPanel({ facets: { query: "zeta", desc: true } });
    const cell = await waitFor(() => {
      const found = document.querySelector(".issue-group-row td");
      expect(found).not.toBeNull();
      return found as Element;
    });
    expect(cell.getAttribute("colspan")).toBe(String(headers().length));
  });

  it("closes on Escape and returns the focus to the button, and on a press outside", () => {
    renderPanel();
    openPicker();
    expect(dialog()).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Columns" })).toHaveFocus();
    openPicker();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("saves the layout through the host or a download as JSON", () => {
    downloadTextFile.mockResolvedValue(undefined);
    renderPanel();
    openPicker();
    fireEvent.click(box("Team"));
    fireEvent.click(screen.getByRole("button", { name: "Save to file" }));
    expect(downloadTextFile).toHaveBeenCalledWith(
      "insights-table-columns.json",
      serializeLayout(toggleColumn(DEFAULT_LAYOUT, "team")),
      "application/json",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows an error when saving fails", async () => {
    downloadTextFile.mockRejectedValue(new Error("denied"));
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Save to file" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The layout could not be saved.");
  });

  it("restores a saved layout, applies it at once and keeps it", async () => {
    renderPanel();
    openPicker();
    const file = layoutFile(toggleColumn(DEFAULT_LAYOUT, "stage"));
    chooseFile(file);
    await waitFor(() =>
      expect(headers()).toEqual(["Title", "Context", "Priority", "In stage", "Milestone", "Assignee"]),
    );
    expect(stored()).toBe(serializeLayout(toggleColumn(DEFAULT_LAYOUT, "stage")));
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(headers()).toContain("Stage");
    chooseFile(file);
    await waitFor(() => expect(headers()).not.toContain("Stage"));
  });

  it("refuses a file that is not a saved layout and changes nothing", async () => {
    renderPanel();
    openPicker();
    fireEvent.click(box("Team"));
    const before = stored();
    const bad = new File(["nope"], "x.json");
    Object.defineProperty(bad, "text", { value: async () => "nope" });
    chooseFile(bad);
    expect(await screen.findByRole("alert")).toHaveTextContent("This file is not a saved column layout.");
    expect(headers()).toContain("Team");
    expect(stored()).toBe(before);
    chooseFile(layoutFile(everyColumn));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    chooseFile(bad);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Close columns" }));
    openPicker();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("has no Columns button in the board", () => {
    renderPanel({ viewMode: "board" });
    expect(screen.queryByRole("button", { name: "Columns" })).toBeNull();
  });
});
