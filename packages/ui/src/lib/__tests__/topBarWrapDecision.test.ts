import { describe, expect, it } from "vitest";
import { shouldWrapTopBar } from "../topBarWrap";

describe("shouldWrapTopBar", () => {
  it("wraps only when the required width exceeds the available width", () => {
    expect(shouldWrapTopBar(1000, 1000, false)).toBe(false);
    expect(shouldWrapTopBar(1001, 1000, false)).toBe(true);
  });

  it("stays wrapped until the one-row layout fits with the hysteresis margin", () => {
    expect(shouldWrapTopBar(1000, 1000, true)).toBe(true);
    expect(shouldWrapTopBar(1000, 1007, true)).toBe(true);
    expect(shouldWrapTopBar(1000, 1008, true)).toBe(false);
  });

  it("accepts a custom hysteresis", () => {
    expect(shouldWrapTopBar(1000, 1010, true, 20)).toBe(true);
  });
});
