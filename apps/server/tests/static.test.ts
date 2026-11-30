import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { makeHarness } from "./harness.js";
import type { Harness } from "./harness.js";

let h: Harness;
afterEach(() => h.cleanup());

describe("SPA and static files", () => {
  it("serves index.html at / and for client-side routes with no-cache", async () => {
    h = await makeHarness({ withUi: true });
    for (const path of ["/", "/some/client/route", "/settings"]) {
      const res = await h.request(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("no-cache");
      expect(await res.text()).toContain("<div id='root'>");
    }
  });

  it("mounts /assets and /static and answers missing files with 404 JSON", async () => {
    h = await makeHarness({ withUi: true });
    const js = await h.request("/assets/app.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(js.headers.get("ETag")).not.toBeNull();
    expect((await h.request("/static/font.txt")).status).toBe(200);

    const missing = await h.request("/assets/nope.js");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "Not Found" });
    expect(await (await h.request("/static/nope.txt")).json()).toEqual({ detail: "Not Found" });
    const asset = await h.request("/logo.png");
    expect(asset.status).toBe(404);
    expect(await asset.json()).toEqual({ detail: "Not found" });
  });

  it("answers conditional requests with 304", async () => {
    h = await makeHarness({ withUi: true });
    const first = await h.request("/assets/app.js");
    const second = await h.request("/assets/app.js", { headers: { "If-None-Match": first.headers.get("ETag") ?? "" } });
    expect(second.status).toBe(304);
  });

  it("serves the favicon as x-icon without caching", async () => {
    h = await makeHarness({ withUi: true });
    const res = await h.request("/favicon.ico");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/x-icon");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("does not leave the dist directory", async () => {
    h = await makeHarness({ withUi: true });
    for (const path of ["/..%2f..%2fetc/passwd", "/assets/..%2f..%2fpackage.json", "/%2e%2e/secret"]) {
      const res = await h.request(path);
      expect([200, 404], path).toContain(res.status);
      expect(await res.text()).not.toContain("root:");
    }
    const outside = await h.request("/assets/..%2findex.html");
    expect(outside.status).toBe(404);
  });

  it("answers unknown /api paths with 404 JSON, not the SPA", async () => {
    h = await makeHarness({ withUi: true });
    for (const path of ["/api/does-not-exist", "/api", "/api/gitlab/nope"]) {
      const res = await h.request(path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ detail: "API endpoint not found" });
    }
  });

  it("serves a JSON notice at / when the build is missing", async () => {
    h = await makeHarness();
    const res = await h.request("/");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message:
        "Frontend build not found. Run 'npm run build:ui' or start Vite dev server ('npm run dev:ui').",
      api: "/api/dashboard",
    });
    const other = await h.request("/api/does-not-exist");
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ detail: "Not Found" });
  });
});

describe("compression", () => {
  async function bigDashboard(): Promise<string> {
    h = await makeHarness({ withUi: true });
    await h.syncProject();
    return JSON.stringify(await (await h.request("/api/dashboard")).json());
  }

  it("gzips large JSON like GZipMiddleware", async () => {
    const plain = await bigDashboard();
    const res = await h.request("/api/dashboard", { headers: { "Accept-Encoding": "gzip" } });
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Vary")).toContain("Accept-Encoding");
    expect(JSON.stringify(JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString()))).toBe(plain);
  });

  it("prefers brotli when accepted", async () => {
    const plain = await bigDashboard();
    const res = await h.request("/api/dashboard", { headers: { "Accept-Encoding": "gzip, br" } });
    expect(res.headers.get("Content-Encoding")).toBe("br");
    expect(JSON.stringify(JSON.parse(brotliDecompressSync(Buffer.from(await res.arrayBuffer())).toString()))).toBe(plain);
  });

  it("leaves small responses, identity requests, and event streams alone", async () => {
    h = await makeHarness({ withUi: true });
    const small = await h.request("/api/health", { headers: { "Accept-Encoding": "gzip" } });
    expect(small.headers.get("Content-Encoding")).toBeNull();
    expect((await small.json()) as unknown).toMatchObject({ status: "ok" });
    await h.syncProject();
    const identity = await h.request("/api/dashboard");
    expect(identity.headers.get("Content-Encoding")).toBeNull();
    const sse = await h.request("/api/sync/events", { headers: { "Accept-Encoding": "gzip" } });
    expect(sse.headers.get("Content-Encoding")).toBeNull();
    await sse.body?.cancel();
  });
});

describe("405 Method Not Allowed", () => {
  const body = { detail: "Method Not Allowed" };

  it("answers a wrong method on an API path with the Allow header", async () => {
    h = await makeHarness();
    const cases: [string, string, string][] = [
      ["POST", "/api/health", "GET, HEAD"],
      ["DELETE", "/api/dashboard", "GET, HEAD"],
      ["GET", "/api/admin/login", "POST"],
      ["PUT", "/api/admin/clear-cache", "POST"],
      ["POST", "/api/rules", "GET, HEAD"],
      ["PATCH", "/api/admin/rules/default", "PUT"],
      ["POST", "/api/gitlab/user", "GET, HEAD"],
      ["PUT", "/api/gitlab/projects/1/sync", "POST"],
    ];
    for (const [method, path, allow] of cases) {
      const res = await h.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get("Allow"), `${method} ${path}`).toBe(allow);
      expect(await res.json()).toEqual(body);
    }
    expect((await h.request("/api/admin/login", { method: "HEAD" })).status).toBe(405);
  });

  it("answers any non-GET to an unknown path with 405 when the UI is built", async () => {
    h = await makeHarness({ withUi: true });
    for (const [method, path] of [["POST", "/api/nope"], ["DELETE", "/whatever/else"], ["PUT", "/"]]) {
      const res = await h.request(path as string, { method });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get("Allow")).toBe("GET, HEAD");
      expect(await res.json()).toEqual(body);
    }
  });

  it("is 404 for unknown paths without a UI build", async () => {
    h = await makeHarness();
    const res = await h.request("/api/nope", { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Not Found" });
  });
});
