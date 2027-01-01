/* Nidus service worker.
 *
 * What it caches (and nothing else):
 *   - /offline.html and the default Nidus icons, precached on install;
 *   - hashed build files under /assets/ (cache-first; the hash changes on
 *     every deploy, so a cached file is never stale);
 *   - Google Fonts CSS and font files (public, stale-while-revalidate).
 *
 * What it never caches: page HTML (server-rendered with the signed-in
 * person's data), /api/* (auth, contact), TanStack server functions, Convex
 * (another origin), PostHog, company icons and manifests, uploads, and any
 * non-GET request. Page navigations go to the network; only when the network
 * fails does it show /offline.html.
 *
 * Updates: a new worker installs in the background and waits. The page offers
 * "Reload" (posts SKIP_WAITING); otherwise it takes over on the next launch.
 * GET_VERSION (with a MessagePort) answers this worker's build VERSION.
 * Old caches are deleted on activate.
 */
const VERSION = "__NIDUS_SW_VERSION__";
const PREFIX = "nidus-";
const SHELL_CACHE = `${PREFIX}shell-${VERSION}`;
const ASSET_CACHE = `${PREFIX}assets-${VERSION}`;
const FONT_CACHE = `${PREFIX}fonts-v1`;
const OFFLINE_URL = "/offline.html";
const ASSET_CACHE_MAX_ENTRIES = 300;

const PRECACHE = [
  OFFLINE_URL,
  "/favicon.svg",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/android-chrome-192.png",
];

const STATIC_FILES = new Set([
  "/favicon.svg",
  "/favicon.ico",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/android-chrome-192.png",
  "/android-chrome-512.png",
  "/android-chrome-maskable-512.png",
  "/logo.svg",
  OFFLINE_URL,
]);

const FONT_ORIGINS = new Set(["https://fonts.googleapis.com", "https://fonts.gstatic.com"]);

/** Paths that must always go straight to the network, untouched. */
const NEVER_PREFIXES = ["/api/", "/_serverFn", "/_server", "/company-icon/", "/platform/api/", "/__"];

/**
 * Decide how to answer a request. Pure, so tests can call it.
 * @param {{ method: string, url: string, mode?: string, headers?: { get(name: string): string | null } }} request
 * @param {string} origin the worker's own origin
 * @returns {"network-only" | "navigate" | "asset" | "static" | "font"}
 */
function strategyFor(request, origin) {
  if (request.method !== "GET") return "network-only";
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return "network-only";
  }
  if (request.headers && request.headers.get("range")) return "network-only";
  if (url.origin !== origin) {
    return FONT_ORIGINS.has(url.origin) ? "font" : "network-only";
  }
  const path = url.pathname;
  if (NEVER_PREFIXES.some((prefix) => path.startsWith(prefix))) return "network-only";
  if (request.mode === "navigate") return "navigate";
  if (path.startsWith("/assets/") && url.search === "") return "asset";
  if (STATIC_FILES.has(path) && url.search === "") return "static";
  return "network-only";
}

/** True for a response that may be stored: a plain 200 that does not ask to stay out of caches. */
function cacheable(response) {
  if (!response || response.status !== 200 || response.type === "opaqueredirect") return false;
  const control = (response.headers.get("cache-control") || "").toLowerCase();
  if (control.includes("no-store") || control.includes("private")) return false;
  if (response.headers.get("set-cookie")) return false;
  return true;
}

/**
 * Cloudflare static assets answer `/offline.html` with a 307 to `/offline`
 * (html_handling). A redirected response cannot answer a navigation (Chrome
 * shows ERR_FAILED), so store a plain copy instead.
 */
async function unredirect(response) {
  if (!response || !response.redirected) return response;
  const body = await response.blob();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * A navigation the worker leaves alone (OAuth callbacks, `/api/auth/*`) must still use
 * the navigation preload: once preload is on, the browser has already sent that request,
 * and skipping `respondWith` makes it send the same URL a second time. Twice is fatal for
 * one-time URLs: the Microsoft callback's state is spent by the first request, so the
 * second (the one the person sees) ended in `state_mismatch`.
 * @param {{ request: { mode?: string }, preloadResponse?: Promise<Response | undefined> }} event
 * @param {(request: unknown) => Promise<Response>} fetchImpl
 */
async function passThrough(event, fetchImpl) {
  const preloaded = event.preloadResponse ? await event.preloadResponse : undefined;
  return preloaded || (await fetchImpl(event.request));
}

/** True when a network-only request is a navigation that preload has already sent. */
function needsPassThrough(event) {
  return Boolean(event.request && event.request.mode === "navigate" && event.preloadResponse);
}

const api = { VERSION, unredirect, passThrough, needsPassThrough, SHELL_CACHE, ASSET_CACHE, FONT_CACHE, OFFLINE_URL, PRECACHE, strategyFor, cacheable };
self.__nidusSw = api;

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let index = 0; index < keys.length - max; index += 1) {
    await cache.delete(keys[index]);
  }
}

async function cacheFirst(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request);
  if (hit) return hit;
  const response = await fetch(event.request);
  if (cacheable(response)) {
    const copy = response.clone();
    event.waitUntil(
      unredirect(copy).then((stored) => cache.put(event.request, stored)).then(() => (cacheName === ASSET_CACHE ? trim(cacheName, ASSET_CACHE_MAX_ENTRIES) : undefined)),
    );
  }
  return response;
}

async function staleWhileRevalidate(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request);
  const network = fetch(event.request)
    .then((response) => {
      if (response && (response.ok || response.type === "opaque")) {
        return cache.put(event.request, response.clone()).then(() => response);
      }
      return response;
    })
    .catch(() => hit);
  if (hit) {
    event.waitUntil(network.then(() => undefined, () => undefined));
    return hit;
  }
  return network;
}

async function navigate(event) {
  try {
    const preloaded = await event.preloadResponse;
    if (preloaded) return preloaded;
    return await fetch(event.request);
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const offline = await unredirect(await cache.match(OFFLINE_URL));
    return offline || new Response("You are offline.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}

if (typeof self.addEventListener === "function" && typeof caches !== "undefined") {
  self.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        await Promise.all(
          PRECACHE.map(async (url) => {
            const response = await fetch(new Request(url, { cache: "reload" }));
            if (!response.ok) throw new Error(`precache ${url}: ${response.status}`);
            await cache.put(url, await unredirect(response));
          }),
        );
      })(),
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        const keep = new Set([SHELL_CACHE, ASSET_CACHE, FONT_CACHE]);
        for (const name of await caches.keys()) {
          if (name.startsWith(PREFIX) && !keep.has(name)) await caches.delete(name);
        }
        if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
    // The page asks which build this worker is, so it never offers a build it already ran.
    if (event.data && event.data.type === "GET_VERSION" && event.ports && event.ports[0]) {
      event.ports[0].postMessage({ version: VERSION });
    }
  });

  self.addEventListener("fetch", (event) => {
    const strategy = strategyFor(event.request, self.location.origin);
    if (strategy === "network-only") {
      // Navigations answer with their preload so they reach the server once; the rest use the browser default.
      if (needsPassThrough(event)) event.respondWith(passThrough(event, (request) => fetch(request)));
      return;
    }
    if (strategy === "navigate") event.respondWith(navigate(event));
    else if (strategy === "asset") event.respondWith(cacheFirst(event, ASSET_CACHE));
    else if (strategy === "static") event.respondWith(cacheFirst(event, SHELL_CACHE));
    else if (strategy === "font") event.respondWith(staleWhileRevalidate(event, FONT_CACHE));
  });
}
