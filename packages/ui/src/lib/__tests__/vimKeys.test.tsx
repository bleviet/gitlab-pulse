import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandId, KeyContext } from "../keymap";
import { SEQUENCE_TIMEOUT_MS } from "../keymap";
import { dispatchCommand, useCommandHandler, useVimKeys } from "../vimKeys";

const seen: { id: CommandId; count: number | null; key: string }[] = [];

function Harness({
  enabled = true,
  context = "list",
  acts = true,
}: {
  enabled?: boolean;
  context?: KeyContext;
  acts?: boolean;
}) {
  const pending = useVimKeys({ enabled, context });
  useCommandHandler((id, count, key) => {
    seen.push({ id, count, key });
    return acts;
  });
  return (
    <div>
      <output data-testid="pending">{pending ? pending.keys.join("") : ""}</output>
      <input aria-label="text" />
      <textarea aria-label="area" />
      <select aria-label="pick">
        <option>a</option>
      </select>
      <div contentEditable suppressContentEditableWarning aria-label="editable" />
      <div data-markdown-editor="">
        <span tabIndex={0} aria-label="inside editor" />
      </div>
      <button type="button">button</button>
      <input type="checkbox" aria-label="check" />
    </div>
  );
}

const ids = () => seen.map((s) => s.id);
const key = (target: Element | Document | Window, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, init);

beforeEach(() => {
  seen.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useVimKeys", () => {
  it("dispatches a command with its count and last key, and prevents the default", () => {
    render(<Harness />);
    key(document.body, { key: "5" });
    const notPrevented = key(document.body, { key: "j" });
    expect(seen).toEqual([{ id: "move.down", count: 5, key: "j" }]);
    expect(notPrevented).toBe(false);
  });

  it("leaves the default alone when no handler acted", () => {
    render(<Harness acts={false} />);
    expect(key(document.body, { key: "j" })).toBe(true);
    expect(ids()).toEqual(["move.down"]);
  });

  it.each(["text", "area", "pick", "editable", "inside editor"])(
    "does not take keys typed in %s",
    (label) => {
      const { getByLabelText } = render(<Harness />);
      const target = getByLabelText(label);
      key(target, { key: "j" });
      key(target, { key: "?" });
      key(target, { key: "d", ctrlKey: true });
      expect(seen).toEqual([]);
    },
  );

  it("still takes keys on a button or a checkbox, but leaves Enter and Space to them", () => {
    const { getByRole } = render(<Harness />);
    key(getByRole("button"), { key: "j" });
    key(getByRole("checkbox"), { key: "k" });
    key(getByRole("button"), { key: "Enter" });
    key(getByRole("button"), { key: " " });
    key(getByRole("checkbox"), { key: " " });
    expect(ids()).toEqual(["move.down", "move.up"]);
    key(document.body, { key: " " });
    expect(ids()).toEqual(["move.down", "move.up", "move.halfDown"]);
  });

  it("ignores events that were already handled, composing input and IME key codes", () => {
    render(<Harness />);
    const handled = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    key(document.body, { key: "j", isComposing: true });
    key(document.body, { key: "j", keyCode: 229 });
    expect(seen).toEqual([]);
  });

  it("ignores Meta and Alt, and Ctrl except Ctrl-d and Ctrl-u", () => {
    render(<Harness />);
    key(document.body, { key: "j", metaKey: true });
    key(document.body, { key: "j", altKey: true });
    key(document.body, { key: "ArrowLeft", altKey: true });
    key(document.body, { key: "f", ctrlKey: true });
    key(document.body, { key: "k", ctrlKey: true });
    expect(seen).toEqual([]);
    key(document.body, { key: "d", ctrlKey: true });
    key(document.body, { key: "u", ctrlKey: true });
    expect(ids()).toEqual(["move.halfDown", "move.halfUp"]);
  });

  it.each([
    ["a dialog", '<div role="dialog" aria-label="d"></div>'],
    ["a menu", '<div role="menu"></div>'],
    ["an open suggestion list", '<ul role="listbox"></ul>'],
  ])("is quiet while %s is open", (_name, html) => {
    render(<Harness />);
    const overlay = document.createElement("div");
    overlay.innerHTML = html;
    document.body.appendChild(overlay);
    key(document.body, { key: "j" });
    expect(seen).toEqual([]);
    overlay.remove();
    key(document.body, { key: "j" });
    expect(ids()).toEqual(["move.down"]);
  });

  it("is not stopped by a suggestion list that is hidden", () => {
    render(<Harness />);
    const list = document.createElement("ul");
    list.setAttribute("role", "listbox");
    list.hidden = true;
    document.body.appendChild(list);
    key(document.body, { key: "j" });
    list.remove();
    expect(ids()).toEqual(["move.down"]);
  });

  it("does nothing while the preference is off, and starts when it is turned on", () => {
    const { rerender } = render(<Harness enabled={false} />);
    for (const k of ["j", "/", "?", "G", "Enter"]) key(document.body, { key: k });
    key(document.body, { key: "d", ctrlKey: true });
    expect(seen).toEqual([]);
    rerender(<Harness enabled />);
    key(document.body, { key: "j" });
    expect(ids()).toEqual(["move.down"]);
    rerender(<Harness enabled={false} />);
    key(document.body, { key: "j" });
    expect(ids()).toEqual(["move.down"]);
  });

  it("uses the context it is given", () => {
    const { rerender } = render(<Harness context="list" />);
    key(document.body, { key: "l" });
    rerender(<Harness context="drawer" />);
    key(document.body, { key: "l" });
    expect(ids()).toEqual(["column.next", "edit.labels"]);
  });

  it("exposes the pending sequence, clears it on completion, Escape and timeout", () => {
    vi.useFakeTimers();
    const { getByTestId } = render(<Harness />);
    key(document.body, { key: "g" });
    expect(getByTestId("pending")).toHaveTextContent("g");
    key(document.body, { key: "t" });
    expect(getByTestId("pending")).toHaveTextContent("");
    expect(ids()).toEqual(["view.table"]);

    key(document.body, { key: "g" });
    key(document.body, { key: "Escape" });
    expect(getByTestId("pending")).toHaveTextContent("");

    key(document.body, { key: "g" });
    act(() => {
      vi.advanceTimersByTime(SEQUENCE_TIMEOUT_MS + 1);
    });
    expect(getByTestId("pending")).toHaveTextContent("");
    key(document.body, { key: "t" });
    expect(ids()).toEqual(["view.table"]);
  });

  it("drops a half-typed sequence when focus enters a text field", () => {
    const { getByLabelText } = render(<Harness />);
    key(document.body, { key: "g" });
    key(getByLabelText("text"), { key: "t" });
    key(document.body, { key: "t" });
    expect(seen).toEqual([]);
  });

  it("keeps going when a handler throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Throwing() {
      useCommandHandler(() => {
        throw new Error("boom");
      });
      return null;
    }
    render(
      <>
        <Throwing />
        <Harness />
      </>,
    );
    expect(() => key(document.body, { key: "j" })).not.toThrow();
    expect(ids()).toEqual(["move.down"]);
    expect(dispatchCommand("move.up")).toBe(true);
    expect(error).toHaveBeenCalled();
  });
});
