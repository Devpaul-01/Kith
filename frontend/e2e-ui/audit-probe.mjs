// UI audit probe: states the route capture does not reach, plus axe, overflow and focus checks.
// Usage: node e2e-ui/audit-probe.mjs <state.json> <out-dir>   (AXE_PATH, FONT_DIR, PLAYWRIGHT_CHROMIUM_PATH optional)
import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { call } from '../e2e-avatars/seed.mjs';

const [stateFile, out] = process.argv.slice(2);
const S = JSON.parse(await readFile(stateFile, 'utf8'));
const APP = process.env.E2E_APP_URL || 'http://localhost:5173';
const { AXE_PATH, FONT_DIR } = process.env;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const result = { axe: {}, overflow: [], smallTargets: {}, unlabelled: {}, focus: {}, skipped: [] };

async function open(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  await ctx.route('https://fonts.googleapis.com/**', async (route) => {
    if (!FONT_DIR) return route.abort();
    const css = await Promise.all([400, 500, 600, 700, 800].map(async (w) => `@font-face{font-family:'Plus Jakarta Sans';font-weight:${w};src:url(data:font/woff2;base64,${(await readFile(`${FONT_DIR}/plus-jakarta-sans-latin-${w}-normal.woff2`)).toString('base64')}) format('woff2')}`));
    await route.fulfill({ contentType: 'text/css', body: css.join('') });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  return { ctx, page };
}
const settle = (page) => page.waitForTimeout(900);
const shot = (page, name) => page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 65 });
async function go(page, path) {
  await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await page.waitForLoadState('networkidle'); await settle(page);
}
async function login(page, email) {
  await page.goto(`${APP}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(S.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(app|workspace)/);
  await page.waitForLoadState('networkidle');
  const card = page.getByText('The Okafor Family').first();
  if (page.url().includes('/workspace/select') && await card.count()) { await card.click(); await page.waitForURL(/\/app/); }
}
async function check(page, name) {
  if (AXE_PATH) {
    await page.addScriptTag({ path: AXE_PATH });
    const v = await page.evaluate(async () => (await window.axe.run()).violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length, sample: x.nodes[0].target.join(' ') })));
    result.axe[name] = v;
  }
  const info = await page.evaluate(() => {
    const els = [...document.querySelectorAll('button,a[href],input,select,textarea')].filter((e) => e.getClientRects().length);
    const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.labels?.[0]?.innerText || e.getAttribute('title') || e.getAttribute('placeholder') || '').trim();
    return {
      small: els.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 32 || r.height < 32; }).length,
      total: els.length,
      unlabelled: els.filter((e) => !label(e)).length,
      overflow: document.documentElement.scrollWidth - innerWidth,
      clippedTabs: [...document.querySelectorAll('[role=tablist], nav')].filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.innerText.replace(/\s+/g, ' ')),
    };
  });
  result.smallTargets[name] = `${info.small}/${info.total}`;
  result.unlabelled[name] = info.unlabelled;
  if (info.overflow > 1 || info.clippedTabs.length) result.overflow.push({ name, px: info.overflow, clipped: info.clippedTabs });
}
async function attempt(name, fn) { try { await fn(); } catch (e) { result.skipped.push({ name, why: e.message.split('\n')[0] }); } }

const c = `/app/containers/${S.eventId}`;
const routes = [['dashboard', '/app/dashboard'], ['events', '/app/containers'], ['event', c], ['ledger', `${c}/ledger`], ['tasks', `${c}/tasks`], ['participants', `${c}/participants`], ['summary', `${c}/summary`], ['cycles', `/app/containers/${S.poolId}/cycles`], ['members', '/app/members'], ['member', `/app/members/${S.members.bola}`], ['engagement', '/app/members/engagement'], ['groups', '/app/groups'], ['disputes', '/app/disputes'], ['dispute', `/app/disputes/${S.disputeId}`], ['activities', '/app/activities'], ['timeline', '/app/timeline'], ['notifications', '/app/notifications'], ['profile', '/app/settings/profile'], ['workspace-settings', '/app/settings/workspace'], ['notification-settings', '/app/settings/notifications']];

// 1. Accessibility and layout checks, desktop then 360px
for (const [size, vp] of [['desktop', { width: 1440, height: 900 }], ['360', { width: 360, height: 740 }]]) {
  const { ctx, page } = await open(vp);
  for (const [n, p] of [['landing', '/'], ['login', '/login'], ['signup', '/signup'], ['public-event', `/event/${S.publicToken}`]]) {
    await page.goto(APP + p, { waitUntil: 'networkidle' }); await settle(page); await check(page, `${size}:${n}`);
    if (size === '360') await shot(page, `360-${n}`);
  }
  await login(page, S.emails.ada);
  for (const [n, p] of routes) { await go(page, p); await check(page, `${size}:${n}`); if (size === '360') await shot(page, `360-${n}`); }
  await ctx.close();
}

// 2. Dialogs, menus, validation, keyboard focus
{
  const { ctx, page } = await open();
  await login(page, S.emails.ada);
  const dialogs = [
    ['new-event', '/app/containers', /^New$/], ['invite', '/app/members', /^Invite$/], ['add-member', '/app/members', /^Add Member$/],
    ['ledger-add', `${c}/ledger`, /^Add$/], ['task-add', `${c}/tasks`, /^Add Task$/], ['task-bulk', `${c}/tasks`, /^Bulk Add$/],
    ['create-group', '/app/groups', /^Create Group$/], ['milestone', '/app/timeline', /^Add Milestone$/], ['workspace-switcher', '/app/dashboard', /The Okafor Family/],
  ];
  for (const [n, p, button] of dialogs) {
    await attempt(n, async () => {
      await go(page, p);
      await page.getByRole('main').or(page.locator('header')).getByRole('button', { name: button }).first().click();
      await settle(page); await shot(page, `dialog-${n}`); await check(page, `dialog:${n}`);
      const submit = page.getByRole('dialog').getByRole('button', { name: /create|save|add|invite|record|submit|generate/i }).last();
      if (await submit.count() && await submit.isEnabled() && n !== 'invite') { await submit.click(); await settle(page); await shot(page, `invalid-${n}`); }
      await page.keyboard.press('Escape'); await page.waitForTimeout(400);
      result.focus[`${n}:open-after-escape`] = await page.getByRole('dialog').count();
    });
    await page.goto(`${APP}/app/dashboard`, { waitUntil: 'networkidle' });
  }
  await attempt('tab-order', async () => {
    await go(page, '/app/dashboard');
    const seen = [];
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
      seen.push(await page.evaluate(() => { const e = document.activeElement; const s = getComputedStyle(e); return { el: `${e.tagName} ${(e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 30)}`, ring: s.outlineStyle !== 'none' || s.boxShadow !== 'none' }; }));
    }
    result.focus.dashboardTabOrder = seen;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await attempt('mobile-menu', async () => { await go(page, '/app/dashboard'); await page.locator('header button').first().click(); await settle(page); await shot(page, 'mobile-menu'); await check(page, 'dialog:mobile-menu'); });
  await ctx.close();
}

// 3. Loading and error states
{
  const { ctx, page } = await open();
  await login(page, S.emails.ada);
  for (const [n, p] of [['dashboard', '/app/dashboard'], ['members', '/app/members'], ['ledger', `${c}/ledger`]]) {
    await attempt(`loading-${n}`, async () => {
      await page.route('**:3000/v1/**', async (r) => { await new Promise((ok) => setTimeout(ok, 3000)); await r.continue().catch(() => {}); });
      await go(page, '/app/notifications'); await page.evaluate((x) => { history.pushState({}, '', x); dispatchEvent(new PopStateEvent('popstate')); }, p);
      await page.waitForTimeout(400); await shot(page, `loading-${n}`); await page.unroute('**:3000/v1/**');
    });
    await attempt(`error-${n}`, async () => {
      await page.route('**:3000/v1/workspaces/*/**', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"boom"}}' }));
      await page.reload(); await page.waitForTimeout(5000); await shot(page, `error-${n}`); await page.unroute('**:3000/v1/workspaces/*/**');
    });
  }
  await ctx.close();
}

// 4. A brand-new family: onboarding and empty states
{
  const { ctx, page } = await open();
  const email = `new.${Date.now()}@example.com`;
  const s = await call('/v1/auth/signup', { method: 'POST', body: { email, password: S.password, full_name: 'New Person', country_of_residence: 'NG' } });
  await login(page, email); await settle(page); await shot(page, 'empty-workspace-select');
  await attempt('create-workspace-page', async () => { await go(page, '/workspace/create'); await shot(page, 'onboarding-create-workspace'); });
  await call('/v1/workspaces', { token: s.access_token, method: 'POST', body: { name: 'Empty Family', base_currency: 'NGN', timezone: 'Africa/Lagos' } });
  await page.goto(`${APP}/workspace/select`, { waitUntil: 'networkidle' });
  await page.getByText('Empty Family').first().click(); await page.waitForURL(/\/app/);
  for (const [n, p] of [['dashboard', '/app/dashboard'], ['events', '/app/containers'], ['groups', '/app/groups'], ['disputes', '/app/disputes'], ['timeline', '/app/timeline'], ['notifications', '/app/notifications']]) { await go(page, p); await shot(page, `empty-${n}`); }
  await ctx.close();
}

// 5. Signed-out edge pages
{
  const { ctx, page } = await open({ width: 390, height: 844 });
  for (const [n, p] of [['bad-public-link', '/event/nope'], ['bad-invite', '/invite/nope'], ['verify-email', '/signup/verify-email'], ['reset-password', '/auth/reset-password'], ['unknown-route', '/no-such-page']]) { await page.goto(APP + p, { waitUntil: 'networkidle' }); await settle(page); await shot(page, `edge-${n}`); }
  await ctx.close();
}
await browser.close();
await writeFile(`${out}/probe.json`, JSON.stringify(result, null, 2));
console.log('done');
