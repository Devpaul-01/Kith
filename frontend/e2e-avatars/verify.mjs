// End-to-end checks in a real browser against the seeded local stack: each person's row must
// load THAT person's file. Usage: node e2e-avatars/verify.mjs <state.json>
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { call, uploadAvatar } from './seed.mjs';

const S = JSON.parse(await readFile(process.argv[2], 'utf8'));
const APP = process.env.E2E_APP_URL || 'http://localhost:5173';
const fixture = (name) => readFile(new URL(`./fixtures/${name}.png`, import.meta.url));
const NAMES = { ada: 'Ada Okafor', bola: 'Bola Adeyemi', chidi: 'Chidi Nwosu', dami: 'Dami Balogun', eze: 'Eze Obi' };

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const ctx = await browser.newContext({ serviceWorkers: 'block' });
await ctx.route('https://fonts.googleapis.com/**', (r) => r.abort());
const page = await ctx.newPage();
let passed = 0;
const check = async (label, fn) => { await fn(); passed += 1; console.log(`ok  ${label}`); };

/** src of the first avatar nearest to `name`, null when it shows initials. */
async function avatarOf(name) {
  await page.locator('#root').getByText(name).first().waitFor();
  return page.evaluate((who) => {
    const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.includes(who)) continue;
      for (let el = n.parentElement; el; el = el.parentElement) {
        const box = el.querySelector('span.rounded-full.select-none');
        if (box) return box.querySelector('img')?.src ?? null;
      }
    }
    throw new Error(`no avatar near ${who}`);
  }, name);
}
async function shows(name, file) {
  const src = await avatarOf(name);
  if (!file) return assert.equal(src, null, `${name} should show initials`);
  assert.ok(src, `${name} has no picture`);
  const res = await ctx.request.get(src);
  assert.equal(res.status(), 200);
  assert.ok((await res.body()).equals(await fixture(file)), `${name} shows the wrong file`);
}
const everyone = async (photos = {}) => {
  for (const key of Object.keys(NAMES)) await shows(NAMES[key], key === 'eze' ? null : photos[key] ?? key);
};
const go = async (path) => {
  await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await page.waitForLoadState('networkidle');
};

await page.goto(`${APP}/login`);
await page.getByLabel('Email').fill(S.emails.ada);
await page.getByLabel('Password', { exact: true }).fill(S.password);
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForURL(/\/(app|workspace)/);
if (page.url().includes('/workspace')) { await page.getByText('The Okafor Family').first().click(); await page.waitForURL(/\/app/); }

const c = `/app/containers/${S.eventId}`;
await check('member list: own picture per member, initials without one', async () => { await go('/app/members'); await everyone(); });
await check('event participants', async () => { await go(`${c}/participants`); await everyone(); });
await check('event summary contributors', async () => { await go(`${c}/summary`); await everyone(); });
await check('activity actor', async () => { await go('/app/activities'); await shows('Ada Okafor', 'ada'); });
await check('public page', async () => { await page.goto(`${APP}/event/${S.publicToken}`, { waitUntil: 'networkidle' }); await everyone(); });

try {
  await check('a new upload shows after navigating, without a reload', async () => {
    await page.goto(`${APP}/app/members`, { waitUntil: 'networkidle' });
    await shows('Ada Okafor', 'ada');
    await go('/app/settings/profile');
    await page.locator('input[type=file]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: await fixture('bola2') });
    await page.getByText('Avatar updated').waitFor();
    await go('/app/members');
    await page.waitForTimeout(800);
    await everyone({ ada: 'bola2' });
  });
  await check('it persists after a refresh, in participants and activity', async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await shows('Ada Okafor', 'bola2');
    await go(`${c}/participants`); await shows('Ada Okafor', 'bola2');
    await go('/app/activities'); await shows('Ada Okafor', 'bola2');
  });
  await check('public page serves the new picture', async () => {
    await page.goto(`${APP}/event/${S.publicToken}`, { waitUntil: 'networkidle' });
    await shows('Ada Okafor', 'bola2');
  });
  await check('a picture that fails to load falls back to initials', async () => {
    await ctx.route('**/avatars/**', (r) => r.fulfill({ status: 404, body: '' }));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    assert.equal(await page.locator('[data-testid=public-contributors] img').count(), 0);
    await page.getByTestId('public-contributors').getByText('AO', { exact: true }).waitFor();
  });
} finally {
  const { access_token } = await call('/v1/auth/login', { method: 'POST', body: { email: S.emails.ada, password: S.password } });
  await uploadAvatar(access_token, 'ada');
  await browser.close();
}
console.log(`${passed} checks passed`);
