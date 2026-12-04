import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueDrawer } from "../../components/IssueDrawer";
import { ReminderDialog } from "../../components/ReminderDialog";
import type { IssueItem } from "../types";

const issue = {
  id: 101,
  iid: 7,
  project_id: 3,
  title: "Login fails on Safari",
  state: "opened",
  web_url: "https://gitlab.example.com/g/p/-/issues/7",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  assignee: "Ada",
  milestone: null,
  milestone_id: null,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 1,
  cycle_time: null,
  is_stale: false,
  issue_type: null,
  impact: null,
  priority: "High",
  priority_rank: 1,
  team: null,
  stage: "Todo",
  stage_type: null,
  stage_order: 1,
  days_in_stage: 1,
  labels: [],
  contexts: [],
  child_ids: [],
  quality_signals: [],
  quality_hints: [],
} as unknown as IssueItem;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDrawer(extra: Partial<Parameters<typeof IssueDrawer>[0]>) {
  render(
    <IssueDrawer
      issue={issue}
      issues={[issue]}
      labelStyles={{}}
      palette={{}}
      onClose={vi.fn()}
      onShowIssue={vi.fn()}
      onDataChanged={vi.fn()}
      {...extra}
    />,
  );
}

describe("the Remind me button of the drawer", () => {
  it("opens the dialog and is not pressed without a reminder", () => {
    const onEditReminder = vi.fn();
    renderDrawer({ onEditReminder });
    const button = screen.getByRole("button", { name: "Remind me" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(onEditReminder).toHaveBeenCalledTimes(1);
  });

  it("is pressed and shows the date when a reminder is set", () => {
    renderDrawer({ onEditReminder: vi.fn(), reminder: { issueId: 101, date: "2026-12-09" } });
    const button = screen.getByRole("button", { name: "Reminder on December 9" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveTextContent("Dec 9");
  });
});

function Harness({ onClose, pane }: { onClose: () => void; pane: "list" | "drawer" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IssueDrawer
        issue={issue}
        issues={[issue]}
        labelStyles={{}}
        palette={{}}
        onClose={onClose}
        onShowIssue={vi.fn()}
        onDataChanged={vi.fn()}
        pane={pane}
        onEditReminder={() => setOpen(true)}
      />
      {open && (
        <ReminderDialog
          issueId={issue.id}
          issueRef="g/p#7"
          title={issue.title}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

describe("Escape in the reminder dialog over the real drawer", () => {
  it.each(["list", "drawer"] as const)("closes only the dialog (pane %s)", (pane) => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} pane={pane} />);
    fireEvent.click(screen.getByRole("button", { name: "Remind me" }));
    const dialog = screen.getByRole("dialog", { name: "Remind me" });
    fireEvent.keyDown(within(dialog).getByText("Remind me"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Remind me" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Issue #7 details")).toBeInTheDocument();
  });
});
