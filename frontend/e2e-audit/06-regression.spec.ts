import { test, expect } from '@playwright/test';
import { seed, signInAs, shot, sql, call, apiUser } from './support';

// Regression checks for the fixes made after the audit. They drive the real UI
// and read the database back, like the original audit specs did.

const ledgerUrl = (s: any) => `/app/containers/${s.containerId}/ledger`;

test.describe('After the fixes (UI + DB)', () => {
  test('add form has no currency field; blank note works; a double click records once', async ({ browser }) => {
    const s = await seed('rg1', { members: 1 });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, s.members[0], s.workspaceId);
    const page = await ctx.newPage();
    await page.route('**/ledger', async (route) => { if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await page.goto(ledgerUrl(s));
    await page.getByRole('button', { name: /^Add$/ }).click();
    await expect(page.getByLabel('Currency')).toHaveCount(0);
    await page.getByLabel('Amount (NGN)').fill('25000');
    await shot(page, 'AFTER-ledger-add-form-workspace-currency-only');
    const submit = page.getByRole('button', { name: 'Submit' });
    await submit.dblclick();
    await page.waitForTimeout(5000);
    const rows = await sql(`select original_amount::float a, original_currency c, base_amount::float b from ledger_entries where contributor_id=$1`, [s.members[0].memberId]);
    expect(rows).toEqual([{ a: 25000, c: 'NGN', b: 25000 }]);
    await ctx.close();
  });

  test('member edits a pending entry and the totals follow', async ({ browser }) => {
    const s = await seed('rg2', { members: 1, target: 1000 });
    const m = s.members[0];
    const e = await call('POST', `${s.base}/ledger`, { token: m.token, body: { entry_type: 'contribution', original_amount: 1000 } });
    const id = e.data.entry?.id || e.data.id;
    const ctx = await browser.newContext();
    await signInAs(ctx, m, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await page.getByRole('button', { name: 'Edit entry' }).first().click();
    await page.getByLabel('Amount (NGN)').fill('500');
    await page.getByRole('button', { name: /save changes/i }).click();
    await page.waitForTimeout(1500);
    const row = (await sql('select original_amount::float a, base_amount::float b from ledger_entries where id=$1', [id]))[0];
    expect(row).toEqual({ a: 500, b: 500 });
    await ctx.close();
  });

  test('admin corrects a mistyped 50,000 to 5,000: the member is credited 5,000', async ({ browser }) => {
    const s = await seed('rg3', { members: 1, target: 50000 });
    const m = s.members[0];
    const e = await call('POST', `${s.base}/ledger`, { token: s.admin.token, body: { entry_type: 'contribution', contributor_id: m.memberId, original_amount: 50000, note: 'typo, was 5,000' } });
    const id = e.data.entry?.id || e.data.id;
    await call('POST', `${s.base}/ledger/${id}/confirm`, { token: s.admin.token, body: {} });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await page.getByRole('button', { name: 'Correct the amount' }).first().click();
    await shot(page, 'AFTER-correction-modal');
    await page.getByLabel('Correct amount (NGN)').fill('5000');
    await page.getByLabel('Reason (required)').fill('Typo: Tunde actually sent 5,000');
    await page.getByRole('button', { name: 'Record correction' }).click();
    await page.waitForTimeout(1500);
    const sum = await call('GET', `${s.base}/summary`, { token: s.admin.token });
    const mp = sum.data.participants.find((p: any) => p.member_id === m.memberId);
    expect(mp.confirmed_paid_base).toBe(5000);
    expect(sum.data.total_confirmed_base).toBe(5000);
    await ctx.close();
  });

  test('admin can reject a wrong pending payment', async ({ browser }) => {
    const s = await seed('rg4', { members: 1 });
    const m = s.members[0];
    const e = await call('POST', `${s.base}/ledger`, { token: m.token, body: { entry_type: 'contribution', original_amount: 7777 } });
    const id = e.data.entry?.id || e.data.id;
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await page.getByRole('button', { name: 'Reject payment' }).first().click();
    await page.getByLabel(/Reason \(optional/).fill('No transfer received');
    await shot(page, 'AFTER-reject-modal');
    await page.getByRole('button', { name: 'Reject payment' }).last().click();
    await page.waitForTimeout(1500);
    const row = (await sql('select status from ledger_entries where id=$1', [id]))[0];
    expect(row.status).toBe('reversed');
    const sum = await call('GET', `${s.base}/summary`, { token: s.admin.token });
    expect(sum.data.total_pending_base).toBe(0);
    await ctx.close();
  });

  test('resolving a dispute requires an outcome; "not valid" reverses the payment', async ({ browser }) => {
    const s = await seed('rg5', { members: 1, target: 300000 });
    const m = s.members[0];
    const e = await call('POST', `${s.base}/ledger`, { token: s.admin.token, body: { entry_type: 'contribution', contributor_id: m.memberId, original_amount: 300000 } });
    const id = e.data.entry?.id || e.data.id;
    await call('POST', `${s.base}/ledger/${id}/confirm`, { token: s.admin.token, body: {} });
    const d = await call('POST', `${s.base}/ledger/${id}/dispute`, { token: m.token, body: { reason: 'Bank says the transfer was reversed' } });
    expect(d.status).toBeLessThan(300);
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    // A hard load of an admin-only URL must stay there (was bounced to the dashboard).
    await page.goto('/app/disputes');
    await expect(page).toHaveURL(/\/app\/disputes$/);
    await expect(page.getByText(/₦\s?300,000/).first()).toBeVisible();
    await shot(page, 'AFTER-dispute-list-shows-amount');
    await page.getByText(/payment · raised by/).first().click();
    await page.getByRole('button', { name: 'Resolve' }).click();
    await page.getByLabel('Resolution note').fill('Checked with the bank, not paid');
    await expect(page.getByRole('button', { name: 'Confirm resolution' })).toBeDisabled();
    await page.getByLabel(/The payment is not valid/).check();
    await shot(page, 'AFTER-dispute-resolve-outcome');
    await page.getByRole('button', { name: 'Confirm resolution' }).click();
    await page.waitForTimeout(1500);
    const sum = await call('GET', `${s.base}/summary`, { token: s.admin.token });
    expect(sum.data.total_confirmed_base).toBe(0);
    await ctx.close();
  });

  test('bad pool URL says "not found"; first dashboard offers a checklist, not "inactive"', async ({ browser }) => {
    const admin = await apiUser('rg6-admin', 'Adaeze rg6');
    const ws = await call('POST', '/v1/workspaces', { token: admin.token, body: { name: 'rg6 Family', base_currency: 'NGN' } });
    const workspaceId = ws.data.id || ws.data.workspace?.id;
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, admin, workspaceId);
    const page = await ctx.newPage();
    await page.goto('/app/dashboard');
    await expect(page.getByText('Get started')).toBeVisible();
    await expect(page.getByText(/inactive/)).toHaveCount(0);
    await shot(page, 'AFTER-first-dashboard-checklist');
    await page.goto('/app/containers/00000000-0000-0000-0000-000000000000/ledger');
    await expect(page.getByText("We couldn't find this pool")).toBeVisible();
    await shot(page, 'AFTER-bad-pool-url');
    await ctx.close();
  });

  test('phone 390: header fits, nothing scrolls sideways', async ({ browser }) => {
    const s = await seed('rg7', { members: 1 });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto('/app/dashboard');
    await page.waitForTimeout(1200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shot(page, 'AFTER-phone-390-dashboard');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('link', { name: 'Profile' }).click();
    await expect(page).toHaveURL(/\/app\/settings/);
    await shot(page, 'AFTER-phone-390-settings-has-logout');
    await expect(page.getByRole('button', { name: /Log out/ })).toBeVisible();
    await ctx.close();
  });
  test('signup shows the password rules before anything is typed and ticks them live (UX-005)', async ({ page }) => {
    await page.goto('/signup');
    const rules = page.getByRole('list', { name: /password requirements/i });
    await expect(rules).toBeVisible();
    await expect(rules.getByRole('listitem')).toHaveCount(3);
    await expect(rules.locator('[data-met="true"]')).toHaveCount(0);
    await shot(page, 'AFTER-signup-password-rules-visible');
    await page.getByLabel('Password', { exact: true }).fill('abcdefgh');
    await expect(rules.locator('[data-met="true"]')).toHaveCount(1);
    await page.getByLabel('Password', { exact: true }).fill('Abcdefg1');
    await expect(rules.locator('[data-met="true"]')).toHaveCount(3);
  });
});
