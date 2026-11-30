import { describe, expect, it } from "vitest";
import { describeLoadErrors } from "../ruleLoadErrors";
import type { RuleSetItem } from "../types";

const set = (name: string): RuleSetItem => ({ name, revision: "r", rule: {} as RuleSetItem["rule"] });

describe("describeLoadErrors", () => {
  it("names the reason a file cannot be read", () => {
    const [item] = describeLoadErrors(
      { "broken.yaml": "while parsing a flow sequence\n  expected ',' or ']'" },
      [set("default")],
    );
    expect(item).toEqual({
      file: "broken.yaml",
      name: "broken",
      readable: false,
      text: "broken.yaml could not be read and is ignored: while parsing a flow sequence expected ',' or ']'",
    });
  });

  it("keeps the server wording for a valid file that has no effect", () => {
    const reason = "Project 5 is claimed by both 'a.yaml' and 'b.yaml'. 'b.yaml' has no effect until the conflict is resolved.";
    const [item] = describeLoadErrors({ "b.yaml": reason }, [set("a"), set("b")]);
    expect(item).toMatchObject({ name: "b", readable: true, text: reason });
  });

  it("shortens a very long reason", () => {
    const [item] = describeLoadErrors({ "x.yaml": "a".repeat(500) }, []);
    expect(item?.text.endsWith("…")).toBe(true);
    expect(item?.text.length).toBeLessThan(300);
  });
});
