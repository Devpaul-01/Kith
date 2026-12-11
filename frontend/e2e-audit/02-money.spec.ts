import { test, expect, Page } from '@playwright/test';
import { seed, signInAs, shot, sql, call, collectErrors } from './support';

const ledgerUrl = (s: any) => `/app/containers/${s.containerId}/ledger`;
const summaryUrl = (s: any) => `/app/containers/${s.containerId}/summary`;

async function openAdd(page: Page) {
  await page.getByRole('button', { name: /^Add$/ }).click();
  await expect(page.getByText('Record Contribution').first()).toBeVisible();
}

test.describe('Contributions, confirmations, corrections, disputes (UI + DB)', () => {
  test('member records £15 in an NGN workspace — what gets booked?', async ({ browser }) => {
    const s = await seed('gbp', { members: 1 });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(ctx, s.members[0], s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await openAdd(page);
    await page.getByLabel('Amount').fill('15');
    await page.getByLabel('Currency').fill('GBP');
    await page.getByPlaceholder('Payment for…').fill('My share, paid from London');
    await shot(page, 'BUG-002-foreign-currency-add-form');
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.waitForTimeout(1500);
    const rows = await sql(`select original_amount::float, original_currency, base_amount::float from ledger_entries where contributor_id=$1`, [s.members[0].memberId]);
    test.info().annotations.push({ type: 'db', description: JSON.stringify(rows) });
    expect.soft(rows[0]?.base_amount, '£15 must not be booked as ₦15').not.toBe(15);
    const actx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    await signInAs(actx, s.admin, s.workspaceId);
    const ap = await actx.newPage();
    await ap.goto('/app/dashboard');
    await shot(ap, 'BUG-002-admin-dashboard-pending-gbp');
    await ap.goto(ledgerUrl(s));
    await ap.getByRole('button', { name: 'Confirm' }).first().click();
    await ap.waitForTimeout(1200);
    await ap.goto(summaryUrl(s));
    await shot(ap, 'BUG-002-summary-after-confirming-gbp15');
    await ctx.close(); await actx.close();
  });

  test('recording a contribution with the optional note left blank', async ({ browser }) => {
    const s = await seed('blank', { members: 1 });
    for (const who of ['member', 'admin'] as const) {
      const ctx = await browser.newContext();
      await signInAs(ctx, who === 'member' ? s.members[0] : s.admin, s.workspaceId);
      const page = await ctx.newPage();
      const resp = page.waitForResponse((r) => r.url().endsWith('/ledger') && r.request().method() === 'POST');
      await page.goto(ledgerUrl(s));
      await openAdd(page);
      await page.getByLabel('Amount').fill(who === 'member' ? '15000' : '16000');
      await page.getByRole('button', { name: 'Submit' }).click();
      const r = await resp;
      test.info().annotations.push({ type: `${who} POST /ledger`, description: `${r.status()} ${(await r.text()).slice(0, 200)} | sent: ${r.request().postData()}` });
      await page.waitForTimeout(500);
      await shot(page, `BUG-007-blank-note-rejected-${who}`);
      expect.soft(r.status(), `${who}: Notes is labelled optional; leaving it blank must not fail`).toBeLessThan(300);
      await ctx.close();
    }
  });

  test('double-click Submit on a slow network', async ({ browser }) => {
    const s = await seed('dbl', { members: 1 });
    const ctx = await browser.newContext();
    await signInAs(ctx, s.members[0], s.workspaceId);
    const page = await ctx.newPage();
    await page.route('**/ledger', async (route) => { if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
    await page.goto(ledgerUrl(s));
    await openAdd(page);
    await page.getByLabel('Amount').fill('25000');
    await page.getByPlaceholder('Payment for…').fill('Aso-ebi contribution');
    const submit = page.getByRole('button', { name: 'Submit' });
    await submit.dblclick();
    await submit.click({ force: true, timeout: 1000 }).catch(() => {});
    await page.keyboard.press('Enter').catch(() => {});
    await shot(page, 'UX-020-submit-in-flight');
    await page.waitForTimeout(6000);
    const n = (await sql(`select count(*)::int n from ledger_entries where contributor_id=$1 and base_amount=25000`, [s.members[0].memberId]))[0].n;
    test.info().annotations.push({ type: 'rows-persisted', description: String(n) });
    expect(n).toBe(1);
    // Refresh and submit the same amount again (a user who thinks the first one failed)
    await page.unroute('**/ledger');
    await page.reload();
    await openAdd(page);
    await page.getByLabel('Amount').fill('25000');
    await page.getByPlaceholder('Payment for…').fill('Aso-ebi contribution');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Possible Duplicate')).toBeVisible();
    await shot(page, 'UX-021-duplicate-warning');
    await ctx.close();
  });

  test('member edits a pending entry 1,000 → 500 through the UI', async ({ browser }) => {
    const s = await seed('edit', { members: 1, target: 1000 });
    const m = s.members[0];
    const e = await call('POST', `${s.base}/ledger`, { token: m.token, body: { entry_type: 'contribution', original_amount: 1000, original_currency: 'NGN', base_amount: 1000 } });
    const id = e.data.entry?.id || e.data.id;
    const ctx = await browser.newContext();
    await signInAs(ctx, m, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await page.getByTitle('Edit entry').first().click();
    await page.getByLabel('Amount').fill('500');
    await page.getByRole('button', { name: /save/i }).click();
    await page.waitForTimeout(1500);
    await shot(page, 'BUG-005-ledger-shows-500-after-edit');
    const row = (await sql('select original_amount::float, base_amount::float from ledger_entries where id=$1', [id]))[0];
    test.info().annotations.push({ type: 'db', description: JSON.stringify(row) });
    await page.goto(summaryUrl(s));
    await shot(page, 'BUG-005-summary-still-counts-1000');
    expect.soft(row.base_amount, 'amount used in totals must follow the edit').toBe(500);
    await ctx.close();
  });

  test('admin "corrects" a mistyped ₦50,000 entry to ₦5,000 via the Add Correction modal', async ({ browser }) => {
    const s = await seed('corr', { members: 1, target: 50000 });
    const m = s.members[0];
    await call('POST', `${s.base}/ledger`, { token: s.admin.token, body: { entry_type: 'contribution', contributor_id: m.memberId, original_amount: 50000, original_currency: 'NGN', base_amount: 50000, note: 'Tunde transfer (typo, was 5,000)' } });
    const ctx = await browser.newContext();
    await signInAs(ctx, s.admin, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(ledgerUrl(s));
    await page.getByTitle('Add correction').first().click();
    await shot(page, 'BUG-001-correction-modal-copy');
    await page.getByLabel('Correction amount').fill('5000');
    await page.getByLabel('Base amount (in workspace currency)').fill('5000');
    await page.getByPlaceholder('Explain why this correction is being made…').fill('Typo — Tunde actually sent 5,000');
    await page.getByRole('button', { name: 'Apply correction' }).click();
    await page.waitForTimeout(1500);
    await shot(page, 'BUG-001-ledger-after-correction');
    await page.goto(summaryUrl(s));
    await shot(page, 'BUG-001-summary-after-correction');
    const sum = await call('GET', `${s.base}/summary`, { token: s.admin.token });
    const mp = sum.data.participants.find((p: any) => p.member_id === m.memberId);
    test.info().annotations.push({ type: 'api-summary', description: JSON.stringify(mp) });
    expect.soft(mp.confirmed_paid_base, 'after correcting to 5,000 the member should show 5,000 paid').toBe(5000);
    await ctx.close();
  });

  test('member disputes own unconfirmed ₦300,000 entry; admin resolves it as "not paid"', async ({ browser }) => {
    const s = await seed('disp', { members: 1, target: 300000 });
    const m = s.members[0];
    await call('POST', `${s.base}/ledger`, { token: m.token, body: { entry_type: 'contribution', original_amount: 300000, original_currency: 'NGN', base_amount: 300000, note: 'claimed transfer' } });
    const mctx = await browser.newContext();
    await signInAs(mctx, m, s.workspaceId);
    const mp = await mctx.newPage();
    await mp.goto(ledgerUrl(s));
    const raise = mp.getByTitle('Raise dispute');
    const canRaise = await raise.count();
    test.info().annotations.push({ type: 'dispute-button-on-pending-entry', description: String(canRaise) });
    if (canRaise) {
      await raise.first().click();
      await mp.getByLabel('Reason for dispute').fill('Bank app shows it went through, please check');
      await mp.getByRole('button', { name: 'Submit dispute' }).click();
      await mp.waitForTimeout(1200);
    } else {
      const id = (await sql('select id from ledger_entries where contributor_id=$1', [m.memberId]))[0].id;
      await call('POST', `${s.base}/ledger/${id}/dispute`, { token: m.token, body: { reason: 'Bank app shows it went through, please check' } });
    }
    const actx = await browser.newContext();
    await signInAs(actx, s.admin, s.workspaceId);
    const ap = await actx.newPage();
    // Deep link / refresh on an admin-only page
    await ap.goto('/app/disputes');
    await ap.waitForTimeout(1500);
    const deepLinkUrl = ap.url();
    test.info().annotations.push({ type: 'admin deep link /app/disputes landed on', description: deepLinkUrl });
    if (!deepLinkUrl.includes('/app/disputes')) await shot(ap, 'BUG-010-admin-deep-link-bounced-to-dashboard');
    expect.soft(deepLinkUrl, 'admin opening /app/disputes directly should stay there').toContain('/app/disputes');
    await ap.getByRole('link', { name: 'Disputes' }).click();
    await shot(ap, 'UX-030-dispute-list');
    await ap.getByText('Bank app shows it went through').first().click();
    await ap.getByRole('button', { name: 'Resolve' }).click();
    await ap.getByPlaceholder('How was this resolved?').fill('Checked the account — no transfer arrived. Not paid.');
    await shot(ap, 'BUG-003-resolve-dispute-only-one-outcome');
    await ap.getByRole('button', { name: 'Confirm Resolution' }).click();
    await ap.waitForTimeout(1500);
    await ap.goto(summaryUrl(s));
    await shot(ap, 'BUG-003-summary-counts-unpaid-as-paid');
    const row = (await sql('select status from ledger_entries where contributor_id=$1', [m.memberId]))[0];
    const sum = await call('GET', `${s.base}/summary`, { token: s.admin.token });
    const p = sum.data.participants.find((x: any) => x.member_id === m.memberId);
    test.info().annotations.push({ type: 'db+api', description: JSON.stringify({ entry_status: row.status, participant: p }) });
    expect.soft(p.confirmed_paid_base, 'a never-confirmed entry resolved as "not paid" must not count as paid').toBe(0);
    await mctx.close(); await actx.close();
  });

  test('API failure and offline during submit — is the user told the truth?', async ({ browser }) => {
    const s = await seed('fail', { members: 1 });
    const ctx = await browser.newContext();
    await signInAs(ctx, s.members[0], s.workspaceId);
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await page.goto(ledgerUrl(s));
    // 1) server error
    await page.route('**/ledger', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }) }) : r.continue()));
    await openAdd(page);
    await page.getByLabel('Amount').fill('4100');
    await page.getByPlaceholder('Payment for…').fill('test 4100').catch(() => {});
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.waitForTimeout(800);
    await shot(page, 'UX-022-server-error-on-submit');
    // 2) request that DID persist but the response was lost (timeout after commit)
    await page.unroute('**/ledger');
    await page.route('**/ledger', async (r) => { if (r.request().method() !== 'POST') return r.continue(); const resp = await r.fetch(); await resp.text(); await r.abort('timedout'); });
    await page.getByLabel('Amount').fill('4200');
    await page.getByPlaceholder('Payment for…').fill('test 4200').catch(() => {});
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.waitForTimeout(1500);
    await shot(page, 'UX-024-raw-timeout-and-500-toasts');
    const persisted = (await sql(`select count(*)::int n from ledger_entries where contributor_id=$1 and base_amount=4200`, [s.members[0].memberId]))[0].n;
    test.info().annotations.push({ type: 'persisted-despite-error', description: String(persisted) });
    // 3) offline
    await page.unroute('**/ledger');
    await page.keyboard.press('Escape');
    await ctx.setOffline(true);
    await openAdd(page).catch(() => {});
    await page.getByLabel('Amount').fill('4300').catch(() => {});
    await page.getByRole('button', { name: 'Submit' }).click().catch(() => {});
    await page.waitForTimeout(1500);
    await shot(page, 'UX-023-offline-submit');
    await ctx.setOffline(false);
    test.info().annotations.push({ type: 'console-errors', description: errors.join(' | ').slice(0, 800) });
    await ctx.close();
  });
});
