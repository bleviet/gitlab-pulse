/** `405 Method Not Allowed` for a path that exists under other methods, like Starlette's router. */

import type { Hono } from "hono";

const compiled = new WeakMap<Hono, { pattern: RegExp; method: string }[]>();

function toPattern(path: string): RegExp {
  const source = path
    .split("/")
    .map((segment) =>
      segment === "*" ? ".*" : segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${source}/?$`);
}

/**
 * The methods of the first registered route that matches `path` under a
 * different method (Starlette answers with the first partial match), or null.
 * A GET route also allows HEAD.
 */
export function allowedMethods(app: Hono, path: string): string[] | null {
  let routes = compiled.get(app);
  if (routes === undefined) {
    routes = app.routes
      .filter((route) => route.method !== "ALL")
      .map((route) => ({ pattern: toPattern(route.path), method: route.method }));
    compiled.set(app, routes);
  }
  const match = routes.find((route) => route.pattern.test(path));
  if (match === undefined) return null;
  return match.method === "GET" ? ["GET", "HEAD"] : [match.method];
}
