import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const styles = join(__dirname, "../../styles");
const tokens = readFileSync(join(styles, "tokens.css"), "utf8");
const global = readFileSync(join(styles, "global.css"), "utf8");

function layer(name: string): number {
  const match = new RegExp(`--z-${name}:\\s*(\\d+)\\s*;`).exec(tokens);
  if (!match) throw new Error(`--z-${name} is not defined in tokens.css`);
  return Number(match[1]);
}

/** The z-index declared by the first rule whose selector is exactly `selector`. */
function zIndexOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(global);
  const value = rule ? /z-index:\s*([^;]+);/.exec(rule[1] ?? "") : null;
  if (!value) throw new Error(`${selector} has no z-index in global.css`);
  return (value[1] ?? "").trim();
}

describe("z-index scale", () => {
  it("orders the layers: content < drawer < edit bar < top bar < popovers < modals < dialogs < tooltips", () => {
    const order = ["drawer", "edit-bar", "topbar", "popover", "modal", "floating", "dialog", "tooltip"].map(layer);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });

  it("keeps the top bar above the drawer so its popovers are not covered", () => {
    expect(zIndexOf(".insights-topbar")).toBe("var(--z-topbar)");
    expect(zIndexOf(".issue-drawer")).toBe("var(--z-drawer)");
    expect(layer("topbar")).toBeGreaterThan(layer("drawer"));
  });

  it("keeps the edit bar above the drawer, which starts below it, so its menu overlaps the drawer", () => {
    expect(layer("edit-bar")).toBeGreaterThan(layer("drawer"));
    expect(layer("edit-bar")).toBeLessThan(layer("topbar"));
  });

  it("gives the edit bar and the layers above the content a named token", () => {
    expect(zIndexOf(".edit-mode-bar")).toBe("var(--z-edit-bar)");
    expect(zIndexOf(".modal-backdrop")).toBe("var(--z-modal)");
    expect(zIndexOf(".settings-modal-backdrop")).toBe("var(--z-dialog)");
    expect(zIndexOf(".chart-tooltip")).toBe("var(--z-tooltip)");
  });

  it("leaves no raw z-index above the content layer outside the scale", () => {
    const values = [...global.matchAll(/z-index:\s*([^;]+);/g)].map((m) => (m[1] ?? "").trim());
    const raw = values.filter((v) => !v.startsWith("var(--z-")).map(Number);
    expect(raw.every((v) => Number.isInteger(v) && v < layer("drawer"))).toBe(true);
  });
});
