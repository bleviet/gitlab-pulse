import { afterEach, describe, expect, it, vi } from "vitest";
import { installEscapeAlias, isEscapeAlias } from "../escapeAlias";

const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });

describe("Ctrl+[ as Escape", () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.innerHTML = "";
  });

  it("matches Ctrl+[ by key or by the physical key, but not with Alt (AltGr), Meta or alone", () => {
    expect(isEscapeAlias(key({ key: "[", code: "BracketLeft", ctrlKey: true }))).toBe(true);
    expect(isEscapeAlias(key({ key: "ü", code: "BracketLeft", ctrlKey: true }))).toBe(true);
    expect(isEscapeAlias(key({ key: "[", code: "Digit8", ctrlKey: true, altKey: true }))).toBe(false);
    expect(isEscapeAlias(key({ key: "[", code: "BracketLeft", metaKey: true }))).toBe(false);
    expect(isEscapeAlias(key({ key: "[", code: "BracketLeft" }))).toBe(false);
  });

  it("dispatches Escape on the focused element and swallows the original key", () => {
    uninstall = installEscapeAlias(window);
    const input = document.createElement("input");
    document.body.append(input);
    const seen: string[] = [];
    window.addEventListener("keydown", (e) => seen.push(e.key));
    const onInput = vi.fn((e: KeyboardEvent) => e.key);
    input.addEventListener("keydown", onInput);

    const original = key({ key: "[", code: "BracketLeft", ctrlKey: true });
    input.dispatchEvent(original);

    expect(original.defaultPrevented).toBe(true);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.calls[0]?.[0].key).toBe("Escape");
    expect(seen).toEqual(["Escape"]);
  });

  it("leaves AltGr+8 alone so [ can still be typed on a German layout", () => {
    uninstall = installEscapeAlias(window);
    const input = document.createElement("input");
    document.body.append(input);
    const onInput = vi.fn();
    input.addEventListener("keydown", onInput);
    const altGr = key({ key: "[", code: "Digit8", ctrlKey: true, altKey: true });
    input.dispatchEvent(altGr);
    expect(altGr.defaultPrevented).toBe(false);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.calls[0]?.[0]).toBe(altGr);
  });
});
