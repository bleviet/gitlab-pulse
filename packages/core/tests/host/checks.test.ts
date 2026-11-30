import { describe, expect, it } from "vitest";

import { boundedText, idList, optionalId, timestamp } from "../../src/host/checks.js";
import { httpUrl } from "../../src/host/checks.js";

describe("httpUrl", () => {
  it("accepts http(s) URLs and trims trailing slashes", () => {
    expect(httpUrl(" https://pulse.example.com// ", "URL")).toBe("https://pulse.example.com");
    expect(httpUrl("http://localhost:8501/pulse/", "URL")).toBe("http://localhost:8501/pulse");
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

describe("issue editor arguments", () => {
  const rejects = (fn: () => unknown) => expect(fn).toThrow(expect.objectContaining({ status: 422 }));

  it("accepts a list of distinct positive ids, also an empty one", () => {
    expect(idList([], "ids")).toEqual([]);
    expect(idList([3, 1], "ids")).toEqual([3, 1]);
    for (const value of ["1", [0], [-1], [1.5], ["1"], [1, 1], null, Array.from({ length: 101 }, (_, i) => i + 1)]) {
      rejects(() => idList(value, "ids"));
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

  it("accepts a readable timestamp only", () => {
    expect(timestamp("2025-01-02T10:00:00.123Z", "t")).toBe("2025-01-02T10:00:00.123Z");
    for (const value of ["yesterday", "", 5, null]) rejects(() => timestamp(value, "t"));
  });
});
