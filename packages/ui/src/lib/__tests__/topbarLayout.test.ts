import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const global = readFileSync(join(__dirname, "../../styles/global.css"), "utf8");

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(global);
  if (!rule) throw new Error(`${selector} is not a rule in global.css`);
  return rule[1] ?? "";
}

describe("profile badge", () => {
  it("is a block container that ends long text with an ellipsis", () => {
    const css = declarations(".insights-icon-btn.profile-badge");
    expect(css).toMatch(/display:\s*inline-block/);
    expect(css).toMatch(/max-width:\s*\d/);
    expect(css).toMatch(/text-align:\s*left/);
    expect(css).toMatch(/overflow:\s*hidden/);
    expect(css).toMatch(/text-overflow:\s*ellipsis/);
    expect(css).toMatch(/white-space:\s*nowrap/);
  });
});

describe("issue drawer", () => {
  it("starts below the measured top bar and, in edit mode, the edit bar", () => {
    expect(declarations(".issue-drawer")).toMatch(
      /top:\s*calc\(var\(--topbar-height,\s*var\(--nav-height\)\)\s*\+\s*var\(--editbar-height,\s*0px\)\)/,
    );
  });
});

describe("edit mode bar", () => {
  it("sticks below the measured top bar, not a fixed nav height", () => {
    expect(declarations(".edit-mode-bar")).toMatch(/top:\s*var\(--topbar-height,\s*var\(--nav-height\)\)/);
  });
});
