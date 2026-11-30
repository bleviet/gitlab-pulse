import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("desktop entry", () => {
  const entry = read("../src/main.tsx");
  const uiEntry = read("../../../packages/ui/src/main.tsx");

  it("installs the engine before rendering and never registers a service worker", () => {
    expect(entry).not.toMatch(/registerSw|registerServiceWorker|serviceWorker/);
    expect(entry.indexOf("bootDesktop()")).toBeGreaterThan(-1);
    expect(entry.indexOf("bootDesktop()")).toBeLessThan(entry.indexOf("render("));
  });

  it("loads the same stylesheets and root component as the UI package's own entry", () => {
    const sheets = (source: string): string[] =>
      [...source.matchAll(/import "[./]*(?:packages\/ui\/)?(?:src\/)?(\.?\/?styles\/[\w.]+\.css)"/g)].map(
        (m) => m[1] ?? "",
      );
    expect(sheets(uiEntry).length).toBeGreaterThan(0);
    expect(sheets(entry).map((s) => s.replace(/^\.\//, ""))).toEqual(
      sheets(uiEntry).map((s) => s.replace(/^\.\//, "")),
    );
    expect(entry).toContain('import { App } from "../../../packages/ui/src/App"');
  });
});
