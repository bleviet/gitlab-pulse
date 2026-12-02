import { describe, expect, it } from "vitest";
import {
  MAX_PER_KIND,
  MAX_SUGGESTIONS,
  buildSuggestionSource,
  buildSuggestions,
  removeToken,
  type SuggestionSource,
} from "../searchSuggestions";
import type { IssueItem } from "../types";

const source: SuggestionSource = {
  assignees: ["Ann Lee", "Bob", "Unassigned"],
  labels: ["bug", "type::bug", "Feature"],
  milestones: ["v1", "v2"],
};

const names = (text: string, src: SuggestionSource = source) =>
  buildSuggestions(text, src).options.map((o) => `${o.kind}:${o.value}`);

describe("buildSuggestionSource", () => {
  it("collects distinct sorted values; no assignee becomes Unassigned; no milestone is skipped", () => {
    const issue = (over: Partial<IssueItem>) => ({ assignee: "", milestone: null, labels: [], contexts: [], ...over }) as IssueItem;
    expect(
      buildSuggestionSource([
        issue({ assignee: "Bob", labels: ["b"], milestone: "v2" }),
        issue({ assignee: "", contexts: ["a"], milestone: "v1" }),
        issue({ assignee: "Bob", labels: ["b"] }),
      ]),
    ).toEqual({ assignees: ["Bob", "Unassigned"], labels: ["a", "b"], milestones: ["v1", "v2"] });
  });
});

describe("buildSuggestions", () => {
  it("has no options for empty text", () => {
    expect(buildSuggestions("  ", source).options).toEqual([]);
  });

  it("lists Search text first, then assignees, labels, milestones, case-insensitive substring", () => {
    expect(names("E")).toEqual([
      "text:E",
      "assignee:Ann Lee",
      "assignee:Unassigned",
      "label:type::bug",
      "label:Feature",
    ]);
  });

  it("highlights Search text without a prefix", () => {
    expect(buildSuggestions("an", source).defaultIndex).toBe(0);
  });

  it("matches across kinds", () => {
    expect(names("v")).toEqual(["text:v", "milestone:v1", "milestone:v2"]);
    expect(names("bug")).toEqual(["text:bug", "label:bug", "label:type::bug"]);
  });

  it("uses the last token only", () => {
    expect(names("fix lee")).toEqual(["text:fix lee", "assignee:Ann Lee"]);
    expect(names("fix ")).toEqual(["text:fix "]);
  });

  it("limits to one kind with a prefix and highlights its first option", () => {
    const r = buildSuggestions("@b", source);
    expect(r.options.map((o) => o.kind)).toEqual(["text", "assignee"]);
    expect(r.defaultIndex).toBe(1);
    expect(names("~bug")).toEqual(["text:~bug", "label:bug", "label:type::bug"]);
    expect(names("%v")).toEqual(["text:%v", "milestone:v1", "milestone:v2"]);
    expect(names("@")).toEqual(["text:@", "assignee:Ann Lee", "assignee:Bob", "assignee:Unassigned"]);
  });

  it("highlights Search text when the prefix matches nothing", () => {
    const r = buildSuggestions("@zzz", source);
    expect(r.options).toHaveLength(1);
    expect(r.defaultIndex).toBe(0);
  });

  it("limits to 5 per kind and 12 in total", () => {
    const many: SuggestionSource = {
      assignees: Array.from({ length: 9 }, (_, i) => `a${i}`),
      labels: Array.from({ length: 9 }, (_, i) => `a-l${i}`),
      milestones: Array.from({ length: 9 }, (_, i) => `a-m${i}`),
    };
    const r = buildSuggestions("a", many);
    expect(r.options.filter((o) => o.kind === "assignee")).toHaveLength(MAX_PER_KIND);
    expect(r.options.filter((o) => o.kind === "label")).toHaveLength(MAX_PER_KIND);
    expect(r.options.length).toBe(MAX_SUGGESTIONS);
    expect(buildSuggestions("@a", many).options.length).toBe(1 + MAX_PER_KIND);
  });
});

describe("removeToken", () => {
  it("removes the last token and keeps the rest as free text", () => {
    const { token } = buildSuggestions("fix  @ann", source);
    expect(token).toEqual({ start: 5, end: 9 });
    expect(removeToken("fix  @ann", token as { start: number; end: number }, "Ann Lee")).toBe("fix");
    expect(removeToken("ann", { start: 0, end: 3 }, "Ann Lee")).toBe("");
  });

  it("also removes the earlier words that are words of a multi-word label", () => {
    const text = "fix ux deb";
    const { token } = buildSuggestions(text, { ...source, labels: ["UX debt"] });
    expect(removeToken(text, token as { start: number; end: number }, "UX debt")).toBe("fix");
    const prefixed = "fix ~ux deb";
    const { token: t2 } = buildSuggestions(prefixed, { ...source, labels: ["UX debt"] });
    expect(removeToken(prefixed, t2 as { start: number; end: number }, "UX debt")).toBe("fix");
  });

  it("also removes the earlier words of a multi-word assignee, but stops at other words", () => {
    const text = "login jane do";
    const { token } = buildSuggestions(text, { ...source, assignees: ["Jane Doe"] });
    expect(removeToken(text, token as { start: number; end: number }, "Jane Doe")).toBe("login");
    expect(removeToken("jane login do", { start: 11, end: 13 }, "Jane Doe")).toBe("jane login");
  });
});
