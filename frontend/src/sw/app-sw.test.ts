// Runs the real worker source against a fake ServiceWorkerGlobalScope and an
// in-memory CacheStorage. Most of these tests exist to prove what the worker
// must NEVER cache or intercept: Kith handles personal financial data.
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

const ORIGIN = 'https://app.kith.test';
const PRECACHE_LIST = ['/assets/index-abc.js', '/assets/index-abc.css', '/manifest.webmanifest'];

type Listener = (e: any) => void;
let listeners: Record<string, Listener[]>;
let fakeSelf: any;
let netFetch: Mock<any[], any>;

const keyOf = (r: any) => { const u = new URL(typeof r === 'string' ? r : r.url, ORIGIN); return u.pathname + u.search; };

class FakeCache {
  store = new Map<string, Response>();
  // Like the real Cache.match, refuses a stored `Vary: Origin` response when the request carries an
  // Origin header (module scripts do) unless ignoreVary is set.
  async match(r: any, opts?: { ignoreVary?: boolean }) {
    const res = this.store.get(keyOf(r));
    if (res && !opts?.ignoreVary && /origin/i.test(res.headers.get('vary') || '') && typeof r !== 'string' && r.headers?.has?.('origin')) return undefined;
    return res?.clone();
  }
  async put(r: any, res: Response) { this.store.set(keyOf(r), res); }
  async addAll(urls: string[]) { for (const u of urls) { const res = await netFetch(new Request(ORIGIN + u)); if (!res.ok) throw new Error('addAll failed ' + u); this.store.set(keyOf(u), res); } }
  async keys() { return [...this.store.keys()].map((k) => ({ url: ORIGIN + k })); }
  async delete(r: any) { return this.store.delete(keyOf(r)); }
}
let cacheMap: Map<string, FakeCache>;
const fakeCaches = {
  open: async (n: string) => { if (!cacheMap.has(n)) cacheMap.set(n, new FakeCache()); return cacheMap.get(n)!; },
  keys: async () => [...cacheMap.keys()],
  delete: async (n: string) => cacheMap.delete(n),
  match: async (r: any, opts?: { ignoreVary?: boolean }) => { for (const c of cacheMap.values()) { const m = await c.match(r, opts); if (m) return m; } return undefined; },
};
const allCachedKeys = () => [...cacheMap.values()].flatMap((c) => [...c.store.keys()]);

const html = (body = '<div id="root"></div>') => new Response(`<!doctype html><html><body>${body}</body></html>`, { headers: { 'Content-Type': 'text/html' } });

// jsdom's Headers silently drops some request headers (e.g. Range); real browsers
// expose them, so use a minimal stand-in that keeps whatever the test sets.
const headerBag = (h: Record<string, string> = {}) => {
  const m = new Map(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  return { has: (n: string) => m.has(n.toLowerCase()), get: (n: string) => m.get(n.toLowerCase()) ?? null };
};
/** A same-origin fetch() result: real ones have type "basic"; `new Response()` is "default". */
const basic = (body: string, init: ResponseInit = { status: 200 }) => {
  const r = new Response(body, init);
  Object.defineProperty(r, 'type', { value: 'basic' });
  return r;
};

function req(path: string, init: { method?: string; mode?: string; headers?: Record<string, string>; origin?: string } = {}) {
  return { url: (init.origin ?? ORIGIN) + path, method: init.method ?? 'GET', mode: init.mode ?? 'no-cors', headers: headerBag(init.headers) };
}

/** Dispatches a fetch event; returns whether the worker took it, and its response. */
async function doFetch(request: ReturnType<typeof req>) {
  let responded: Promise<Response> | undefined;
  const waits: Promise<unknown>[] = [];
  const event = { request, respondWith: (p: Promise<Response>) => { responded = Promise.resolve(p); }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } };
  listeners.fetch.forEach((l) => l(event));
  const response = responded ? await responded : undefined;
  await Promise.all(waits);
  return { handled: !!responded, response };
}
const navigate = (path = '/app/dashboard') => doFetch(req(path, { mode: 'navigate' }));

async function dispatchLifecycle(type: 'install' | 'activate') {
  const waits: Promise<unknown>[] = [];
  listeners[type].forEach((l) => l({ waitUntil: (p: Promise<unknown>) => waits.push(p) }));
  await Promise.all(waits);
}

async function loadWorker() {
  listeners = {};
  cacheMap = new Map();
  fakeSelf = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (t: string, fn: Listener) => { (listeners[t] ||= []).push(fn); },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
  };
  vi.stubGlobal('self', fakeSelf);
  vi.stubGlobal('caches', fakeCaches);
  vi.stubGlobal('fetch', netFetch);
  vi.stubGlobal('__KITH_BUILD_ID__', 'build1');
  vi.stubGlobal('__KITH_PRECACHE__', PRECACHE_LIST);
  vi.resetModules();
  await import('./app-sw');
}

beforeEach(async () => {
  netFetch = vi.fn(async () => html());
  await loadWorker();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('app-sw — what it must never touch', () => {
  it('ignores non-GET requests, even same-origin', async () => {
    expect((await doFetch(req('/assets/x.js', { method: 'POST' }))).handled).toBe(false);
    expect((await doFetch(req('/app/dashboard', { method: 'PUT', mode: 'navigate' }))).handled).toBe(false);
  });

  it('ignores every cross-origin request (the API, Supabase, fonts)', async () => {
    for (const origin of ['https://api.kith.test', 'https://abc.supabase.co', 'https://fonts.googleapis.com']) {
      expect((await doFetch(req('/v1/ledger/summary', { origin }))).handled).toBe(false);
      expect((await doFetch(req('/assets/x.js', { origin }))).handled).toBe(false);
    }
  });

  it('ignores same-origin API paths (/v1/*, /api/*) even if the app is ever proxied on this origin', async () => {
    expect((await doFetch(req('/v1/containers/123/summary'))).handled).toBe(false);
    expect((await doFetch(req('/api/anything'))).handled).toBe(false);
    expect((await doFetch(req('/v1/auth/me', { mode: 'navigate' }))).handled).toBe(false);
  });

  it('ignores requests carrying Authorization, even for a cacheable-looking path', async () => {
    expect((await doFetch(req('/assets/x.js', { headers: { authorization: 'Bearer secret' } }))).handled).toBe(false);
  });

  it('ignores Range requests (partial content must not be cached as whole)', async () => {
    expect((await doFetch(req('/assets/video.mp4', { headers: { range: 'bytes=0-1' } }))).handled).toBe(false);
  });

  it('ignores unrelated same-origin paths', async () => {
    expect((await doFetch(req('/robots.txt'))).handled).toBe(false);
  });

  it('after a realistic mix of traffic, only app-shell files are ever in any cache', async () => {
    await dispatchLifecycle('install');
    netFetch.mockImplementation(async (r: any) => (/\/assets\//.test(r.url) ? basic('js') : html()));
    await navigate('/invite/SECRET-INVITE-TOKEN');
    await navigate('/event/PUBLIC-TOKEN');
    await doFetch(req('/assets/lazy-page.js'));
    await doFetch(req('/v1/ledger/summary', { origin: 'https://api.kith.test' }));
    await doFetch(req('/v1/ledger/summary'));
    await doFetch(req('/assets/x.js', { headers: { authorization: 'Bearer secret' } }));

    const keys = allCachedKeys();
    expect(keys.every((k) => k === '/index.html' || k === '/offline.html' || PRECACHE_LIST.includes(k) || k === '/assets/lazy-page.js')).toBe(true);
    expect(keys.join(' ')).not.toMatch(/SECRET|PUBLIC-TOKEN|v1|ledger/);
  });
});

describe('app-sw — navigation', () => {
  it('online: returns the network response and refreshes the stored shell', async () => {
    const { handled, response } = await navigate('/app/containers/abc');
    expect(handled).toBe(true);
    expect(response!.status).toBe(200);
    expect(await (await fakeCaches.match('/index.html'))!.text()).toContain('id="root"');
  });

  it('stores the shell under ONE fixed key, never under the page URL (invite/public tokens stay out of caches)', async () => {
    await navigate('/invite/SECRET-INVITE-TOKEN');
    expect(allCachedKeys()).toEqual(['/index.html']);
  });

  it('does not store non-HTML or non-app HTML as the shell', async () => {
    netFetch.mockResolvedValueOnce(new Response('{"a":1}', { headers: { 'Content-Type': 'application/json' } }));
    await navigate();
    netFetch.mockResolvedValueOnce(html('<h1>Bad gateway page</h1>'));
    await navigate();
    expect(allCachedKeys()).toEqual([]);
  });

  it('does not store error responses', async () => {
    netFetch.mockResolvedValueOnce(new Response(html().body, { status: 404, headers: { 'Content-Type': 'text/html' } }));
    await navigate();
    expect(allCachedKeys()).toEqual([]);
  });

  it('offline: serves the cached shell so the app can open', async () => {
    await navigate(); // populate
    netFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const { response } = await navigate('/app/dashboard');
    expect(await response!.text()).toContain('id="root"');
  });

  it('offline with no cached shell yet: serves the precached offline page', async () => {
    await dispatchLifecycle('install');
    cacheMap.get('kith-precache-build1')!.store.delete('/index.html');
    netFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    netFetch.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    cacheMap.get('kith-precache-build1')!.store.set('/offline.html', new Response('<h1>You’re offline</h1>'));

    const { response } = await navigate();
    expect(await response!.text()).toContain('offline');
  });

  it('offline with nothing cached: a network error, not a hang or crash', async () => {
    netFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const { response } = await navigate();
    expect(response!.type).toBe('error');
  });

  it('a 5xx from the server falls back to the cached shell instead of showing an error page', async () => {
    await navigate();
    netFetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    const { response } = await navigate();
    expect(response!.status).toBe(200);
    expect(await response!.text()).toContain('id="root"');
  });

  it('a hanging network falls back after the 4 s timeout', async () => {
    await navigate();
    vi.useFakeTimers();
    netFetch.mockReturnValue(new Promise(() => {}));
    const pending = navigate();
    await vi.advanceTimersByTimeAsync(4001);
    const { response } = await pending;
    expect(await response!.text()).toContain('id="root"');
  });
});

describe('app-sw — static assets', () => {
  it('/assets/*: network once, then served from cache', async () => {
    netFetch.mockImplementation(async () => basic('console.log(1)'));
    const first = await doFetch(req('/assets/page-123.js'));
    expect(await first.response!.text()).toBe('console.log(1)');
    expect(netFetch).toHaveBeenCalledTimes(1);

    const second = await doFetch(req('/assets/page-123.js'));
    expect(await second.response!.text()).toBe('console.log(1)');
    expect(netFetch).toHaveBeenCalledTimes(1); // from cache
  });

  it('does not cache failed asset responses', async () => {
    netFetch.mockImplementation(async () => basic('nope', { status: 404 }));
    await doFetch(req('/assets/missing.js'));
    expect(allCachedKeys()).toEqual([]);
  });

  it('never caches an HTML response served for an /assets/ URL (SPA rewrite of a deleted chunk after a deploy)', async () => {
    // Vercel-style catch-all rewrite: a missing /assets/Old-abc.js comes back as index.html with 200.
    netFetch.mockImplementation(async () => basic('<!doctype html><div id="root"></div>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    await doFetch(req('/assets/Old-abc.js'));
    expect(allCachedKeys()).toEqual([]);
  });

  it('bounds the runtime cache at 80 entries (oldest evicted)', async () => {
    netFetch.mockImplementation(async () => basic('x'));
    for (let i = 0; i < 85; i++) await doFetch(req(`/assets/chunk-${i}.js`));
    const runtime = [...cacheMap.get('kith-runtime')!.store.keys()];
    expect(runtime).toHaveLength(80);
    expect(runtime).not.toContain('/assets/chunk-0.js');
    expect(runtime).toContain('/assets/chunk-84.js');
  });

  it('REGRESSION: serves a precached asset even when the host sends `Vary: Origin` and the request carries Origin (module scripts)', async () => {
    // Real bug found by the browser e2e: Cache.match refused the precached copy, so the shell failed to load offline.
    netFetch.mockImplementation(async () => basic('export{}', { status: 200, headers: { Vary: 'Origin', 'Content-Type': 'text/javascript' } }));
    await dispatchLifecycle('install');
    netFetch.mockClear();

    const { response } = await doFetch(req('/assets/index-abc.js', { headers: { origin: ORIGIN } }));

    expect(await response!.text()).toBe('export{}');
    expect(netFetch).not.toHaveBeenCalled(); // served from the precache, not the (offline) network
  });

  it('serves precached files (manifest) from cache', async () => {
    await dispatchLifecycle('install');
    netFetch.mockClear();
    const { handled } = await doFetch(req('/manifest.webmanifest'));
    expect(handled).toBe(true);
    expect(netFetch).not.toHaveBeenCalled();
  });
});

describe('app-sw — lifecycle & updates', () => {
  it('install precaches the shell, offline page and build files', async () => {
    await dispatchLifecycle('install');
    expect([...cacheMap.get('kith-precache-build1')!.store.keys()].sort())
      .toEqual(['/assets/index-abc.css', '/assets/index-abc.js', '/index.html', '/manifest.webmanifest', '/offline.html']);
  });

  it('install does NOT skip waiting: an update waits for the user', async () => {
    await dispatchLifecycle('install');
    expect(fakeSelf.skipWaiting).not.toHaveBeenCalled();
  });

  it('a failed precache fetch fails the install (so a broken build never activates)', async () => {
    netFetch.mockResolvedValue(new Response('no', { status: 500 }));
    await expect(dispatchLifecycle('install')).rejects.toThrow();
  });

  it('SKIP_WAITING from the page activates the waiting worker; other messages are ignored', async () => {
    listeners.message.forEach((l) => l({ data: { type: 'OTHER' } }));
    listeners.message.forEach((l) => l({ data: null }));
    expect(fakeSelf.skipWaiting).not.toHaveBeenCalled();
    listeners.message.forEach((l) => l({ data: { type: 'SKIP_WAITING' } }));
    expect(fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('activate deletes superseded builds\' precaches but keeps the current one and the runtime cache; then claims clients', async () => {
    cacheMap.set('kith-precache-old1', new FakeCache());
    cacheMap.set('kith-precache-build1', new FakeCache());
    cacheMap.set('kith-runtime', new FakeCache());
    cacheMap.set('unrelated-cache', new FakeCache());

    await dispatchLifecycle('activate');

    expect([...cacheMap.keys()].sort()).toEqual(['kith-precache-build1', 'kith-runtime', 'unrelated-cache']);
    expect(fakeSelf.clients.claim).toHaveBeenCalled();
  });
});
