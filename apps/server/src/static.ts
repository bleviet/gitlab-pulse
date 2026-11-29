/** Built SPA serving: `/assets` and `/static` mounts, SPA fallback, and the dev notice. */

import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

import type { Context, Hono } from "hono";

import { HttpError } from "./errors.js";

const ASSET_SUFFIXES = new Set([
  ".ico", ".png", ".svg", ".js", ".css", ".woff2", ".ttf", ".map", ".jpg", ".jpeg", ".webp",
]);

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/vnd.microsoft.icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
};

const NO_CACHE = { "Cache-Control": "no-cache" };

const DEV_NOTICE = {
  message:
    "Frontend build not found. Run 'npm run build:ui' or start Vite dev server ('npm run dev:ui').",
  api: "/api/dashboard",
};

/** Serves one file with ETag and Last-Modified validators; null when it is not a file. */
async function sendFile(
  c: Context,
  path: string,
  extra: Record<string, string> = {},
  contentType?: string,
): Promise<Response | null> {
  const info = await stat(path).catch(() => null);
  if (info === null || !info.isFile()) return null;
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const lastModified = info.mtime.toUTCString();
  const headers: Record<string, string> = {
    "Content-Type": contentType ?? MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
    ETag: etag,
    "Last-Modified": lastModified,
    ...extra,
  };
  const noneMatch = c.req.header("If-None-Match");
  const since = c.req.header("If-Modified-Since");
  const notModified =
    noneMatch !== undefined
      ? noneMatch.split(",").some((tag) => tag.trim() === etag)
      : since !== undefined && Date.parse(since) >= Math.floor(info.mtimeMs / 1000) * 1000;
  if (notModified) return new Response(null, { status: 304, headers });
  return new Response(await readFile(path), { status: 200, headers });
}

/** The resolved path when it stays inside `root`, else null. */
function inside(root: string, candidate: string): string | null {
  const rel = relative(root, candidate);
  return rel.startsWith("..") || isAbsolute(rel) ? null : candidate;
}

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Registers the SPA routes; call after every API route. */
export function mountStatic(app: Hono, distDir: string): void {
  const dist = resolve(distDir);
  const indexFile = join(dist, "index.html");

  if (!existsSync(indexFile)) {
    app.get("/", (c) => c.json(DEV_NOTICE));
    return;
  }

  for (const mount of ["assets", "static"]) {
    const dir = join(dist, mount);
    if (!existsSync(dir)) continue;
    app.get(`/${mount}/*`, async (c) => {
      const rel = safeDecode(c.req.path).slice(mount.length + 2);
      const target = inside(dir, resolve(dir, rel));
      const response = target === null ? null : await sendFile(c, target);
      if (response === null) throw new HttpError(404, "Not Found");
      return response;
    });
  }

  app.get("/", async (c) => (await sendFile(c, indexFile, NO_CACHE)) as Response);

  app.get("*", async (c) => {
    const rel = safeDecode(c.req.path).replace(/^\/+/, "");
    if (rel === "api" || rel.startsWith("api/")) throw new HttpError(404, "API endpoint not found");
    const candidate = inside(dist, resolve(dist, rel));
    if (candidate === null) throw new HttpError(404, "Not found");
    const isIcon = extname(candidate).toLowerCase() === ".ico";
    const file = await sendFile(
      c,
      candidate,
      isIcon ? NO_CACHE : {},
      isIcon ? "image/x-icon" : undefined,
    );
    if (file !== null) return file;
    if (
      rel === "favicon.ico" ||
      rel.startsWith("static/") ||
      rel.startsWith("assets/") ||
      ASSET_SUFFIXES.has(extname(rel).toLowerCase())
    ) {
      throw new HttpError(404, "Not found");
    }
    return (await sendFile(c, indexFile, NO_CACHE)) as Response;
  });
}
