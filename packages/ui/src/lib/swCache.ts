/** Cache naming and request routing for the app-shell service worker (`src/sw.ts`). */

export const CACHE_PREFIX = "insights-shell-";

export type Strategy = "network-first" | "cache-first" | "bypass";

export interface RequestInfo {
  method: string;
  mode: string;
  url: string;
}

/** The cache holding one build's precached files. */
export function cacheName(version: string): string {
  return `${CACHE_PREFIX}${version}`;
}

/** Caches of this app left over from earlier builds; caches of other apps are never listed. */
export function staleCacheNames(keys: readonly string[], current: string): string[] {
  return keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== current);
}

/**
 * How the service worker answers `request`. Only same-origin GETs inside
 * `scope` are handled, and `/api/*` is never cached or answered from a cache.
 * Navigations go network-first so a deployed update shows up on the next
 * load; precached and hashed files (`assets/`, `static/`) are cache-first.
 */
export function strategyFor(request: RequestInfo, scope: string, precached: ReadonlySet<string>): Strategy {
  if (request.method !== "GET") return "bypass";
  const url = new URL(request.url);
  const base = new URL(scope);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return "bypass";
  const path = url.pathname.slice(base.pathname.length);
  if (path === "api" || path.startsWith("api/")) return "bypass";
  if (path === "sw.js") return "bypass";
  if (request.mode === "navigate") return "network-first";
  if (path.startsWith("assets/") || path.startsWith("static/") || precached.has(path)) return "cache-first";
  return "bypass";
}

const SERVER_PAGES = ["docs", "redoc", "openapi.json", "api"];

/**
 * Whether the navigation response for `url` is the SPA's `index.html` and so
 * may be stored as the offline shell. The server's `/docs`, `/redoc`,
 * `/openapi.json` and `/api/*` pages are HTML or JSON of their own.
 */
export function isShellRoute(url: string, scope: string): boolean {
  const path = new URL(url).pathname.slice(new URL(scope).pathname.length);
  return !SERVER_PAGES.some((page) => path === page || path.startsWith(`${page}/`));
}
