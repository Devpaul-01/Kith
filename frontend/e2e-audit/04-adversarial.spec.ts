import { test, expect } from '@playwright/test';
import { seed, signInAs, isolateIp, shot, sql, call, collectErrors } from './support';

const XSS = `<img src=x onerror="window.__xss=1">"><script>window.__xss=2</script>`;

test.describe('Adversarial and edge-case behaviour in the browser', () => {
  test('HTML/script payloads in names and notes render as text', async ({ browser }) => {
    const s = await seed('xss', { members: 1 });
    const m = s.members[0];
    await call('PATCH', s.base, { token: s.admin.token, body: { name: `Fund ${XSS}` } });
    const r = await call('POST', `${s.base}/ledger`, { token: m.token, body: { entry_type: 'contribution', original_amount: 1234, original_currency: 'NGN', base_amount: 1234, note: XSS } });
    expect(r.status).toBeLessThan(300);
    const ctx = await browser.newContext();
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    const dialogs: string[] = [];
    page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
    for (const p of ['/app/dashboard', `/app/containers/${s.containerId}`, `/app/containers/${s.containerId}/ledger`, `/app/containers/${s.containerId}/summary`, '/app/activities', '/app/notifications']) {
      await page.goto(p);
      await page.waitForTimeout(1200);
      expect(await page.evaluate(() => (window as any).__xss), `script executed on ${p}`).toBeUndefined();
    }
    await page.goto(`/app/containers/${s.containerId}/ledger`);
    await shot(page, 'SEC-010-xss-payload-rendered-as-text');
    expect(dialogs).toEqual([]);
    await ctx.close();
  });

  test('very long names and amounts do not break layout', async ({ browser }) => {
    const s = await seed('long', { members: 1 });
    const longName = 'Grandma Adebayo 80th Birthday and Family Reunion Contribution Pool for the Extended Lagos and Ibadan Branches '.repeat(2);
    await call('PATCH', s.base, { token: s.admin.token, body: { name: longName.trim() } });
    await call('POST', `${s.base}/ledger`, { token: s.members[0].token, body: { entry_type: 'contribution', original_amount: 9999999999.99, original_currency: 'NGN', base_amount: 9999999999.99, note: 'x'.repeat(480) } });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    const overflow: Record<string, number> = {};
    for (const [n, p] of [['dashboard', '/app/dashboard'], ['ledger', `/app/containers/${s.containerId}/ledger`], ['summary', `/app/containers/${s.containerId}/summary`]] as const) {
      await page.goto(p);
      await page.waitForTimeout(1500);
      overflow[n] = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await shot(page, `UX-050-long-content-mobile-${n}`, { fullPage: true });
    }
    test.info().annotations.push({ type: 'horizontal-overflow-px', description: JSON.stringify(overflow) });
    for (const [k, v] of Object.entries(overflow)) expect.soft(v, `${k} scrolls horizontally on a 390px phone`).toBeLessThanOrEqual(0);
    await ctx.close();
  });

  test('member opening another workspace\'s container by URL', async ({ browser }) => {
    const a = await seed('own', { members: 1 });
    const b = await seed('other', { members: 0 });
    const ctx = await browser.newContext();
    await signInAs(ctx, a.members[0], a.workspaceId);
    const page = await ctx.newPage();
    for (const sfx of ['', '/ledger', '/summary']) {
      await page.goto(`/app/containers/${b.containerId}${sfx}`);
      await page.waitForTimeout(1500);
      const txt = await page.locator('body').innerText();
      expect(txt, 'foreign container name must not leak').not.toContain('other Wedding Fund');
    }
    await shot(page, 'UX-051-foreign-container-url');
    await page.goto('/app/containers/not-a-uuid/ledger');
    await page.waitForTimeout(1500);
    await shot(page, 'UX-052-malformed-container-url');
    test.info().annotations.push({ type: 'malformed-url-text', description: (await page.locator('main').innerText().catch(() => '')).slice(0, 300) });
    await ctx.close();
  });

  test('logout in one tab, then act in another tab; back button after logout', async ({ browser }) => {
    const s = await seed('tabs', { members: 1 });
    const ctx = await browser.newContext();
    await signInAs(ctx, s.members[0], s.workspaceId);
    const t1 = await ctx.newPage();
    const t2 = await ctx.newPage();
    await t1.goto(`/app/containers/${s.containerId}/ledger`);
    await t2.goto(`/app/containers/${s.containerId}/ledger`);
    await t1.waitForTimeout(1000);
    await t1.getByTitle(/log ?out|sign ?out/i).first().click().catch(async () => { await t1.locator('header button').last().click(); });
    await t1.waitForTimeout(1500);
    const afterLogout = new URL(t1.url()).pathname;
    await t1.goBack();
    await t1.waitForTimeout(1500);
    const afterBack = new URL(t1.url()).pathname;
    await shot(t1, 'UX-053-back-after-logout');
    // tab 2 still shows the ledger; does submitting a payment work with the logged-out session?
    await t2.bringToFront();
    await t2.getByRole('button', { name: /^Add$/ }).click();
    await t2.getByPlaceholder('10000').first().fill('4321').catch(() => {});
    await t2.getByPlaceholder('Payment for…').fill('second tab after logout'); // avoid BUG-007 (blank note)
    await t2.getByRole('button', { name: 'Submit' }).click().catch(() => {});
    await t2.waitForTimeout(2000);
    await shot(t2, 'UX-054-second-tab-after-logout');
    const rows = await sql(`select count(*)::int n from ledger_entries where container_id=$1 and original_amount=4321`, [s.containerId]);
    test.info().annotations.push({ type: 'multi-tab', description: JSON.stringify({ afterLogout, afterBack, tab2Url: new URL(t2.url()).pathname, rowsCreatedFromTab2AfterLogout: rows[0].n }) });
    await ctx.close();
  });

  test('rate-limited (429) boot shows a usable message', async ({ browser }) => {
    const s = await seed('rl', { members: 0 });
    const ctx = await browser.newContext();
    await signInAs(ctx, s.admin, s.workspaceId);
    await ctx.route('http://localhost:3000/v1/**', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests' } }) }));
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await page.goto('/app/dashboard');
    await page.waitForTimeout(4000);
    await shot(page, 'UX-055-rate-limited-boot');
    test.info().annotations.push({ type: '429-boot', description: `${new URL(page.url()).pathname} :: ${(await page.locator('body').innerText()).slice(0, 300)} :: ${errors.length} console errors` });
    await ctx.close();
  });
});
