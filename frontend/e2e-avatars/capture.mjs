// Screenshots of every route against the local stack. Usage: node e2e-avatars/capture.mjs <state.json> <out-dir>
import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';

const [stateFile, out] = process.argv.slice(2);
const S = JSON.parse(await readFile(stateFile, 'utf8'));
const APP = process.env.E2E_APP_URL || 'http://localhost:5173';
const FONTS = process.env.FONT_DIR; // optional local copy of the web font, for offline machines
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 }, tablet: { width: 834, height: 1112 } };

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const report = [];
async function context() {
  const ctx = await browser.newContext({ viewport: VIEWPORTS.desktop, serviceWorkers: 'block' });
  await ctx.route('https://fonts.googleapis.com/**', async (route) => {
    if (!FONTS || !existsSync(FONTS)) return route.abort();
    const css = await Promise.all([400, 500, 600, 700, 800].map(async (w) => {
      const b64 = (await readFile(`${FONTS}/plus-jakarta-sans-latin-${w}-normal.woff2`)).toString('base64');
      return `@font-face{font-family:'Plus Jakarta Sans';font-weight:${w};src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
    }));
    await route.fulfill({ contentType: 'text/css', body: css.join('') });
  });
  return ctx;
}
function watch(page) {
  page.on('console', (m) => m.type() === 'error' && report.push({ url: page.url(), console: m.text().slice(0, 200) }));
  page.on('response', (r) => r.status() >= 400 && report.push({ url: page.url(), status: r.status(), request: r.url().split('?')[0] }));
  page.on('pageerror', (e) => report.push({ url: page.url(), pageerror: e.message.slice(0, 200) }));
}
async function shot(page, name, sizes = ['desktop', 'mobile']) {
  for (const size of sizes) {
    await mkdir(`${out}/${size}`, { recursive: true });
    await page.setViewportSize(VIEWPORTS[size]);
    await page.waitForTimeout(700);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('main') || document.documentElement;
      return Math.max(main.scrollWidth - main.clientWidth, document.documentElement.scrollWidth - innerWidth);
    });
    if (overflow > 1) report.push({ name, size, horizontalOverflow: overflow });
    await page.screenshot({ path: `${out}/${size}/${name}.jpg`, type: 'jpeg', quality: 70 });
  }
  await page.setViewportSize(VIEWPORTS.desktop);
}

// Signed out
let ctx = await context();
let page = await ctx.newPage();
watch(page);
for (const [name, path] of [['landing', '/'], ['login', '/login'], ['signup', '/signup'], ['forgot-password', '/auth/forgot-password'], ['public-event', `/event/${S.publicToken}`]]) {
  await page.goto(APP + path, { waitUntil: 'networkidle' });
  await shot(page, name, name === 'landing' || name === 'public-event' ? ['desktop', 'mobile', 'tablet'] : undefined);
}
await page.goto(APP, { waitUntil: 'networkidle' });
// Full landing page: scroll through first so scroll-revealed sections are visible.
for (let y = 0; y < 12000; y += 500) { await page.mouse.wheel(0, 500); await page.waitForTimeout(80); }
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/desktop/landing-full.jpg`, type: 'jpeg', quality: 55, fullPage: true });
await ctx.close();

// Signed in as the admin
ctx = await context();
page = await ctx.newPage();
watch(page);
await page.goto(`${APP}/login`);
await page.getByLabel('Email').fill(S.emails.ada);
await page.getByLabel('Password', { exact: true }).fill(S.password);
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForURL(/\/(app|workspace)/);
if (page.url().includes('/workspace')) {
  await page.getByText('The Okafor Family').first().click();
  await page.waitForURL(/\/app/);
}
const go = async (path) => { await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path); await page.waitForLoadState('networkidle'); await page.waitForTimeout(600); };
const c = `/app/containers/${S.eventId}`;
const routes = [
  ['dashboard', '/app/dashboard'], ['events', '/app/containers'], ['event-detail', c], ['event-ledger', `${c}/ledger`], ['event-tasks', `${c}/tasks`],
  ['event-summary', `${c}/summary`], ['event-participants', `${c}/participants`], ['pool-cycles', `/app/containers/${S.poolId}/cycles`],
  ['members', '/app/members'], ['member-detail', `/app/members/${S.members.bola}`], ['engagement', '/app/members/engagement'], ['groups', '/app/groups'],
  ['disputes', '/app/disputes'], ['dispute-detail', `/app/disputes/${S.disputeId}`], ['activities', '/app/activities'], ['timeline', '/app/timeline'],
  ['notifications', '/app/notifications'], ['settings-profile', '/app/settings/profile'], ['settings-workspace', '/app/settings/workspace'],
  ['settings-notifications', '/app/settings/notifications'], ['workspace-select', '/workspace/select'],
];
for (const [name, path] of routes) {
  await go(path);
  await shot(page, name, ['dashboard', 'event-ledger', 'members', 'activities'].includes(name) ? ['desktop', 'mobile', 'tablet'] : undefined);
}
await go('/app/dashboard');
await page.getByRole('button', { name: /Search members and events/ }).click();
await page.waitForTimeout(400);
await page.keyboard.type('bo');
await page.waitForTimeout(900);
await shot(page, 'dialog-search');
await page.keyboard.press('Escape');
await go(`${c}/participants`);
await page.getByRole('button', { name: /^Add$/ }).first().click();
await shot(page, 'dialog-add-participants');
await page.keyboard.press('Escape');
await go('/app/dashboard');
await page.getByRole('button', { name: /^Notifications/ }).first().click();
await shot(page, 'drawer-notifications');
await ctx.close();
await browser.close();
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
console.log(`captured into ${out}; ${report.length} findings`);
