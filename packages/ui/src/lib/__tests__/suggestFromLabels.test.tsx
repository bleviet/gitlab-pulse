import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SuggestFromLabels } from "../../components/settings/SuggestFromLabels";
import type { LabelInventoryItem } from "../labelInventory";
import type { RuleSetBody } from "../types";

function inv(...entries: Array<[string, number]>): LabelInventoryItem[] {
  return entries.map(([name, count]) => ({ name, count, color: null, textColor: null }));
}

function rule(overrides: Partial<RuleSetBody> = {}): RuleSetBody {
  return {
    project_ids: [],
    team: "T",
    classification: [
      { name: "type", values: [{ name: "Bug", labels: ["type::bug"], title: [] }] },
    ],
    contexts: { rules: [], require_assignment: false },
    workflow: { stages: [] },
    validation: {
      required_labels: {},
      required_fields: {},
      stale_threshold_days: 30,
      max_cycle_time_days: 60,
    },
    colors: {},
    ...overrides,
  };
}

const OTHER = "Other labels on your issues not used by any rule";

describe("SuggestFromLabels other labels", () => {
  it("proposes vocabulary labels and lists the remaining unmapped ones with counts", () => {
    render(
      <SuggestFromLabels
        section="type"
        rule={rule()}
        inventory={inv(["bug", 5], ["type::bug", 3], ["security", 4], ["cve", 2], ["P1", 7])}
        canEdit
        autoOpen
        onChange={vi.fn()}
      />,
    );
    const suggestions = screen.getByRole("group", { name: "Suggestions from your labels" });
    expect(suggestions).toHaveTextContent("← bug · 5 issues");

    const other = screen.getByRole("group", { name: OTHER });
    const items = within(other).getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toMatch(/^P1.*7/);
    expect(items[1]).toMatch(/^security.*4/);
    expect(items[2]).toMatch(/^cve.*2/);
    expect(within(other).queryByText("bug")).toBeNull();
  });

  it("limits the list to 20 labels until all are shown", () => {
    const labels: Array<[string, number]> = Array.from({ length: 25 }, (_, i) => [`x${i}`, 100 - i]);
    render(
      <SuggestFromLabels section="type" rule={rule()} inventory={inv(...labels)} canEdit autoOpen onChange={vi.fn()} />,
    );
    const other = screen.getByRole("group", { name: OTHER });
    expect(within(other).getAllByRole("listitem")).toHaveLength(20);
    fireEvent.click(within(other).getByRole("button", { name: "Show all 25" }));
    expect(within(other).getAllByRole("listitem")).toHaveLength(25);
    fireEvent.click(within(other).getByRole("button", { name: "Show fewer" }));
    expect(within(other).getAllByRole("listitem")).toHaveLength(20);
  });

  it("adds a label to a chosen existing row with one selection", () => {
    const onChange = vi.fn();
    render(
      <SuggestFromLabels section="type" rule={rule()} inventory={inv(["security", 4])} canEdit autoOpen onChange={onChange} />,
    );
    const select = screen.getByRole("combobox", { name: "Add security to" });
    fireEvent.change(select, { target: { value: "row:0" } });
    const next = onChange.mock.calls[0][0] as RuleSetBody;
    expect(next.classification[0].values).toEqual([
      { name: "Bug", labels: ["type::bug", "security"], title: [] },
    ]);
  });

  it("adds a label as a new row", () => {
    const onChange = vi.fn();
    render(
      <SuggestFromLabels section="type" rule={rule()} inventory={inv(["Sprint 12", 4])} canEdit autoOpen onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Add Sprint 12 to" }), { target: { value: "new" } });
    const next = onChange.mock.calls[0][0] as RuleSetBody;
    expect(next.classification[0].values.map((v) => [v.name, v.labels])).toEqual([
      ["Bug", ["type::bug"]],
      ["Sprint 12", ["Sprint 12"]],
    ]);
  });

  it("adds a label to a stage, as a new active stage", () => {
    const onChange = vi.fn();
    render(
      <SuggestFromLabels section="stages" rule={rule()} inventory={inv(["Spike", 2])} canEdit autoOpen onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Add Spike to" }), { target: { value: "new" } });
    expect((onChange.mock.calls[0][0] as RuleSetBody).workflow.stages).toEqual([
      { name: "Spike", labels: ["Spike"], type: "active", description: "" },
    ]);
  });

  it("names stage kinds as the stage buttons do", () => {
    render(
      <SuggestFromLabels
        section="stages"
        rule={rule()}
        inventory={inv(["doing", 2], ["review", 2], ["done", 2])}
        canEdit
        autoOpen
        onChange={vi.fn()}
      />,
    );
    const suggestions = screen.getByRole("group", { name: "Suggestions from your labels" });
    expect(suggestions).toHaveTextContent("← doing · 2 issues · active stage");
    expect(suggestions).toHaveTextContent("← review · 2 issues · waiting stage");
    expect(suggestions).toHaveTextContent("← done · 2 issues · done stage");
  });

  it("explains that To Do and Backlog labels need no stage, without listing them as unmapped", () => {
    render(
      <SuggestFromLabels
        section="stages"
        rule={rule()}
        inventory={inv(["To Do", 6], ["backlog", 2], ["Spike", 1])}
        canEdit
        autoOpen
        onChange={vi.fn()}
      />,
    );
    const other = screen.getByRole("group", { name: OTHER });
    expect(within(other).getAllByRole("listitem")).toHaveLength(1);
    expect(within(other).queryByText(/To Do/)).toBeNull();
    expect(screen.getByText(/Backlog is automatic/)).toHaveTextContent("To Do");
    expect(screen.getByText(/Backlog is automatic/)).toHaveTextContent("backlog");
  });

  it("does not mention the backlog note for other sections", () => {
    render(
      <SuggestFromLabels section="type" rule={rule()} inventory={inv(["To Do", 6], ["Spike", 1])} canEdit autoOpen onChange={vi.fn()} />,
    );
    expect(screen.queryByText(/Backlog is automatic/)).toBeNull();
  });

  it("is hidden when every label is used", () => {
    render(
      <SuggestFromLabels section="type" rule={rule()} inventory={inv(["type::bug", 3])} canEdit autoOpen onChange={vi.fn()} />,
    );
    expect(screen.queryByRole("group", { name: OTHER })).toBeNull();
  });
});
