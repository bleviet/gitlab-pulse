import { describe, expect, it } from "vitest";

import { boundedText, commentBody, discussionId, expectedArg, idList, issueSearchText, issueTitle, linkType, newIssueArg, notesCursor, optionalDate, optionalId, optionalWeight, reactionName, reactionTarget, snippetIds, stateEvent, templateKey, timestamp } from "../../src/host/checks.js";
import { externalUrl, httpUrl } from "../../src/host/checks.js";

describe("httpUrl", () => {
  it("accepts http(s) URLs and trims trailing slashes", () => {
    expect(httpUrl(" https://insights.example.com// ", "URL")).toBe("https://insights.example.com");
    expect(httpUrl("http://localhost:8501/insights/", "URL")).toBe("http://localhost:8501/insights");
  });

  it("rejects other schemes and unparsable values", () => {
    for (const value of ["ftp://x", "file:///etc/passwd", "javascript:alert(1)", "nope", "", 5, null]) {
      expect(() => httpUrl(value, "URL"), String(value)).toThrow(expect.objectContaining({ status: 422 }));
    }
  });

  it("rejects a query, fragment, or credentials", () => {
    for (const value of [
      "https://host/?a=1",
      "https://host/#top",
      "https://user@host/",
      "https://:pw@host/",
      "https://user:pw@host/",
    ]) {
      expect(() => httpUrl(value, "URL"), value).toThrow(expect.objectContaining({ status: 422 }));
    }
  });
});

describe("externalUrl", () => {
  it("accepts http(s) links with a path, query and fragment", () => {
    expect(externalUrl(" https://gitlab.example.com/g/p/-/issues/5?a=1#note_2 ", "Link")).toBe(
      "https://gitlab.example.com/g/p/-/issues/5?a=1#note_2",
    );
  });

  it("rejects other schemes, credentials and non-strings", () => {
    for (const value of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "https://u:p@host/", "nope", 5, null]) {
      expect(() => externalUrl(value, "Link"), String(value)).toThrow(expect.objectContaining({ status: 422 }));
    }
  });
});

describe("issue editor arguments", () => {
  const rejects = (fn: () => unknown) => expect(fn).toThrow(expect.objectContaining({ status: 422 }));

  it("accepts 1 to 200 positive ids for a snippet request, duplicates included", () => {
    expect(snippetIds([3, 1, 3], "ids")).toEqual([3, 1, 3]);
    expect(snippetIds(Array.from({ length: 200 }, (_, i) => i + 1), "ids")).toHaveLength(200);
    for (const value of [[], "1", null, [0], [1.5], ["1"], Array.from({ length: 201 }, (_, i) => i + 1)]) {
      rejects(() => snippetIds(value, "ids"));
    }
  });

  it("accepts a list of distinct positive ids, also an empty one", () => {
    expect(idList([], "ids")).toEqual([]);
    expect(idList([3, 1], "ids")).toEqual([3, 1]);
    for (const value of ["1", [0], [-1], [1.5], ["1"], [1, 1], null, Array.from({ length: 101 }, (_, i) => i + 1)]) {
      rejects(() => idList(value, "ids"));
    }
  });

  it("unwraps the optional expected value and checks it like the new value", () => {
    expect(expectedArg(undefined, (v) => optionalId(v, "id"))).toBeUndefined();
    expect(expectedArg(null, (v) => optionalId(v, "id"))).toBeUndefined();
    expect(expectedArg({ value: null }, (v) => optionalId(v, "id"))).toEqual({ value: null });
    expect(expectedArg({ value: 4 }, (v) => optionalId(v, "id"))).toEqual({ value: 4 });
    for (const value of [{}, { value: 0 }, { value: undefined }, 4, "4", [4]]) {
      rejects(() => expectedArg(value, (v) => optionalId(v, "id")));
    }
  });

  it("accepts null or a positive id", () => {
    expect(optionalId(null, "id")).toBeNull();
    expect(optionalId(4, "id")).toBe(4);
    for (const value of [0, -1, "4", undefined, 1.2]) rejects(() => optionalId(value, "id"));
  });

  it("limits the length of a text", () => {
    expect(boundedText("abc", "t", 3)).toBe("abc");
    rejects(() => boundedText("abcd", "t", 3));
    rejects(() => boundedText(3, "t", 3));
  });

  it("accepts issue search text that is not blank and at most 500 characters", () => {
    expect(issueSearchText(" a b ", "q")).toBe(" a b ");
    expect(issueSearchText("x".repeat(500), "q")).toHaveLength(500);
    for (const value of ["", "  ", "x".repeat(501), 5, null]) rejects(() => issueSearchText(value, "q"));
  });

  it("accepts a readable timestamp only", () => {
    expect(timestamp("2025-01-02T10:00:00.123Z", "t")).toBe("2025-01-02T10:00:00.123Z");
    for (const value of ["yesterday", "", 5, null]) rejects(() => timestamp(value, "t"));
  });

  it("accepts close and reopen as the state event", () => {
    expect(stateEvent("close", "e")).toBe("close");
    expect(stateEvent("reopen", "e")).toBe("reopen");
    for (const value of ["closed", "", null, undefined, 1]) rejects(() => stateEvent(value, "e"));
  });

  it("accepts null or a real YYYY-MM-DD date", () => {
    expect(optionalDate(null, "d")).toBeNull();
    expect(optionalDate("2024-02-29", "d")).toBe("2024-02-29");
    for (const value of ["2025-02-29", "2025-13-01", "2025-3-4", "2025-03-04T00:00:00Z", "", undefined, 20250304]) {
      rejects(() => optionalDate(value, "d"));
    }
  });

  it("accepts the three link types only", () => {
    for (const value of ["relates_to", "blocks", "is_blocked_by"]) expect(linkType(value, "t")).toBe(value);
    for (const value of ["duplicates", "", null, undefined, 1]) rejects(() => linkType(value, "t"));
  });

  it("trims a title and rejects an empty or over-long one", () => {
    expect(issueTitle("  Fix it ", "t")).toBe("Fix it");
    expect(issueTitle("x".repeat(255), "t")).toHaveLength(255);
    for (const value of ["", "   ", "x".repeat(256), null, 5]) rejects(() => issueTitle(value, "t"));
  });

  it("accepts null or a non-negative integer weight", () => {
    expect(optionalWeight(null, "w")).toBeNull();
    expect(optionalWeight(0, "w")).toBe(0);
    expect(optionalWeight(8, "w")).toBe(8);
    for (const value of [-1, 1.5, "3", undefined, Number.NaN]) rejects(() => optionalWeight(value, "w"));
  });

  it("accepts a 40-character lowercase hex discussion id only", () => {
    expect(discussionId("0".repeat(40), "d")).toBe("0".repeat(40));
    for (const value of ["", "a".repeat(39), "a".repeat(41), "A".repeat(40), `${"a".repeat(39)}g`, `${"a".repeat(38)}/.`, null, 5]) {
      rejects(() => discussionId(value, "d"));
    }
  });

  it("accepts an opaque base64-like cursor and rejects anything else", () => {
    for (const value of ["eyJpZCI6IjEifQ", "abc+/=", "a-b_c", "7"]) expect(notesCursor(value, "c")).toBe(value);
    for (const value of ["", "a b", "a?b=1", "../x", "a\nb", "x".repeat(501), null, 5]) rejects(() => notesCursor(value, "c"));
  });

  it("accepts GitLab's emoji names only", () => {
    for (const value of ["thumbsup", "+1", "-1", "keycap_ten", "a".repeat(64), "100"]) expect(reactionName(value, "n")).toBe(value);
    for (const value of ["", "Thumbsup", "a b", ":rocket:", "a/b", "ä", "a".repeat(65), "a\nb", null, 5]) rejects(() => reactionName(value, "n"));
  });

  it("accepts the issue or a note with a positive id as the reaction target", () => {
    expect(reactionTarget({ kind: "issue" }, "t")).toEqual({ kind: "issue" });
    expect(reactionTarget({ kind: "issue", note_id: 5 }, "t")).toEqual({ kind: "issue" });
    expect(reactionTarget({ kind: "note", note_id: 7, extra: 1 }, "t")).toEqual({ kind: "note", note_id: 7 });
    for (const value of [null, undefined, "issue", 5, [], {}, { kind: "note" }, { kind: "note", note_id: 0 }, { kind: "note", note_id: "3" }, { kind: "thread" }]) {
      rejects(() => reactionTarget(value, "t"));
    }
  });

  it("accepts a comment with text and rejects a blank or non-string one", () => {
    expect(commentBody(" hi ", "c")).toBe(" hi ");
    for (const value of ["", "  \n", null, 5]) rejects(() => commentBody(value, "c"));
  });
});

describe("new issue arguments", () => {
  const rejects = (fn: () => unknown, message?: string | RegExp) =>
    expect(fn).toThrow(expect.objectContaining({ status: 422, ...(message === undefined ? {} : { message }) }));

  it("accepts a template key with text, at most 255 characters", () => {
    expect(templateKey("Bug report", "k")).toBe("Bug report");
    expect(templateKey("x".repeat(255), "k")).toHaveLength(255);
    for (const value of ["", "  ", "x".repeat(256), 5, null, undefined]) rejects(() => templateKey(value, "k"));
  });

  it("fills in what is absent and trims the title", () => {
    expect(newIssueArg({ title: " T " })).toEqual({
      title: "T",
      description: "",
      labels: [],
      assignee_ids: [],
      milestone_id: null,
      due_date: null,
      weight: null,
    });
    expect(
      newIssueArg({ title: "T", description: "D", labels: ["a"], assignee_ids: [1], milestone_id: 2, due_date: "2030-01-31", weight: 0, extra: 1 }),
    ).toEqual({ title: "T", description: "D", labels: ["a"], assignee_ids: [1], milestone_id: 2, due_date: "2030-01-31", weight: 0 });
  });

  it("says what is wrong with the first problem field", () => {
    rejects(() => newIssueArg({}), "The title must be a string.");
    rejects(() => newIssueArg({ title: " " }), "The title must not be empty.");
    rejects(() => newIssueArg({ title: "T", labels: "a" }), "The labels must be a list of strings.");
    rejects(() => newIssueArg({ title: "T", weight: "3" }), "The weight must be a non-negative integer.");
    rejects(() => newIssueArg({ title: "T", description: null }), "The description must be a string.");
    for (const value of [null, undefined, "text", 5, []]) rejects(() => newIssueArg(value));
  });
});
