// Exploratory crawl: real UI signup/onboarding for a brand-new user, then every
// app screen for a seeded admin + member (desktop and mobile). Screens are
// saved under audit-evidence/explore/ for review; curated ones become evidence.
const { chromium, devices } = require('/home/claude/Kith/frontend/node_modules/playwright');
const fs = require('fs');
const EXE = '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const OUT = '/home/claude/Kith/audit-evidence/explore';
const BASE = 'http://localhost:5173';
const [adminEmail, memberEmail, workspaceId, containerId] = process.argv.slice(2);

async function apiLogin(email) {
  const r = await fetch('http://localhost:3000/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.66.${Math.floor(Math.random()*250)}.${Math.floor(Math.random()*250)}` }, body: JSON.stringify({ email, password: 'AuditPass123' }) });
  return (await r.json()).data.access_token;
}
async function ctxFor(browser, token, opts = {}) {
  const ctx = await browser.newContext({ ...opts });
  await ctx.addInitScript(([t, w]) => {
    if (!localStorage.getItem('kith-auth')) localStorage.setItem('kith-auth', JSON.stringify({ state: { session: { access_token: t, expires_in: 3600 } }, version: 0 }));
    if (!localStorage.getItem('kith-workspace')) localStorage.setItem('kith-workspace', JSON.stringify({ state: { activeWorkspaceId: w }, version: 0 }));
  }, [token, workspaceId]);
  return ctx;
}
const issues = [];
async function shoot(page, name, full = true) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
}
function watch(page, tag) {
  page.on('console', (m) => { if (m.type() === 'error') issues.push({ tag, type: 'console.error', text: m.text().slice(0, 300), url: page.url() }); });
  page.on('pageerror', (e) => issues.push({ tag, type: 'pageerror', text: e.message.slice(0, 300), url: page.url() }));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes(':3000')) issues.push({ tag, type: 'http', status: r.status(), url: r.url().replace(/[0-9a-f-]{36}/g, ':id'), page: page.url() }); });
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  // 1) brand-new visitor: landing -> signup -> onboarding
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await ctx.newPage(); watch(page, 'newuser');
    await page.goto(BASE + '/'); await shoot(page, 'n01-landing');
    await page.goto(BASE + '/signup'); await shoot(page, 'n02-signup');
    await page.getByRole('button', { name: 'Create account' }).click(); await shoot(page, 'n03-signup-empty-submit', false);
    const stamp = Date.now();
    await page.getByLabel('Full name').fill('Chioma Explorer');
    await page.getByLabel('Email address').fill(`audit+explore${stamp}@kith.test`);
    await page.getByLabel('Password', { exact: true }).fill('AuditPass123');
    await page.getByLabel('Country of residence').selectOption({ index: 5 });
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForTimeout(2500); await shoot(page, 'n04-after-signup');
    fs.writeFileSync(`${OUT}/n04-url.txt`, page.url());
    await ctx.close();
  }
  // 2) seeded admin and member, desktop + mobile
  const routes = ['dashboard', 'containers', `containers/${containerId}`, `containers/${containerId}/ledger`, `containers/${containerId}/summary`, `containers/${containerId}/participants`, `containers/${containerId}/tasks`, 'members', 'activities', 'timeline', 'notifications', 'groups', 'disputes', 'settings/workspace', 'settings/profile', 'members/engagement'];
  for (const [who, email] of [['admin', adminEmail], ['member', memberEmail]]) {
    const token = await apiLogin(email);
    for (const [dev, opts] of [['desk', { viewport: { width: 1366, height: 860 } }], ['mob', { ...devices['iPhone 13'] }]]) {
      const ctx = await ctxFor(browser, token, opts);
      const page = await ctx.newPage(); watch(page, `${who}-${dev}`);
      for (const r of routes) {
        if (dev === 'mob' && !['dashboard', `containers/${containerId}`, `containers/${containerId}/ledger`, `containers/${containerId}/summary`, 'members'].includes(r)) continue;
        await page.goto(`${BASE}/app/${r}`);
        await shoot(page, `${who}-${dev}-${r.replace(containerId, 'C').replace(/\//g, '_')}`);
      }
      await ctx.close();
    }
  }
  fs.writeFileSync(`${OUT}/browser-issues.json`, JSON.stringify(issues, null, 1));
  await browser.close();
  console.log('issues', issues.length);
})().catch((e) => { console.error(e); process.exit(1); });
