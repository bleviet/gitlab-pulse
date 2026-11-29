import { describe, expect, it } from "vitest";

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
