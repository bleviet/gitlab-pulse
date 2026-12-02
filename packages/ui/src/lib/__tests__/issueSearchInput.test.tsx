import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueSearchInput } from "../../components/IssueSearchInput";
import type { SuggestionSource } from "../searchSuggestions";

const source: SuggestionSource = {
  assignees: ["Ann Lee", "Bob"],
  labels: ["bug", "type::bug"],
  milestones: ["v1"],
};

function setup(initial = "", submitResult = true) {
  const onPickField = vi.fn();
  const onChange = vi.fn();
  const onSubmit = vi.fn(() => submitResult);
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <IssueSearchInput
        value={value}
        source={source}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        onPickField={(kind, picked, text) => {
          onPickField(kind, picked, text);
          setValue(text);
        }}
        onSubmit={onSubmit}
      />
    );
  }
  render(<Harness />);
  const input = screen.getByRole("combobox", { name: "Search issues" }) as HTMLInputElement;
  const type = (text: string) => fireEvent.change(input, { target: { value: text } });
  return { input, type, onPickField, onChange, onSubmit };
}

const optionTexts = () => screen.queryAllByRole("option").map((o) => o.textContent);

describe("IssueSearchInput combobox", () => {
  afterEach(cleanup);

  it("exposes the combobox ARIA contract", () => {
    const { input, type } = setup();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-controls");
    type("bu");
    expect(input).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("listbox");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    const options = within(list).getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
  });

  it("lists Search text first, then the kinds with their labels", () => {
    const { type } = setup();
    type("b");
    expect(optionTexts()).toEqual(['Search text "b"', "AssigneeBob", "Labelbug", "Labeltype::bug"]);
  });

  it("moves with ArrowDown/ArrowUp and wraps", () => {
    const { input, type } = setup();
    type("b");
    const active = () => input.getAttribute("aria-activedescendant");
    const options = screen.getAllByRole("option");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(active()).toBe(options[1]?.id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(active()).toBe(options[options.length - 1]?.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(active()).toBe(options[0]?.id);
  });

  it("picks the highlighted option with Enter and removes the token from the text", () => {
    const { input, type, onPickField } = setup();
    type("fix @an");
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPickField).toHaveBeenCalledWith("assignee", "Ann Lee", "fix");
    expect(input.value).toBe("fix");
    expect(screen.queryByRole("listbox", { hidden: false })).toBeNull();
  });

  it("picks with the mouse and keeps focus in the input", () => {
    const { input, type, onPickField } = setup();
    act(() => input.focus());
    type("~bu");
    const option = screen.getByRole("option", { name: /type::bug/ });
    expect(fireEvent.mouseDown(option)).toBe(false);
    fireEvent.click(option);
    expect(onPickField).toHaveBeenCalledWith("label", "type::bug", "");
    expect(input).toHaveFocus();
  });

  it("picks a milestone", () => {
    const { input, type, onPickField } = setup();
    type("%v");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPickField).toHaveBeenCalledWith("milestone", "v1", "");
  });

  it("keeps the text on Enter for the Search text option", () => {
    const { input, type, onPickField } = setup();
    type("bu");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPickField).not.toHaveBeenCalled();
    expect(input.value).toBe("bu");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("goes to the results on Enter for the search text and leaves the box", () => {
    const { input, type, onSubmit } = setup();
    act(() => input.focus());
    type("bu");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(input).not.toHaveFocus();
    expect(input.value).toBe("bu");
  });

  it("stays in the box on Enter when there is no result to go to", () => {
    const { input, type, onSubmit } = setup("", false);
    act(() => input.focus());
    type("zzz");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(input).toHaveFocus();
  });

  it("keeps the box after picking a field suggestion; the next Enter goes to the results", () => {
    const { input, type, onPickField, onSubmit } = setup();
    act(() => input.focus());
    type("@an");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPickField).toHaveBeenCalledWith("assignee", "Ann Lee", "");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(input).not.toHaveFocus();
  });

  it("keeps @x and %x without a match as free text", () => {
    const { input, type, onPickField } = setup();
    type("@zzz");
    expect(optionTexts()).toEqual(['Search text "@zzz"']);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPickField).not.toHaveBeenCalled();
    expect(input.value).toBe("@zzz");
  });

  it("closes the list with Escape, then blurs with a second Escape", () => {
    const { input, type } = setup();
    act(() => input.focus());
    type("b");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).not.toHaveFocus();
  });

  it("closes the list with Tab and reopens it when typing", () => {
    const { input, type } = setup();
    type("b");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    type("bu");
    expect(input).toHaveAttribute("aria-expanded", "true");
  });

  it("ignores keys during IME composition", () => {
    const { input, type, onPickField } = setup();
    type("@an");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onPickField).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1]?.id);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(input).toHaveAttribute("aria-expanded", "true");
  });

  it("still focuses on Ctrl+K and clears with the button", () => {
    const { input, type, onChange } = setup();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(input).toHaveFocus();
    type("bu");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });
});
