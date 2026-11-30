import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReleaseTimeline } from "../../components/charts/ReleaseTimeline";
import type { IssueItem } from "../types";

const baseIssue: IssueItem = {
  id: 1,
  iid: 1,
  project_id: 101,
  title: "Issue",
  state: "opened",
  created_at: "2026-10-01T00:00:00+00:00",
  updated_at: "2026-10-02T00:00:00+00:00",
  closed_at: null,
  labels: [],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  web_url: null,
  assignee: "alex",
  milestone: null,
  milestone_id: null,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 5,
  cycle_time: null,
  is_stale: false,
  issue_type: "Task",
  impact: null,
  priority: "P2",
  priority_rank: 1,
  team: "default",
  stage: "Implementation",
  stage_type: "active",
  stage_order: 1,
  days_in_stage: 2,
  quality_signals: [],
  quality_hints: [],
};

function milestone(id: number, title: string, due: string): IssueItem {
  return { ...baseIssue, id, milestone: title, milestone_id: id, milestone_due_date: due };
}

const issues: IssueItem[] = [
  milestone(1, "old", "2026-03-01T00:00:00Z"),
  milestone(2, "cur", "2026-10-01T00:00:00Z"),
  milestone(3, "fut", "2027-03-01T00:00:00Z"),
  milestone(4, "far", "2100-01-01T00:00:00Z"),
];

function renderTimeline(onSelectMilestone = vi.fn()) {
  render(
    <ReleaseTimeline
      issues={issues}
      palette={{}}
      highlightMilestone={null}
      variant="compact"
      unscheduledCount={0}
      unscheduledOpenCount={0}
      isUnscheduledActive={false}
      onSelectMilestone={onSelectMilestone}
    />,
  );
  return onSelectMilestone;
}

const timeline = (): HTMLElement => screen.getByLabelText(/^Milestone release timeline/);
const milestoneButton = (title: string): HTMLElement =>
  screen.getByRole("button", { name: new RegExp(`^Milestone ${title},`) });
const hasMilestone = (title: string): boolean =>
  screen.queryByRole("button", { name: new RegExp(`^Milestone ${title},`) }) !== null;

function dragBy(target: Element, dx: number): void {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: 500 });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 500 + dx, buttons: 1 });
  fireEvent.pointerUp(target, { pointerId: 1, clientX: 500 + dx });
}

describe("ReleaseTimeline panning", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T00:00:00Z"));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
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
    Object.defineProperty(Element.prototype, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  });

  it("starts on the one-year window with the earlier and later controls", () => {
    renderTimeline();

    expect(hasMilestone("old")).toBe(false);
    expect(hasMilestone("cur")).toBe(true);
    expect(screen.getByRole("button", { name: "Show 1 earlier releases" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show 1 later releases" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
    expect(timeline()).toHaveStyle({ cursor: "grab" });
  });

  it("reveals earlier releases when dragged right and offers Today at the end", () => {
    renderTimeline();

    dragBy(timeline(), 300);

    expect(hasMilestone("old")).toBe(true);
    expect(hasMilestone("fut")).toBe(false);
    const today = screen.getByRole("button", { name: "Return to today" });
    expect(today).toHaveTextContent("Today ›");
    expect(today).toHaveAttribute("text-anchor", "end");
    expect(screen.queryByRole("button", { name: "Show 1 later releases" })).toBeNull();
    expect(screen.getByText("NOW")).toBeInTheDocument();
  });

  it("offers Today at the start when dragged left and hides NOW once today is out of view", () => {
    renderTimeline();

    dragBy(timeline(), -500);

    expect(hasMilestone("fut")).toBe(true);
    expect(hasMilestone("cur")).toBe(false);
    expect(screen.getByRole("button", { name: "Return to today" })).toHaveTextContent("‹ Today");
    expect(screen.queryByText("NOW")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show 1 earlier releases" })).toBeNull();
  });

  it("returns to today from the Today control", () => {
    renderTimeline();
    dragBy(timeline(), 300);

    fireEvent.click(screen.getByRole("button", { name: "Return to today" }));

    expect(hasMilestone("old")).toBe(false);
    expect(hasMilestone("fut")).toBe(true);
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show 1 later releases" })).toBeInTheDocument();
  });

  it("shows the grabbing cursor and no tooltip while dragging", () => {
    renderTimeline();
    const svg = timeline();
    const cur = milestoneButton("cur");
    fireEvent.mouseEnter(cur, { clientX: 100, clientY: 20 });
    expect(screen.getByText("Status: Overdue")).toBeInTheDocument();

    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 500 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 540, buttons: 1 });

    expect(svg).toHaveStyle({ cursor: "grabbing" });
    expect(screen.queryByText("Status: Overdue")).toBeNull();
    fireEvent.mouseEnter(milestoneButton("cur"), { clientX: 100, clientY: 20 });
    expect(screen.queryByText("Status: Overdue")).toBeNull();

    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 540 });
    expect(svg).toHaveStyle({ cursor: "grab" });
  });

  it("does not select a milestone on the click that ends a drag, but selects on a plain click", () => {
    const onSelect = renderTimeline();

    dragBy(milestoneButton("cur"), 300);
    fireEvent.click(milestoneButton("cur"));
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(milestoneButton("cur"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("cur");
  });

  it("treats a movement of 4 px or less as a click", () => {
    const onSelect = renderTimeline();

    dragBy(milestoneButton("cur"), 4);
    fireEvent.click(milestoneButton("cur"));

    expect(onSelect).toHaveBeenCalledWith("cur");
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
  });

  it("drops an armed drag when the button was released outside before the threshold", () => {
    renderTimeline();
    const svg = timeline();

    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, buttons: 1, clientX: 500 });
    fireEvent.pointerMove(svg, { pointerId: 1, buttons: 0, clientX: 800 });

    expect(hasMilestone("old")).toBe(false);
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
    expect(svg).toHaveStyle({ cursor: "grab" });
  });

  it("pans from the clamped offset when the bounds shrink", () => {
    const props = {
      palette: {},
      highlightMilestone: null,
      variant: "compact" as const,
      unscheduledCount: 0,
      unscheduledOpenCount: 0,
      isUnscheduledActive: false,
      onSelectMilestone: vi.fn(),
    };
    const { rerender } = render(<ReleaseTimeline issues={issues} {...props} />);
    for (let i = 0; i < 12; i += 1) fireEvent.keyDown(timeline(), { key: "ArrowRight" });
    expect(hasMilestone("cur")).toBe(false);

    rerender(<ReleaseTimeline issues={[milestone(2, "cur", "2026-10-01T00:00:00Z")]} {...props} />);
    for (let i = 0; i < 2; i += 1) fireEvent.keyDown(timeline(), { key: "ArrowLeft" });

    expect(hasMilestone("cur")).toBe(true);
  });

  it("pans by 30 days with the arrow keys and returns to today with Home", () => {
    renderTimeline();
    const svg = timeline();

    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(svg, { key: "ArrowLeft" });
    expect(hasMilestone("old")).toBe(true);
    expect(screen.getByRole("button", { name: "Return to today" })).toHaveTextContent("Today ›");

    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(svg, { key: "ArrowRight" });
    expect(hasMilestone("old")).toBe(false);
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();

    for (let i = 0; i < 7; i += 1) fireEvent.keyDown(svg, { key: "ArrowRight" });
    expect(hasMilestone("cur")).toBe(false);
    expect(screen.getByRole("button", { name: "Return to today" })).toHaveTextContent("‹ Today");

    fireEvent.keyDown(svg, { key: "Home" });
    expect(hasMilestone("cur")).toBe(true);
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
  });

  it("does not pan in show-all mode", () => {
    renderTimeline();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 earlier releases" }));
    const svg = timeline();

    dragBy(svg, 300);
    fireEvent.keyDown(svg, { key: "ArrowLeft" });

    expect(hasMilestone("old")).toBe(true);
    expect(hasMilestone("far")).toBe(true);
    expect(screen.queryByRole("button", { name: "Return to today" })).toBeNull();
    expect(svg).not.toHaveStyle({ cursor: "grab" });
  });
});
