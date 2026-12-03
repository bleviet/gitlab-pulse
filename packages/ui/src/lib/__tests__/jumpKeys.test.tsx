import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import type { DashboardPayload, IssueItem, RuleSetsResponse } from "../types";

const fetchDashboard = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchDashboard: () => fetchDashboard(),
  fetchAdminStatus: async () => ({ authenticated: false }),
  fetchRules: async () => rules,
  fetchSyncSchedulerStatus: async () => ({ enabled: false, running: false }),
}));

vi.mock("../../components/IssueDrawer", () => ({
  IssueDrawer: ({
    issue,
    onClose,
    onShowIssue,
    onBack,
    previous,
  }: {
    issue: IssueItem;
    onClose: () => void;
    onShowIssue: (id: number) => void;
    onBack: () => void;
    previous: IssueItem | null;
  }) => (
    <aside aria-label="drawer">
      <h2>{issue.title}</h2>
      <button type="button" onClick={() => onShowIssue(issue.id > 105 ? issue.id - 5 : issue.id + 5)}>
        related
      </button>
      {previous && (
        <button type="button" onClick={onBack}>
          back
        </button>
      )}
      <button type="button" onClick={onClose}>
        close
      </button>
    </aside>
  ),
}));
vi.mock("../../components/NewIssueDialog", () => ({
  NewIssueDialog: () => <div role="dialog" aria-label="New issue" />,
}));
vi.mock("../../components/OverviewWorkspace", () => ({
  OverviewWorkspace: ({ issuePanel }: { issuePanel: React.ReactNode }) => <>{issuePanel}</>,
}));

const COUNT = 25;
const item = (n: number) => ({
  id: 100 + n,
  iid: n,
  project_id: 3,
  title: `Issue ${100 + n}`,
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: ["bug"],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  web_url: `https://gitlab.example.com/g/p/-/issues/${n}`,
  assignee: "Ada",
  milestone: "M1",
  milestone_id: 1,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 3,
  cycle_time: null,
  is_stale: false,
  issue_type: "Bug",
  impact: null,
  priority: n % 2 === 0 ? "High" : "Low",
  priority_rank: n % 2 === 0 ? 1 : 2,
  team: "Core",
  stage: n <= 12 ? "Todo" : "Doing",
  stage_type: "active",
  stage_order: n <= 12 ? 1 : 2,
  days_in_stage: n,
  quality_signals: [],
  quality_hints: [],
});

const payload = {
  issues: Array.from({ length: COUNT }, (_, i) => item(i + 1)),
  filter_options: { teams: ["Core"], contexts: [], milestones: ["M1"], min_date: null, max_date: null },
  label_styles: {},
  stages: [],
  palettes: { light: {}, dark: {}, priority_order: [] },
  sync_status: { status: "ok", last_sync: "now", projects: [] },
  version: "1",
  generated_at: "2026-01-02T00:00:00Z",
} as unknown as DashboardPayload;

const rules = {
  rule_sets: [],
  load_errors: {},
  source: "user",
  default_name: "default",
  palette_defaults: { light: {}, dark: {} },
} as unknown as RuleSetsResponse;

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });
const type = (keys: string) => {
  for (const key of keys) press(key);
};

const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr[data-issue-id]")].map((row) =>
    Number(row.dataset.issueId),
  );
const cardIds = () =>
  [...document.querySelectorAll<HTMLElement>(".board-card[data-issue-id]")].map((card) =>
    Number(card.dataset.issueId),
  );
const cursor = () => {
  const el = document.querySelector<HTMLElement>('[aria-current="true"][data-issue-id]');
  return el ? Number(el.dataset.issueId) : null;
};
const drawerTitle = () => screen.queryByRole("heading", { level: 2 })?.textContent ?? null;

async function renderApp(url = "/") {
  window.history.replaceState(null, "", url);
  render(<App />);
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
  // The table reports its rows from an effect; let it settle before a key is pressed.
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  fetchDashboard.mockReset().mockResolvedValue(payload);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const prompt = () => screen.queryByRole("textbox", { name: "Jump to an issue" }) as HTMLInputElement | null;
const setQuery = (value: string) => fireEvent.change(prompt() as HTMLInputElement, { target: { value } });
const labelOf = (id: number) =>
  document.querySelector(`[data-issue-id="${id}"] .jump-label`)?.textContent ?? null;
const labels = () => [...document.querySelectorAll(".jump-label")].map((el) => el.textContent ?? "");
const rowsOf = (size: string) => fireEvent.click(screen.getByRole("button", { name: size }));
const inRange = (id: number) => id >= 110 && id <= 119;

describe("jump to an issue in the table", () => {
  it("opens the prompt with s and closes it with Escape without moving the cursor or remembering the query", async () => {
    await renderApp();
    press("j");
    const before = cursor();
    expect(press("s")).toBe(false);
    expect(prompt()).not.toBeNull();
    expect(prompt()).toHaveFocus();
    setQuery("issue 11");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Escape" });
    expect(prompt()).toBeNull();
    expect(cursor()).toBe(before);
    expect(press("n")).toBe(true);
    expect(cursor()).toBe(before);
  });

  it("shows the match count, highlights the matches and labels only the rows on screen", async () => {
    await renderApp();
    rowsOf("10");
    press("s");
    expect(screen.getByText("Enter: first · letter: jump · Esc")).toBeInTheDocument();
    setQuery("issue 11");
    expect(document.querySelector(".issue-jump-count")?.textContent).toBe("10 matches");
    const shown = rowIds();
    expect(labels()).toHaveLength(shown.filter(inRange).length);
    for (const id of shown) expect(labelOf(id) !== null).toBe(inRange(id));
    expect(document.querySelectorAll("tbody tr.issue-row-jump")).toHaveLength(shown.filter(inRange).length);
    expect(document.querySelector(".jump-hit")?.textContent?.toLowerCase()).toBe("issue 11");
    setQuery("zzz");
    expect(document.querySelector(".issue-jump-count")?.textContent).toBe("No match");
    expect(labels()).toEqual([]);
  });

  it("never gives a label that would continue the query", async () => {
    await renderApp();
    rowsOf("30");
    press("s");
    setQuery("issu");
    const given = labels();
    expect(given).toHaveLength(rowIds().length);
    expect(given).not.toContain("e");
    expect(new Set(given).size).toBe(given.length);
    // "e" extends "issu" into "issue", so it goes to the query and not to a jump.
    const typed = fireEvent.keyDown(prompt() as HTMLInputElement, { key: "e" });
    expect(typed).toBe(true);
    expect(prompt()).not.toBeNull();
  });

  it("jumps to the issue of a typed label, closes the prompt and keeps the query for n and N", async () => {
    await renderApp();
    rowsOf("30");
    press("s");
    setQuery("issue 11");
    const ids = rowIds().filter(inRange);
    const second = ids[1] as number;
    const letter = labelOf(second) as string;
    expect(fireEvent.keyDown(prompt() as HTMLInputElement, { key: letter })).toBe(false);
    expect(prompt()).toBeNull();
    expect(cursor()).toBe(second);
    expect(document.querySelector(".jump-label")).toBeNull();

    press("n");
    expect(cursor()).toBe(ids[2]);
    press("N", { shiftKey: true });
    expect(cursor()).toBe(second);
    press("N", { shiftKey: true });
    press("N", { shiftKey: true });
    expect(cursor()).toBe(ids[ids.length - 1]);
    press("n");
    expect(cursor()).toBe(ids[0]);
  });

  it("sends uppercase letters and digits to the query even when their lowercase is a label", async () => {
    await renderApp();
    rowsOf("30");
    press("s");
    setQuery("issue 11");
    const letter = labelOf(rowIds().filter(inRange)[0] as number) as string;
    expect(fireEvent.keyDown(prompt() as HTMLInputElement, { key: letter.toUpperCase() })).toBe(true);
    expect(fireEvent.keyDown(prompt() as HTMLInputElement, { key: "5" })).toBe(true);
    expect(prompt()).not.toBeNull();
  });

  it("jumps with Enter to a match on another page and turns the page", async () => {
    await renderApp();
    rowsOf("10");
    press("G", { shiftKey: true });
    const last = cursor() as number;
    type("gg");
    expect(rowIds()).not.toContain(last);

    press("s");
    setQuery(`issue ${last}`);
    expect(labels()).toEqual([]);
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(prompt()).toBeNull();
    expect(rowIds()).toContain(last);
    expect(cursor()).toBe(last);
    expect(drawerTitle()).toBeNull();
  });

  it("jumps to the first match at or after the cursor and wraps around", async () => {
    await renderApp();
    rowsOf("30");
    const ids = rowIds();
    const matches = ids.filter(inRange);
    press("s");
    setQuery("issue 11");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(cursor()).toBe(matches[0]);

    // On a match: stays. Past the last match: wraps to the first.
    press("s");
    setQuery("issue 11");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(cursor()).toBe(matches[0]);
    press("G", { shiftKey: true });
    expect(inRange(cursor() as number)).toBe(false);
    press("s");
    setQuery("issue 11");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(cursor()).toBe(matches[0]);
  });

  it("keeps the prompt open on Enter without a match", async () => {
    await renderApp();
    press("s");
    setQuery("zzz");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(prompt()).not.toBeNull();
    expect(cursor()).toBeNull();
  });
});

describe("jump to an issue on the board", () => {
  it("jumps to a card on another page of its lane", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Board/ }));
    await waitFor(() => expect(cardIds().length).toBeGreaterThan(0));
    await act(async () => {});
    const shown = cardIds();
    const hidden = payload.issues.map((issue) => issue.id).find((id) => !shown.includes(id)) as number;

    press("s");
    setQuery(`issue ${shown[0]}`);
    expect(labelOf(shown[0] as number)).not.toBeNull();
    setQuery(`issue ${hidden}`);
    expect(labels()).toEqual([]);
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(prompt()).toBeNull();
    await waitFor(() => expect(cardIds()).toContain(hidden));
    expect(cursor()).toBe(hidden);
  });

  it("jumps to the card of a typed label", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Board/ }));
    await waitFor(() => expect(cardIds().length).toBeGreaterThan(0));
    await act(async () => {});
    press("s");
    setQuery("issue 1");
    const target = cardIds()[2] as number;
    const letter = labelOf(target) as string;
    expect(letter).toBeTruthy();
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: letter });
    expect(prompt()).toBeNull();
    expect(cursor()).toBe(target);
  });

  it("goes through the matches of all lanes with n and N", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Board/ }));
    await waitFor(() => expect(cardIds().length).toBeGreaterThan(0));
    await act(async () => {});
    press("s");
    setQuery("issue 11");
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    await act(async () => {});
    const stageOf = (id: number) => payload.issues.find((issue) => issue.id === id)?.stage;
    const seen = [cursor() as number];
    for (let i = 1; i < 10; i++) {
      press("n");
      await act(async () => {});
      seen.push(cursor() as number);
    }
    expect(new Set(seen).size).toBe(10);
    expect(seen.every(inRange)).toBe(true);
    expect(new Set(seen.map(stageOf)).size).toBe(2);
    press("n");
    await act(async () => {});
    expect(cursor()).toBe(seen[0]);
    press("N", { shiftKey: true });
    await act(async () => {});
    expect(cursor()).toBe(seen[9]);
  });
});

describe("jump prompt details", () => {
  it("leaves the open drawer and the cursor alone when Escape closes the prompt", async () => {
    await renderApp();
    press("j");
    press("Enter");
    await waitFor(() => expect(drawerTitle()).not.toBeNull());
    const before = cursor();
    press("s");
    expect(prompt()).not.toBeNull();
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Escape" });
    expect(prompt()).toBeNull();
    expect(drawerTitle()).not.toBeNull();
    expect(cursor()).toBe(before);
  });

  it("ignores keys of an input composition", async () => {
    await renderApp();
    rowsOf("30");
    press("s");
    setQuery("issue 11");
    const letter = labelOf(rowIds().filter(inRange)[0] as number) as string;
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: letter, keyCode: 229 });
    expect(prompt()).not.toBeNull();
    expect(cursor()).toBeNull();
  });

  it("labels only the rows in view, above the prompt, and follows the scroll", async () => {
    await renderApp();
    rowsOf("30");
    const ids = rowIds();
    let offset = 210;
    const rect = (top: number, bottom: number) =>
      ({ top, bottom, left: 0, right: 500, width: 500, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("issue-panel-body")) return rect(0, 120);
      if (this.classList.contains("issue-table-wrap")) return rect(-1000, 5000);
      if (this.classList.contains("issue-jump")) return rect(100, 140);
      const id = (this as HTMLElement).dataset.issueId;
      if (id !== undefined) {
        const top = ids.indexOf(Number(id)) * 20 - offset;
        return rect(top, top + 20);
      }
      return rect(0, 0);
    });

    press("s");
    setQuery("issue 1");
    expect(document.querySelector(".issue-jump-count")?.textContent).toBe("25 matches");
    expect(rowIds().filter((id) => labelOf(id) !== null)).toEqual(ids.slice(10, 16));

    offset = 0;
    fireEvent.scroll(document.querySelector(".issue-panel-body") as HTMLElement);
    expect(rowIds().filter((id) => labelOf(id) !== null)).toEqual(ids.slice(0, 6));

    // Matches out of view stay reachable with Enter.
    setQuery(`issue ${ids[24]}`);
    expect(labels()).toEqual([]);
    fireEvent.keyDown(prompt() as HTMLInputElement, { key: "Enter" });
    expect(cursor()).toBe(ids[24]);
  });
});
