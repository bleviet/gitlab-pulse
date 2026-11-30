import { describe, expect, it } from "vitest";
import { splitScopedLabel } from "../scopedLabels";

describe("splitScopedLabel", () => {
  it("splits at the last separator", () => {
    expect(splitScopedLabel("type::bug")).toEqual({ scope: "type", value: "bug" });
    expect(splitScopedLabel("team::core::bug")).toEqual({ scope: "team::core", value: "bug" });
  });

  it("keeps single colons and spaces in the parts", () => {
    expect(splitScopedLabel("a:b::c d")).toEqual({ scope: "a:b", value: "c d" });
  });

  it("treats a label without both parts as an ordinary label", () => {
    for (const name of ["bug", "type:bug", "::bug", "type::", "::", ""]) {
      expect(splitScopedLabel(name), name).toBeNull();
    }
  });
});
