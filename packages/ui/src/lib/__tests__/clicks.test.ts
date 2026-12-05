import { describe, expect, it } from "vitest";
import { httpUrl } from "../clicks";

describe("httpUrl", () => {
  it("keeps http and https URLs only", () => {
    expect(httpUrl("https://gitlab.example.com/a")).toBe("https://gitlab.example.com/a");
    expect(httpUrl("HTTP://x")).toBe("HTTP://x");
    expect(httpUrl("javascript:alert(1)")).toBeNull();
    expect(httpUrl("data:text/html,x")).toBeNull();
    expect(httpUrl("/relative")).toBeNull();
    expect(httpUrl(null)).toBeNull();
  });
});
