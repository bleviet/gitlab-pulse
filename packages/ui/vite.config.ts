import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL(".", import.meta.url));
const SW_PLACEHOLDER = /["'`]__INSIGHTS_PRECACHE__["'`]/;
const PRECACHED_STATIC = /^static\/[^/]+\.(png|svg|woff2)$/;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/**
 * Builds `sw.js` as its own entry and, once the bundle is on disk, writes the
 * precache list into it: `index.html`, the files it loads (hashed entry
 * script, stylesheet, preloaded chunks), the manifest, the icons, and the
 * woff2 font. Lazy chunks and other fonts are cached by the worker when first
 * used. The version hashes every listed file, so `sw.js` changes whenever the
 * build does and browsers pick up the update.
 */
function insightsPwa(): Plugin {
  let outDir = "";
  let base = "/";
  return {
    name: "insights-pwa",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      base = config.base;
    },
    closeBundle() {
      const html = readFileSync(join(outDir, "index.html"), "utf8");
      const loaded = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
        .map((match) => match[1] ?? "")
        .filter((url) => url.startsWith(`${base}assets/`))
        .map((url) => url.slice(base.length));
      const bundled = listFiles(outDir)
        .map((file) => relative(outDir, file).split(sep).join("/"))
        .filter((path) => PRECACHED_STATIC.test(path) || path === "manifest.webmanifest" || path === "favicon.ico");
      const urls = [...new Set(["index.html", ...loaded, ...bundled])].sort();
      const hash = createHash("sha256");
      for (const path of urls) hash.update(path).update("\0").update(readFileSync(join(outDir, path)));
      const manifest = { version: hash.digest("hex").slice(0, 12), urls };

      const swFile = join(outDir, "sw.js");
      const source = readFileSync(swFile, "utf8");
      if (!SW_PLACEHOLDER.test(source)) throw new Error("sw.js has no precache placeholder");
      if (/(?:^|[;}\n])\s*import\s*[\w{*"']/.test(source)) throw new Error("sw.js has an import statement; the classic worker must be self-contained");
      writeFileSync(swFile, source.replace(SW_PLACEHOLDER, () => JSON.stringify(manifest)));
    },
  };
}

/** The demo and the VS Code webview are not installable, so their page drops the manifest link. */
function withoutManifestLink(): Plugin {
  return {
    name: "insights-no-manifest",
    transformIndexHtml: (html) => html.replace(/\s*<link rel="manifest"[^>]*>/, ""),
  };
}

export default defineConfig(({ command, mode }) => {
  const embedded = mode === "demo" || mode === "vscode" || mode === "desktop";
  const hosted = command === "build" && !embedded;
  return {
    plugins: [react(), ...(hosted ? [insightsPwa()] : embedded ? [withoutManifestLink()] : [])],
    build: hosted
      ? {
          rollupOptions: {
            input: { index: resolve(root, "index.html"), sw: resolve(root, "src/sw.ts") },
            output: {
              entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
            },
          },
        }
      : {},
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: "http://127.0.0.1:8501",
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: "./src/test/setup.ts",
    },
  };
});
