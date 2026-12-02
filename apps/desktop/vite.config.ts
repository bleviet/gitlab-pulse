import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vite";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const ui = here("../../packages/ui");
const entry = here("src/main.tsx");
const outDir = here("dist");

/**
 * The desktop build reuses `packages/ui` unchanged (its `index.html`, styles,
 * and components) and swaps only the script the page loads: `/src/main.tsx` of
 * the UI package becomes the desktop entry, which installs the in-process
 * engine before rendering `App`. The UI's own entry, and with it the service
 * worker registration, is never part of this build.
 */
function desktopEntry(): Plugin {
  return {
    name: "insights-desktop-entry",
    enforce: "pre",
    resolveId: (id) => (id === "/src/main.tsx" ? entry : null),
    transformIndexHtml: (html) => html.replace(/\s*<link rel="manifest"[^>]*>/, ""),
    // The app is not installable from a browser, so the UI's web manifest in `public/` is dead weight.
    closeBundle() {
      rmSync(`${outDir}/manifest.webmanifest`, { force: true });
    },
  };
}

export default defineConfig({
  root: ui,
  base: "./",
  publicDir: `${ui}/public`,
  plugins: [react(), desktopEntry()],
  resolve: {
    alias: [{ find: /^@insights-for-gitlab\/core$/, replacement: here("../../packages/core/src/index.ts") }],
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    outDir,
    emptyOutDir: true,
  },
});
