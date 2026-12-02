import { describe, expect, it } from "vitest";

import { CACHE_PREFIX, cacheName, isShellRoute, staleCacheNames, strategyFor } from "../swCache";

const SCOPE = "https://insights.example.com/";
const PRECACHED = new Set(["index.html", "manifest.webmanifest", "favicon.ico"]);

function strategy(url: string, init: { method?: string; mode?: string } = {}) {
  return strategyFor({ method: "GET", mode: "cors", ...init, url }, SCOPE, PRECACHED);
}

describe("cacheName and staleCacheNames", () => {
  it("prefixes the build version", () => {
    expect(cacheName("abc123")).toBe(`${CACHE_PREFIX}abc123`);
  });

  it("lists only this app's caches from other builds", () => {
    const keys = [cacheName("old"), cacheName("new"), "workbox-precache-v2", "other-app"];
    expect(staleCacheNames(keys, cacheName("new"))).toEqual([cacheName("old")]);
  });

  it("lists nothing when only the current cache exists", () => {
    expect(staleCacheNames([cacheName("new")], cacheName("new"))).toEqual([]);
  });
});

describe("strategyFor", () => {
  it("never handles /api/ requests, including navigations", () => {
    expect(strategy("https://insights.example.com/api/dashboard")).toBe("bypass");
    expect(strategy("https://insights.example.com/api/sync/events")).toBe("bypass");
    expect(strategy("https://insights.example.com/api/rules", { mode: "navigate" })).toBe("bypass");
    expect(strategy("https://insights.example.com/api")).toBe("bypass");
  });

  it("answers navigations network-first", () => {
    expect(strategy("https://insights.example.com/", { mode: "navigate" })).toBe("network-first");
    expect(strategy("https://insights.example.com/?view=issues&f_stage=review", { mode: "navigate" })).toBe(
      "network-first",
    );
  });

  it("serves hashed assets, static files and precached files cache-first", () => {
    expect(strategy("https://insights.example.com/assets/index-CgZaeMDI.js")).toBe("cache-first");
    expect(strategy("https://insights.example.com/static/logo.svg?v=3")).toBe("cache-first");
    expect(strategy("https://insights.example.com/manifest.webmanifest")).toBe("cache-first");
  });

  it("leaves other requests, other methods, other origins and sw.js alone", () => {
    expect(strategy("https://insights.example.com/demo-data/dashboard.json")).toBe("bypass");
    expect(strategy("https://insights.example.com/assets/x.js", { method: "POST" })).toBe("bypass");
    expect(strategy("https://cdn.example.net/assets/x.js")).toBe("bypass");
    expect(strategy("https://insights.example.com/sw.js")).toBe("bypass");
  });

  it("respects a scope below the origin root", () => {
    const scoped = (url: string, mode = "cors") =>
      strategyFor({ method: "GET", mode, url }, "https://example.com/insights/", PRECACHED);
    expect(scoped("https://example.com/insights/api/dashboard")).toBe("bypass");
    expect(scoped("https://example.com/insights/assets/a.js")).toBe("cache-first");
    expect(scoped("https://example.com/other/assets/a.js")).toBe("bypass");
    expect(scoped("https://example.com/insights/", "navigate")).toBe("network-first");
  });
});

describe("isShellRoute", () => {
  it("accepts the SPA routes", () => {
    expect(isShellRoute("https://insights.example.com/", SCOPE)).toBe(true);
    expect(isShellRoute("https://insights.example.com/?view=issues&f_stage=review", SCOPE)).toBe(true);
    expect(isShellRoute("https://insights.example.com/index.html", SCOPE)).toBe(true);
    expect(isShellRoute("https://example.com/insights/", "https://example.com/insights/")).toBe(true);
  });

  it("rejects the server's own pages, which are not the app shell", () => {
    for (const path of ["docs", "docs/oauth2-redirect", "redoc", "openapi.json", "api/rules", "api"]) {
      expect(isShellRoute(`https://insights.example.com/${path}`, SCOPE)).toBe(false);
    }
    expect(isShellRoute("https://example.com/insights/docs", "https://example.com/insights/")).toBe(false);
  });
});
