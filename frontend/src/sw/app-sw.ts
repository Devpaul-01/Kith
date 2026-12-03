/// <reference lib="webworker" />
// sw/app-sw.ts
//
// Kith app-shell service worker (built to /sw.js, scope "/"). Its job is to
// make the installed app open fast and show a proper offline screen. It is
// deliberately NOT a data cache: Kith handles personal financial data, so
// nothing user-specific is ever stored by this worker.
//
// Rules (each is covered by app-sw.test.ts):
//  * Only same-origin GET requests are ever handled. Everything else goes
//    straight to the network untouched: cross-origin (the API, Supabase,
//    fonts), anything under /v1/ or /api/, requests carrying Authorization,
//    and Range requests.
//  * Navigations: network first (4 s timeout), falling back to the cached
//    static HTML shell, then /offline.html. The shell is stored under ONE
//    fixed key, so URLs that contain secrets (invite / public tokens) are
//    never written to a cache.
//  * /assets/* (content-hashed, immutable): cache first.
//  * The entry bundle is precached per build; superseded builds' caches are
//    deleted on activate.
//  * A new worker waits for the user to accept the update (SKIP_WAITING),
//    so a deploy never swaps code under someone mid-form.
//
// Coexists with firebase-messaging-sw.js, which is registered at the FCM
// default scope (/firebase-cloud-messaging-push-scope) and owns push only.

// Makes this file a module so `self` below is a local declaration, not a clash with the DOM-free global.
export {};

declare const self: ServiceWorkerGlobalScope;
declare const __KITH_BUILD_ID__: string;
declare const __KITH_PRECACHE__: string[];

const BUILD_ID = __KITH_BUILD_ID__;
const PRECACHE = `kith-precache-${BUILD_ID}`;
const PRECACHE_PREFIX = 'kith-precache-';
const RUNTIME = 'kith-runtime';
const RUNTIME_MAX_ENTRIES = 80;
const NAVIGATION_TIMEOUT_MS = 4000;

const SHELL = '/index.html';
const OFFLINE = '/offline.html';
const PRECACHE_URLS = Array.from(new Set([SHELL, OFFLINE, ...__KITH_PRECACHE__]));
const PRECACHED = new Set(PRECACHE_URLS);

/** Same-origin paths that are API traffic, whatever the method or headers. */
const NEVER_CACHE_PREFIXES = ['/v1/', '/api/'];

self.addEventListener('install', (event) => {
  // No skipWaiting here: an update waits until the user accepts it.
  event.waitUntil(caches.open(PRECACHE).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names.filter((n) => n.startsWith(PRECACHE_PREFIX) && n !== PRECACHE).map((n) => caches.delete(n)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.headers.has('range') || request.headers.has('authorization')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE_PREFIXES.some((p) => url.pathname.startsWith(p))) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request, event));
  } else if (url.pathname.startsWith('/assets/') || PRECACHED.has(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
  // anything else: not ours, default network behaviour
});

function fetchWithTimeout(request: Request, ms: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('navigation timeout')), ms);
    fetch(request).then(
      (r) => { clearTimeout(timer); resolve(r); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

async function handleNavigation(request: Request, event: ExtendableEvent): Promise<Response> {
  try {
    const response = await fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS);
    if (response.status >= 500) throw new Error(`server error ${response.status}`);
    if (response.ok) event.waitUntil(storeShell(response.clone()));
    return response;
  } catch {
    return (await caches.match(SHELL)) ?? (await caches.match(OFFLINE)) ?? Response.error();
  }
}

/** Keep the latest static HTML shell, only if it really is the SPA shell. */
async function storeShell(response: Response): Promise<void> {
  try {
    if (!(response.headers.get('content-type') || '').includes('text/html')) return;
    const html = await response.text();
    if (!html.includes('id="root"')) return; // an error/redirect page, not the app
    const cache = await caches.open(PRECACHE);
    await cache.put(SHELL, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  } catch { /* best effort */ }
}

async function cacheFirst(request: Request): Promise<Response> {
  // ignoreVary: static hosts often send `Vary: Origin`, and module scripts
  // (<script type="module" crossorigin>) carry an Origin header that the
  // precache request did not. Cache.match would then refuse to match and the
  // app shell would fail to load offline. These files are content-hashed, so
  // there is only ever one representation per URL.
  const hit = await caches.match(request, { ignoreVary: true });
  if (hit) return hit;

  const response = await fetch(request);
  // A SPA host rewrites unknown paths to index.html with a 200. After a deploy,
  // a request for a deleted chunk would therefore "succeed" with HTML; caching
  // that under the .js URL would poison the cache until the next build.
  const isHtml = (response.headers.get('content-type') || '').includes('text/html');
  if (response.ok && response.type === 'basic' && !isHtml) {
    const copy = response.clone();
    const cache = await caches.open(RUNTIME);
    await cache.put(request, copy);
    await trim(cache);
  }
  return response;
}

async function trim(cache: Cache): Promise<void> {
  const keys = await cache.keys();
  const excess = keys.length - RUNTIME_MAX_ENTRIES;
  if (excess > 0) await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}
