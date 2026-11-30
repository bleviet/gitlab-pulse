import { describe, expect, it } from "vitest";

import { labelScope, replacedScopedLabels } from "../../src/gitlab/scopedLabels.js";

describe("labelScope", () => {
  it("is everything before the last separator", () => {
    expect(labelScope("type::bug")).toBe("type");
    expect(labelScope("team::core::bug")).toBe("team::core");
    expect(labelScope("a:b::c")).toBe("a:b");
  });

  it("is null unless both parts are non-empty", () => {
    for (const name of ["bug", "type:bug", "::bug", "type::", "::", ""]) {
      expect(labelScope(name), name).toBeNull();
    }
  });
});

describe("replacedScopedLabels", () => {
  const current = ["type::feature", "priority::1", "bug", "team::core::x"];

  it("lists the current labels that share a scope with an added one", () => {
    expect(replacedScopedLabels(current, ["type::bug", "team::core::y"])).toEqual([
      "type::feature",
      "team::core::x",
    ]);
  });

  it("keeps labels that are added again, other scopes and ordinary labels", () => {
    expect(replacedScopedLabels(current, ["type::feature"])).toEqual([]);
    expect(replacedScopedLabels(current, ["team::other"])).toEqual([]);
    expect(replacedScopedLabels(current, ["bug", "docs"])).toEqual([]);
  });
});
