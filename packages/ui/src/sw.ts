/**
 * App-shell service worker. The build (`insightsPwa` in `vite.config.ts`) replaces
 * the manifest literal below with the version and the files to precache.
 * It is built as its own entry and bundled to `sw.js` at the site root.
 */

import { cacheName, isShellRoute, staleCacheNames, strategyFor } from "./lib/swCache";

interface PrecacheManifest {
  version: string;
  /** Paths relative to the service worker scope. */
  urls: string[];
}

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
}

interface WorkerScope {
  registration: { scope: string };
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
}

const worker = self as unknown as WorkerScope;
const manifest = "__INSIGHTS_PRECACHE__" as unknown as PrecacheManifest;
const CACHE = cacheName(manifest.version);
const scope = worker.registration.scope;
const shellUrl = new URL("index.html", scope).href;
const precached = new Set(manifest.urls);

async function precache(): Promise<void> {
  const cache = await caches.open(CACHE);
  await cache.addAll(manifest.urls.map((path) => new Request(new URL(path, scope), { cache: "reload" })));
}

async function dropStaleCaches(): Promise<void> {
  const stale = staleCacheNames(await caches.keys(), CACHE);
  await Promise.all(stale.map((key) => caches.delete(key)));
}

async function networkFirst(request: Request): Promise<Response> {
  try {
    const response = await fetch(request);
    if (response.ok && response.headers.get("Content-Type")?.includes("text/html") && isShellRoute(request.url, scope)) {
      const cache = await caches.open(CACHE);
      await cache.put(shellUrl, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await caches.match(shellUrl);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request: Request): Promise<Response> {
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

worker.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => worker.skipWaiting()));
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(dropStaleCaches().then(() => worker.clients.claim()));
});

worker.addEventListener("fetch", (event) => {
  const { request } = event;
  const strategy = strategyFor(request, scope, precached);
  if (strategy === "network-first") event.respondWith(networkFirst(request));
  else if (strategy === "cache-first") event.respondWith(cacheFirst(request));
});
