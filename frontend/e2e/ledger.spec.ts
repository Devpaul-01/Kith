import { test, expect } from './support/fixtures';
import { addMember, call, createEvent, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';
import type { Page } from '@playwright/test';

const entries = (containerId: string) =>
  sql(
    `select original_amount::float, base_amount::float, original_currency, status, entry_type
       from ledger_entries where container_id = :'c' order by recorded_at;`,
    { c: containerId },
  );

const ledgerUrl = (containerId: string) => `/app/containers/${containerId}/ledger`;

async function record(page: Page, amount: string) {
  await page.locator('main').getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record Contribution' });
  await dialog.getByRole('spinbutton', { name: 'Amount' }).fill(amount);
  await dialog.getByRole('button', { name: 'Submit' }).click();
}

async function summaryTotals(ws: { id: string; admin: { token: string } }, containerId: string) {
  const { data } = await call(`GET`, `/v1/workspaces/${ws.id}/containers/${containerId}/ledger/summary`, { token: ws.admin.token });
  return data.summary ?? data;
}

test.describe('Contributions and balances', () => {
  test('an admin records a contribution without a note, in the workspace currency', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);

    // Straight to the page: the currency must not fall back to USD while the workspace loads.
    await page.goto(ledgerUrl(event.id));
    await record(page, '5000');

    await expect(page.getByText('₦5,000')).toBeVisible();
    expect(entries(event.id)).toEqual([['5000', '5000', 'NGN', 'confirmed', 'contribution']]);

    await page.goto(`/app/containers/${event.id}/summary`);
    await expect(page.locator('main').getByText('₦5,000').first()).toBeVisible();
    expect((await summaryTotals(ws, event.id)).confirmed_base_total).toBe(5000);
  });

  test('a repeat of the same amount asks first, and records only what was approved', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await recordContribution(ws, event.id, ws.admin, 5000);
    const page = await signIn(ws.admin);
    await page.goto(ledgerUrl(event.id));
    await expect(page.getByText('₦5,000')).toBeVisible();

    await record(page, '5000');
    const warning = page.getByRole('dialog', { name: 'Possible Duplicate' });
    await expect(warning).toBeVisible();
    expect(entries(event.id)).toHaveLength(1);

    await warning.getByRole('button', { name: 'Submit anyway' }).click();
    await expect(page.getByText('(2 total)')).toBeVisible();
    expect(entries(event.id)).toHaveLength(2);
  });

  test('a zero or negative amount is refused before anything is sent', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    await page.goto(ledgerUrl(event.id));
    const posts: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && r.url().includes('/ledger') && posts.push(r.url()));

    await record(page, '-10');

    await expect(page.getByRole('dialog', { name: 'Record Contribution' })).toBeVisible();
    await page.waitForTimeout(500);
    expect(posts).toEqual([]);
    expect(entries(event.id)).toEqual([]);

    // And the API refuses it on its own.
    const direct = await call('POST', `/v1/workspaces/${ws.id}/containers/${event.id}/ledger`, {
      token: ws.admin.token,
      body: { entry_type: 'contribution', original_amount: -10, original_currency: 'NGN', base_amount: -10 },
    });
    expect(direct.status).toBe(400);
  });

  test('a member records and edits a contribution, and the admin confirms it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });

    const memberPage = await signIn(member);
    await memberPage.goto(ledgerUrl(event.id));
    await record(memberPage, '2500');
    await expect(memberPage.getByText('₦2,500')).toBeVisible();
    expect(entries(event.id)).toEqual([['2500', '2500', 'NGN', 'pending', 'contribution']]);

    await memberPage.getByRole('button', { name: 'Edit entry' }).click();
    const edit = memberPage.getByRole('dialog', { name: 'Edit Entry' });
    await edit.getByRole('spinbutton', { name: 'Amount' }).fill('3000');
    await edit.getByRole('button', { name: 'Save changes' }).click();

    await expect(memberPage.getByText('₦3,000')).toBeVisible();
    // Totals are summed from base_amount, so it has to follow the new amount.
    expect(entries(event.id)).toEqual([['3000', '3000', 'NGN', 'pending', 'contribution']]);
    expect((await summaryTotals(ws, event.id)).pending_base_total).toBe(3000);

    const adminPage = await signIn(ws.admin);
    const card = adminPage.locator('main');
    await expect(card.getByText('Pending Confirmations (1)')).toBeVisible();
    await expect(card.getByText(/₦3,000 ·/)).toBeVisible();
    await adminPage.goto(ledgerUrl(event.id));
    await adminPage.getByRole('button', { name: 'Confirm', exact: true }).click();

    await expect(adminPage.getByText('✓ confirmed by Ada Admin')).toBeVisible();
    expect(entries(event.id)).toEqual([['3000', '3000', 'NGN', 'confirmed', 'contribution']]);
    const totals = await summaryTotals(ws, event.id);
    expect([totals.confirmed_base_total, totals.pending_base_total]).toEqual([3000, 0]);
    // A confirmed entry can no longer be edited or deleted.
    await expect(adminPage.getByRole('button', { name: 'Edit entry' })).toHaveCount(0);
    await expect(adminPage.getByRole('button', { name: 'Delete entry' })).toHaveCount(0);
  });

  test('a member deletes their own pending contribution', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await recordContribution(ws, event.id, member, 700);

    const page = await signIn(member);
    await page.goto(ledgerUrl(event.id));
    page.on('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete entry' }).click();

    await expect(page.getByText('No contributions yet')).toBeVisible();
    expect(entries(event.id)).toEqual([]);
  });

  test('a correction is added beside the original, with a reason', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await recordContribution(ws, event.id, ws.admin, 4000);
    const page = await signIn(ws.admin);
    await page.goto(ledgerUrl(event.id));

    await page.getByRole('button', { name: 'Add correction' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Correction' });
    await dialog.getByRole('spinbutton', { name: 'Correction amount' }).fill('200');
    await dialog.getByRole('spinbutton', { name: /Base amount/ }).fill('200');
    await dialog.getByPlaceholder(/Explain why/).fill('Too short');
    await dialog.getByRole('button', { name: 'Apply correction' }).click();
    await expect(dialog.getByText('Reason must be at least 10 characters')).toBeVisible();
    expect(entries(event.id)).toHaveLength(1);

    await dialog.getByPlaceholder(/Explain why/).fill('Cash was counted twice');
    await dialog.getByRole('button', { name: 'Apply correction' }).click();

    await expect(page.getByText('Cash was counted twice')).toBeVisible();
    // The original is never rewritten. Totals count both rows.
    expect(entries(event.id)).toEqual([
      ['4000', '4000', 'NGN', 'confirmed', 'contribution'],
      ['200', '200', 'NGN', 'confirmed', 'correction'],
    ]);
    expect((await summaryTotals(ws, event.id)).confirmed_base_total).toBe(4200);
  });

  test('a contribution is disputed, discussed and resolved', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const entry = await recordContribution(ws, event.id, ws.admin, 9000);
    const page = await signIn(ws.admin);

    await page.goto(ledgerUrl(event.id));
    await page.getByRole('button', { name: 'Raise dispute' }).click();
    const raise = page.getByRole('dialog');
    await raise.locator('textarea').fill('This was recorded twice by mistake');
    await raise.getByRole('button', { name: /raise|submit/i }).click();
    await expect(page.getByText('disputed', { exact: true }).last()).toBeVisible();
    expect(sqlValue(`select status from ledger_entries where id = :'e';`, { e: entry.id })).toBe('disputed');
    const totals = await summaryTotals(ws, event.id);
    expect([totals.confirmed_base_total, totals.disputed_base_total]).toEqual([0, 9000]);

    await page.goto('/app/disputes');
    await expect(page.getByText(/less than a minute ago/).first()).toBeVisible();
    await page.getByText('This was recorded twice by mistake').first().click();
    await page.getByPlaceholder('Add context...').fill('Checking the bank statement');
    await page.getByRole('button', { name: 'Add Note' }).click();
    const note = page.locator('main div', { has: page.getByText('Checking the bank statement', { exact: true }) }).last();
    await expect(note).toContainText('Ada Admin');
    await expect(note).toContainText('less than a minute ago');

    await page.getByRole('button', { name: 'Resolve' }).click();
    await page.getByPlaceholder('How was this resolved?').fill('Confirmed against the statement');
    await page.getByRole('button', { name: 'Confirm Resolution' }).click();

    await expect(page.getByText('Confirmed against the statement').first()).toBeVisible();
    expect(
      sql(
        `select d.status, e.status from disputes d join ledger_entries e on e.id = d.ledger_entry_id where e.id = :'e';`,
        { e: entry.id },
      ),
    ).toEqual([['resolved', 'resolved']]);
    expect((await summaryTotals(ws, event.id)).confirmed_base_total).toBe(9000);
  });

  test('a failed save says so and records nothing', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    await page.goto(ledgerUrl(event.id));
    await expect(page.getByText('No contributions yet')).toBeVisible();

    // The network drops for this one request; nothing is faked in its place.
    await page.route('**/ledger', (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.continue()));
    await record(page, '1234');

    // The toast sits outside the modal dialog, so it is not reachable by role while that is open.
    await expect(page.locator('[role="status"]').filter({ hasText: /fail|could ?n.t|error/i })).toBeVisible();
    expect(entries(event.id)).toEqual([]);

    await page.unroute('**/ledger');
    await page.getByRole('dialog', { name: 'Record Contribution' }).getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('₦1,234')).toBeVisible();
    expect(entries(event.id)).toHaveLength(1);
  });
});
