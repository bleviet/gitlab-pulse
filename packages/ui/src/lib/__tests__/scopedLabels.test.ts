import { describe, expect, it } from "vitest";
import { sameScopeLabels, splitScopedLabel } from "../scopedLabels";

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

describe("sameScopeLabels", () => {
  const selected = ["type::feature", "priority::1", "bug", "team::core::x"];

  it("lists the other labels of the same scope", () => {
    expect(sameScopeLabels("type::bug", selected)).toEqual(["type::feature"]);
    expect(sameScopeLabels("team::core::y", selected)).toEqual(["team::core::x"]);
  });

  it("ignores the label itself, other scopes and ordinary labels", () => {
    expect(sameScopeLabels("type::feature", selected)).toEqual([]);
    expect(sameScopeLabels("team::other", selected)).toEqual([]);
    expect(sameScopeLabels("bug", selected)).toEqual([]);
  });
});
