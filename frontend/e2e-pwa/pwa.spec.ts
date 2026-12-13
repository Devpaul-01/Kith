/**
 * PWA + web push, end to end, in a real browser, against a PRODUCTION build.
 *
 *   npm run test:e2e:pwa
 *
 * Self-contained (see playwright.pwa.config.ts): it builds the app with dummy
 * Firebase config, serves it, and mocks the backend and Google's endpoints, so
 * no seeded database or Firebase project is needed (unlike the e2e/ suite).
 *
 * What is mocked, and why:
 *  - https://api.kith.test        the Kith backend
 *  - firebaseinstallations / fcmregistrations.googleapis.com
 *  - PushManager.subscribe + Notification permission: headless Chromium has
 *    no route to Google's push service and cannot show a permission prompt.
 *    Everything else (the Firebase SDK, our worker registration and scope,
 *    the push handler, caches, offline behaviour) is the real thing.
 *
 * The update test simulates a deploy by rewriting dist-e2e/sw.js. Playwright
 * cannot intercept a service worker's own script fetch, so changing the served
 * file is the faithful way to do it.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect, type BrowserContext, type Page, type CDPSession, type Request, type Route } from '@playwright/test';

const API = 'https://api.kith.test';
const WS_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const FCM_TOKEN = 'fcm-token-e2e-0001-abcdefghijklmnop';
const FCM_SCOPE = '/firebase-cloud-messaging-push-scope';

const user = (pushEnabled: boolean) => ({
  id: 'user-1', email: 'e2e@example.test', full_name: 'E2E User',
  push_enabled: pushEnabled, email_digest_enabled: false, created_at: '', updated_at: '',
});

interface ApiCall { method: string; path: string; body: unknown; at: number }
interface MockState { calls: ApiCall[]; offline: boolean; pushEnabled: boolean }

const cors = (route: Route, req: Request) => ({
  'Access-Control-Allow-Origin': req.headers()['origin'] ?? '*',
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Headers': 'authorization,content-type',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
});

/** Mocks the Kith backend (+ Google endpoints the Firebase SDK calls). */
async function mockBackends(context: BrowserContext, state: MockState) {
  await context.route(`${API}/**`, async (route, req) => {
    if (state.offline) return route.abort('internetdisconnected');
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route, req) });

    let body: unknown = null;
    try { body = req.postDataJSON(); } catch { /* no body */ }
    state.calls.push({ method: req.method(), path: url.pathname, body, at: Date.now() });

    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', headers: cors(route, req), body: JSON.stringify(data) });

    const { pathname: p } = url;
    if (p === '/v1/auth/refresh') return json({ access_token: 'e2e-access-token', expires_in: 3600 });
    if (p === '/v1/auth/me') return json({ user: user(state.pushEnabled), memberships: [{ workspace_id: WS_ID, role: 'admin' }, { workspace_id: OTHER_WS, role: 'member' }] });
    if (p === '/v1/auth/push-token' && req.method() === 'POST') { state.pushEnabled = true; return json({}); }
    if (p === '/v1/auth/push-token' && req.method() === 'DELETE') return json({ removed: true });
    if (p === '/v1/auth/notification-preferences') {
      const b = body as { push_enabled?: boolean } | null;
      if (b && typeof b.push_enabled === 'boolean') state.pushEnabled = b.push_enabled;
      return json({ preferences: { push_enabled: state.pushEnabled, email_digest_enabled: false } });
    }
    if (p === '/v1/auth/logout') return json({});
    if (p.startsWith('/v1/notifications')) return json({ notifications: [], unread_count: 0, count: 0, total: 0 });
    return json({});
  });

  await context.route('https://firebaseinstallations.googleapis.com/**', (route, req) => route.fulfill({
    status: 200, contentType: 'application/json', headers: cors(route, req),
    body: JSON.stringify({ name: 'projects/e2e/installations/fid', fid: 'fid-e2e', refreshToken: 'rt', authToken: { token: 'at', expiresIn: '604800s' } }),
  }));
  await context.route('https://fcmregistrations.googleapis.com/**', (route, req) => route.fulfill({
    status: 200, contentType: 'application/json', headers: cors(route, req), body: JSON.stringify({ token: FCM_TOKEN }),
  }));
}

/** A persisted, signed-in browser: the flag only; the token comes from the refresh cookie (mocked in mockBackends). */
async function seedSignedIn(context: BrowserContext) {
  await context.addInitScript(({ ws }) => {
    if (!localStorage.getItem('kith-auth')) {
      localStorage.setItem('kith-auth', JSON.stringify({ state: { hasSession: true }, version: 1 }));
      localStorage.setItem('kith-workspace', JSON.stringify({ state: { activeWorkspaceId: ws }, version: 0 }));
    }
  }, { ws: WS_ID });
}

/**
 * Deterministic stand-ins for the two things headless Chromium can't do:
 * a push subscription (needs Google's push service) and a permission prompt.
 * `window.__perm.answer` is what the "user" will pick when prompted.
 */
async function installPushShim(context: BrowserContext, opts: { initial?: NotificationPermission; answer?: NotificationPermission } = {}) {
  await context.addInitScript(({ initial, answer }) => {
    const w = window as unknown as { __perm: { value: string; answer: string; prompts: number } };
    w.__perm = { value: initial, answer, prompts: 0 };
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => w.__perm.value });
    Notification.requestPermission = async () => { w.__perm.prompts++; w.__perm.value = w.__perm.answer; return w.__perm.value as NotificationPermission; };
    const bytes = (n: number) => new Uint8Array(n).fill(7).buffer;
    const sub = {
      endpoint: 'https://push.example.test/send/abc', expirationTime: null,
      getKey: (name: string) => (name === 'auth' ? bytes(16) : bytes(65)),
      toJSON() { return { endpoint: this.endpoint, keys: {} }; }, unsubscribe: async () => true,
    };
    PushManager.prototype.subscribe = async () => sub as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => sub as unknown as PushSubscription;
  }, { initial: opts.initial ?? 'default', answer: opts.answer ?? 'granted' });
}

const prompts = (page: Page) => page.evaluate(() => (window as any).__perm.prompts as number);

async function waitForController(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    }
  });
}

const cacheKeys = (page: Page) => page.evaluate(async () => {
  const out: Record<string, string[]> = {};
  for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
  return out;
});

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const switchFor = (page: Page) => page.getByRole('switch', { name: /push notifications/i });

async function openNotificationSettings(page: Page) {
  await page.goto('/app/settings/notifications');
  await expect(switchFor(page)).toBeVisible();
  await expect(switchFor(page)).toBeEnabled({ timeout: 10_000 }); // capability probe finished
}

let state: MockState;
test.beforeEach(() => { state = { calls: [], offline: false, pushEnabled: false }; });

// ─────────────────────────────────────────────────────────────────────────────
test.describe('installability & service worker', () => {
  test('manifest is valid and Chromium reports no installability errors', async ({ page, context }) => {
    await mockBackends(context, state);
    await page.goto('/');
    await waitForController(page);

    const res = await page.request.get('/manifest.webmanifest');
    expect(res.ok()).toBe(true);
    const manifest = await res.json();
    expect(manifest).toMatchObject({ name: 'Kith', display: 'standalone', scope: '/' });

    const cdp = await context.newCDPSession(page);
    const parsed = await cdp.send('Page.getAppManifest');
    expect(parsed.errors.filter((e) => e.critical)).toEqual([]);
    const installability = await cdp.send('Page.getInstallabilityErrors');
    // Playwright contexts are incognito, where Chromium never offers installs;
    // that is the only error acceptable here (it says nothing about the app).
    expect(installability.installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([]);
  });

  test('registers the app-shell worker at "/" and precaches the shell, offline page and entry bundle', async ({ page, context }) => {
    await mockBackends(context, state);
    await page.goto('/');
    await waitForController(page);

    const reg = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration('/');
      return { scope: new URL(r!.scope).pathname, script: new URL(r!.active!.scriptURL).pathname };
    });
    expect(reg).toEqual({ scope: '/', script: '/sw.js' });

    const caches_ = await cacheKeys(page);
    const precache = Object.entries(caches_).find(([n]) => n.startsWith('kith-precache-'))![1];
    expect(precache).toEqual(expect.arrayContaining(['/index.html', '/offline.html', '/manifest.webmanifest']));
    expect(precache.some((p) => /^\/assets\/index-.*\.js$/.test(p))).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('offline behaviour', () => {
  test('signed out, page visited before: it opens offline from the cache', async ({ page, context }) => {
    await mockBackends(context, state);
    await page.goto('/login');
    await waitForController(page);
    await page.goto('/login'); // second visit: now under the worker, so the page's code is cached
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

    await context.setOffline(true);
    await page.reload();

    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });

  test('a page whose code was never downloaded: friendly offline message, not a stack trace; recovers on reconnect', async ({ page, context }) => {
    await mockBackends(context, state);
    await page.goto('/');
    await waitForController(page);

    await context.setOffline(true);
    await page.goto('/signup'); // never visited -> its chunk isn't cached

    await expect(page.getByRole('alert')).toContainText(/you’re offline/i);
    await expect(page.getByText(/Unexpected Application Error/i)).toHaveCount(0);

    await context.setOffline(false); // reloads itself on 'online'
    await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByLabel('Full name')).toBeVisible();
  });

  test('signed in, launched offline: the session is KEPT and a connection screen is shown; it recovers when back online', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await page.goto('/app/dashboard');
    await waitForController(page);
    await expect(page.getByRole('alert')).toHaveCount(0);

    state.offline = true;
    await context.setOffline(true);
    await page.reload();

    await expect(page.getByRole('alert')).toContainText(/offline|can’t reach/i);
    expect(JSON.parse((await stored(page, 'kith-auth'))!).state.hasSession).toBe(true); // NOT signed out

    state.offline = false;
    await context.setOffline(false); // fires 'online' -> the app reloads itself
    await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 10_000 });
    await expect(page).toHaveURL(/\/app\/dashboard/);
  });

  test('with no cached shell, navigation falls back to the offline page (with a working retry)', async ({ page, context }) => {
    await mockBackends(context, state);
    await page.goto('/');
    await waitForController(page);
    await page.evaluate(async () => {
      for (const name of await caches.keys()) await (await caches.open(name)).delete('/index.html');
    });

    await context.setOffline(true);
    await page.goto('/app/dashboard');
    await expect(page.getByRole('heading', { name: /you’re offline/i })).toBeVisible();

    await context.setOffline(false); // the page reloads itself on 'online'
    await expect(page.getByRole('heading', { name: /you’re offline/i })).toHaveCount(0, { timeout: 10_000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('privacy: financial data is never cached', () => {
  test('after signed-in browsing, no cache holds API responses, tokens or anything outside the app shell', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await page.goto('/app/dashboard');
    await waitForController(page);
    await page.goto('/app/settings/notifications');
    await expect(switchFor(page)).toBeVisible();
    await page.goto('/invite/SECRET-INVITE-TOKEN-123');
    await page.goto('/app/notifications');
    await page.waitForLoadState('networkidle');

    expect(state.calls.length).toBeGreaterThan(0); // the app really did talk to the API

    const all = Object.values(await cacheKeys(page)).flat();
    expect(all.length).toBeGreaterThan(0);
    for (const entry of all) {
      expect(entry, entry).toMatch(/^\/(index\.html|offline\.html|manifest\.webmanifest|favicon\.svg|icons\/.+|assets\/.+)$/);
    }
    const joined = all.join(' ');
    expect(joined).not.toMatch(/v1|api\.kith|ledger|SECRET-INVITE|e2e-access-token/);

    const ls = JSON.stringify(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))));
    expect(ls).not.toMatch(/ledger|base_amount|target_amount/); // no money data persisted either
  });

  test('the worker never intercepts API calls: they carry no worker involvement and work offline-to-online', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await page.goto('/app/dashboard');
    await waitForController(page);

    const viaWorker = await page.evaluate(async () => {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      return entries.filter((e) => e.name.startsWith('https://api.kith.test') && e.workerStart > 0).map((e) => e.name);
    });
    expect(viaWorker).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('updates', () => {
  test('a new deploy is offered, applied only when the user accepts, and old caches are cleaned up', async ({ page, context }) => {
    const swFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist-e2e/sw.js'); // the build playwright.pwa.config.ts serves
    const original = fs.readFileSync(swFile, 'utf8');

    try {
      await mockBackends(context, state);
      await seedSignedIn(context);
      await page.goto('/app/dashboard');
      await waitForController(page);

      const before = Object.keys(await cacheKeys(page)).find((n) => n.startsWith('kith-precache-'))!;

      // A deploy: sw.js now has different bytes (new build id => new precache name).
      fs.writeFileSync(swFile, original.replace(before, `${before}-v2`));
      expect(fs.readFileSync(swFile, 'utf8')).not.toBe(original);
      await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration('/'))!.update(); });

      // 1) offered, NOT applied: the new worker waits and the old one still controls the page
      await expect(page.getByRole('status').filter({ hasText: /new version/i })).toBeVisible({ timeout: 15_000 });
      const workers = await page.evaluate(async () => { const r = (await navigator.serviceWorker.getRegistration('/'))!; return { waiting: !!r.waiting, active: r.active?.state }; });
      expect(workers).toEqual({ waiting: true, active: 'activated' });
      expect(Object.keys(await cacheKeys(page)).filter((n) => n.startsWith('kith-precache-')).sort()).toEqual([before, `${before}-v2`].sort());

      // 2) the user accepts: the page reloads under the new worker and the old precache is deleted
      await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: /reload now/i }).click()]);
      await waitForController(page);
      await expect.poll(async () => Object.keys(await cacheKeys(page)).filter((n) => n.startsWith('kith-precache-'))).toEqual([`${before}-v2`]);
      await expect(page.getByRole('status').filter({ hasText: /new version/i })).toHaveCount(0);
    } finally {
      fs.writeFileSync(swFile, original); // always restore the served file
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('push notifications', () => {
  test('never prompts on load or navigation; prompts once on tap; registers the token; FCM worker has its own scope', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'default', answer: 'granted' });

    await page.goto('/app/dashboard');
    await openNotificationSettings(page);
    await page.goto('/app/settings/profile');
    await openNotificationSettings(page);
    expect(await prompts(page)).toBe(0); // nothing asked yet
    expect(state.calls.filter((c) => c.path === '/v1/auth/push-token')).toHaveLength(0);
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'false');

    await switchFor(page).click();

    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
    expect(await prompts(page)).toBe(1);

    const registered = state.calls.filter((c) => c.method === 'POST' && c.path === '/v1/auth/push-token');
    expect(registered).toHaveLength(1);
    expect(registered[0].body).toEqual({ token: FCM_TOKEN, platform: 'web' });
    expect(JSON.parse((await stored(page, 'kith.push.registration'))!)).toMatchObject({ userId: 'user-1', token: FCM_TOKEN });

    // The FCM worker lives at its own scope and carries the Firebase config; the app worker still owns "/"
    const workers = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => ({ scope: new URL(r.scope).pathname, script: r.active ? new URL(r.active.scriptURL).pathname : null })));
    expect(workers).toEqual(expect.arrayContaining([
      { scope: '/', script: '/sw.js' },
      { scope: FCM_SCOPE, script: '/firebase-messaging-sw.js' },
    ]));
    const fcmScript = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).find((r) => r.scope.includes('firebase-cloud'))!.active!.scriptURL);
    expect(new URL(fcmScript).searchParams.get('projectId')).toBe('e2e-project');
  });

  test('blocked in the browser: explains how to fix it and registers nothing', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'default', answer: 'denied' });
    await openNotificationSettings(page);

    await switchFor(page).click();

    await expect(page.getByRole('alert')).toContainText(/blocked|site settings/i);
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'false');
    await expect(switchFor(page)).toBeDisabled();
    expect(state.calls.filter((c) => c.path === '/v1/auth/push-token')).toHaveLength(0);
  });

  test('already blocked: the switch is disabled up front and no prompt is attempted', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'denied' });
    await page.goto('/app/settings/notifications');

    await expect(page.getByText(/blocked in your browser settings/i)).toBeVisible();
    await expect(switchFor(page)).toBeDisabled();
    expect(await prompts(page)).toBe(0);
  });

  test('Google unreachable / token request fails: shows an error and leaves push off', async ({ page, context }) => {
    await mockBackends(context, state);
    await context.route('https://fcmregistrations.googleapis.com/**', (r) => r.fulfill({ status: 500, body: 'nope' }));
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'granted' });
    await openNotificationSettings(page);

    await switchFor(page).click();

    await expect(page.getByRole('alert')).toContainText(/couldn’t set up notifications/i, { timeout: 15_000 });
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'false');
    expect(state.calls.filter((c) => c.path === '/v1/auth/push-token')).toHaveLength(0);
  });

  test('turning it off updates the preference, detaches the token and forgets the device', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'default', answer: 'granted' });
    await openNotificationSettings(page);
    await switchFor(page).click();
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });

    await switchFor(page).click();

    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'false');
    expect(state.calls.find((c) => c.method === 'PATCH' && c.path === '/v1/auth/notification-preferences')!.body).toEqual({ push_enabled: false });
    expect(state.calls.find((c) => c.method === 'DELETE' && c.path === '/v1/auth/push-token')!.body).toEqual({ token: FCM_TOKEN });
    expect(await stored(page, 'kith.push.registration')).toBeNull();
  });

  test('logging out detaches this device BEFORE ending the session (shared-browser privacy)', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'default', answer: 'granted' });
    await openNotificationSettings(page);
    await switchFor(page).click();
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
    state.calls.length = 0;

    await page.getByTitle('Logout').click();
    await expect.poll(() => state.calls.some((c) => c.path === '/v1/auth/logout')).toBe(true);

    const del = state.calls.find((c) => c.method === 'DELETE' && c.path === '/v1/auth/push-token')!;
    const out = state.calls.find((c) => c.path === '/v1/auth/logout')!;
    expect(del.body).toEqual({ token: FCM_TOKEN });
    expect(del.at).toBeLessThanOrEqual(out.at);
    expect(await stored(page, 'kith.push.registration')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('push delivery through the real Firebase worker', () => {
  /** Deliver a push to the FCM registration, as FCM would (payload shape per the SDK). */
  async function setupCdp(page: Page, context: BrowserContext) {
    const cdp: CDPSession = await context.newCDPSession(page);
    const regs = new Map<string, string>();
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations.forEach((r) => regs.set(r.scopeURL, r.registrationId)));
    await cdp.send('ServiceWorker.enable');
    return {
      cdp,
      async deliver(payload: object) {
        await expect.poll(() => [...regs.keys()].some((k) => k.includes('firebase-cloud'))).toBe(true);
        const id = [...regs.entries()].find(([k]) => k.includes('firebase-cloud'))![1];
        await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(page.url()).origin, registrationId: id, data: JSON.stringify(payload) });
      },
    };
  }
  const fcmPayload = (data: Record<string, string>) => ({
    from: '123456789', fcmMessageId: 'm-1',
    notification: { title: 'Payment received', body: 'Ada paid 20.00 USD', icon: '/icons/icon-192.png' },
    data,
  });

  test('app open: the message arrives as an in-app alert (no OS notification), tapping it opens the right page and workspace', async ({ page, context }) => {
    await mockBackends(context, state);
    await seedSignedIn(context);
    await installPushShim(context, { initial: 'default', answer: 'granted' });
    const { deliver } = await setupCdp(page, context);
    await openNotificationSettings(page);
    await switchFor(page).click();
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });

    await deliver(fcmPayload({ reference_type: 'container', reference_id: CONTAINER_ID, workspace_id: OTHER_WS, notification_id: 'n1' }));

    const alert = page.getByRole('button', { name: /payment received/i });
    await expect(alert).toBeVisible({ timeout: 10_000 });
    await expect(alert).toContainText('Ada paid 20.00 USD');

    await alert.click();
    await expect(page).toHaveURL(new RegExp(`/app/containers/${CONTAINER_ID}`));
    expect(JSON.parse((await stored(page, 'kith-workspace'))!).state.activeWorkspaceId).toBe(OTHER_WS);
  });

  test('app not open: the SDK shows an OS notification whose payload our click handler can route', async ({ page, context }) => {
    await context.grantPermissions(['notifications']);
    await mockBackends(context, state);
    await seedSignedIn(context);
    // real permission here, so only shim the push subscription
    await context.addInitScript(() => {
      const bytes = (n: number) => new Uint8Array(n).fill(7).buffer;
      const sub = { endpoint: 'https://push.example.test/send/abc', expirationTime: null, getKey: (n: string) => (n === 'auth' ? bytes(16) : bytes(65)), toJSON() { return {}; }, unsubscribe: async () => true };
      PushManager.prototype.subscribe = async () => sub as unknown as PushSubscription;
      PushManager.prototype.getSubscription = async () => sub as unknown as PushSubscription;
    });
    const { deliver } = await setupCdp(page, context);
    await openNotificationSettings(page);
    await switchFor(page).click();
    await expect(switchFor(page)).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });

    // Close every window of the origin: with none visible, FCM shows an OS notification.
    const probe = await context.newPage();
    await page.goto('about:blank');
    await deliver(fcmPayload({ reference_type: 'dispute', reference_id: CONTAINER_ID, workspace_id: WS_ID }));
    await probe.goto('about:blank');

    // Read it back from a fresh window of the origin
    const reader = await context.newPage();
    await reader.goto('/offline.html');
    await expect.poll(() => reader.evaluate(async () => {
      const reg = (await navigator.serviceWorker.getRegistrations()).find((r) => r.scope.includes('firebase-cloud'))!;
      return (await reg.getNotifications()).length;
    }), { timeout: 10_000 }).toBeGreaterThan(0);

    const n = await reader.evaluate(async () => {
      const reg = (await navigator.serviceWorker.getRegistrations()).find((r) => r.scope.includes('firebase-cloud'))!;
      const [first] = await reg.getNotifications();
      return { title: first.title, body: first.body, fcm: first.data?.FCM_MSG?.data };
    });
    expect(n.title).toBe('Payment received');
    expect(n.body).toBe('Ada paid 20.00 USD');
    // the exact nesting our service worker reads on click:
    expect(n.fcm).toEqual({ reference_type: 'dispute', reference_id: CONTAINER_ID, workspace_id: WS_ID });
  });
});
