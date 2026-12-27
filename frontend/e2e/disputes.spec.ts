// Disputes, end to end: real browser, real login, real API, real database.
// Each step checks what the person sees and, where it matters, what the API
// stored. The steps share one story, so they run in order.
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import {
  api, signUp, createWorkspace, join, createEvent, confirmedPayment, signedIn, chooseWorkspace, sidebar,
  type Actor,
} from './disputes.helpers';

test.describe.configure({ mode: 'serial' });

const WS = 'Okafor Family';
const EVENT = 'Wedding Fund';
const REASON = 'I sent this by bank transfer but the amount recorded is wrong';

let admin: Actor;
let raiser: Actor;
let bystander: Actor;
let workspaceId: string;
let containerId: string;
let disputeId: string;
const contexts: BrowserContext[] = [];

async function open(browser: import('@playwright/test').Browser, actor: Actor, workspaceName = WS, opts = {}): Promise<Page> {
  const { context, page } = await signedIn(browser, actor, workspaceName, opts);
  contexts.push(context);
  return page;
}

const ledgerUrl = () => `/app/containers/${containerId}/ledger`;
const disputeUrl = () => `/app/disputes/${disputeId}`;
const apiDispute = async () => (await api('GET', `/v1/workspaces/${workspaceId}/disputes/${disputeId}`, admin)).data.dispute;

test.beforeAll(async () => {
  admin = await signUp('admin', 'Adaeze Okafor');
  raiser = await signUp('raiser', 'Tunde Bello');
  bystander = await signUp('bystander', 'Chioma Eze');
  workspaceId = await createWorkspace(admin, WS);
  await join(admin, workspaceId, raiser);
  await join(admin, workspaceId, bystander);
  containerId = await createEvent(admin, workspaceId, EVENT, [raiser, bystander]);
  await confirmedPayment(admin, raiser, workspaceId, containerId, 5000);
});

test.afterAll(async () => {
  await Promise.all(contexts.map((c) => c.close().catch(() => {})));
});

test('the contributor files a dispute from the ledger and can find it again', async ({ browser }) => {
  const page = await open(browser, raiser);
  await page.goto(ledgerUrl());

  await page.getByRole('button', { name: 'Raise dispute' }).click();
  const reason = page.getByLabel('Reason for dispute');
  await reason.fill('          ');
  await page.getByRole('button', { name: 'Submit dispute' }).click();
  await expect(page.getByText(/min 5 characters/)).toBeVisible(); // F08: blank text is refused

  await reason.fill(`  ${REASON}  `);
  await page.getByRole('button', { name: 'Submit dispute' }).click();
  await expect(page.getByText(/Dispute raised/)).toBeVisible();

  await page.getByRole('link', { name: 'View dispute' }).click(); // F01
  await expect(page).toHaveURL(/\/app\/disputes\/[0-9a-f-]{36}/);
  disputeId = page.url().split('/').pop()!;

  await expect(page.getByText(REASON)).toBeVisible();
  await expect(page.getByText('₦5,000')).toBeVisible();
  await expect(page.getByText(/Filed .*ago/)).toBeVisible(); // F07
  await expect(page.getByRole('button', { name: 'Resolve' })).toHaveCount(0);

  await page.getByLabel('Add note').fill('Transfer reference TRX-4471, sent on Monday.');
  await page.getByRole('button', { name: 'Add Note' }).click();
  const note = page.getByRole('list', { name: 'Notes' }).getByRole('listitem').first();
  await expect(note).toContainText('Tunde Bello'); // F04
  await expect(note).toContainText(/ago/);
  await expect(note).toContainText('TRX-4471');

  const stored = await apiDispute();
  expect(stored).toMatchObject({ status: 'open', reason: REASON, raised_by_name: 'Tunde Bello', outcome: null });
  expect(stored.notes).toHaveLength(1);
});

test('the admin is told which event it is, finds it in the list and replies', async ({ browser }) => {
  const page = await open(browser, admin);

  await sidebar(page, 'Notifications');
  // Scoped to the page: the header's closed notification drawer holds a second copy.
  const notice = page.getByRole('main').getByRole('button', { name: /Tunde Bello disputed/ });
  await expect(notice).toContainText(EVENT); // F10
  await expect(notice).not.toContainText(containerId);

  await sidebar(page, 'Disputes');
  const row = page.getByRole('link', { name: new RegExp('Tunde Bello') });
  await expect(row).toContainText('₦5,000');
  await expect(row).toContainText(/ago/);
  await row.click();

  await expect(page.getByRole('list', { name: 'Notes' })).toContainText('TRX-4471');
  await page.getByLabel('Add note').fill('Thank you, checking the statement now.');
  await page.getByRole('button', { name: 'Add Note' }).click();
  await expect(page.getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('list', { name: 'Notes' }).getByRole('listitem').nth(1)).toContainText('Adaeze Okafor');
});

test('another member cannot open it, by link or through the API', async ({ browser }) => {
  const page = await open(browser, bystander);

  await page.goto(disputeUrl());
  await expect(page.getByText("You don't have access to this dispute")).toBeVisible();
  await expect(page.getByText(REASON)).toHaveCount(0);

  await page.goto('/app/disputes');
  await expect(page).toHaveURL(/\/app\/dashboard/);

  // Members only see their own entries: not the disputed payment, nor a link to it.
  await page.goto(ledgerUrl());
  await expect(page.getByText('No contributions yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View dispute' })).toHaveCount(0);

  const base = `/v1/workspaces/${workspaceId}/disputes`;
  expect((await api('GET', `${base}/${disputeId}`, bystander)).status).toBe(403);
  expect((await api('POST', `${base}/${disputeId}/note`, bystander, { note: 'let me in' })).status).toBe(403);
  expect((await api('POST', `${base}/${disputeId}/resolve`, bystander, { outcome: 'payment_valid', resolution_note: 'not my call at all' })).status).toBe(403);
});

test('a failing server is shown as a failure, never as "nothing here" or "resolved"', async ({ browser }) => {
  const page = await open(browser, admin);
  const boom = { status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) };
  const listRoute = /\/v1\/workspaces\/[^/]+\/disputes(\?.*)?$/;
  const detailRoute = new RegExp(`/disputes/${disputeId}$`);
  const cors = { 'access-control-allow-origin': 'http://localhost:5173', 'access-control-allow-credentials': 'true' };
  const fail = (method: string) => (route: import('@playwright/test').Route) =>
    route.request().method() === method ? route.fulfill({ ...boom, headers: cors }) : route.fallback();

  await page.route(listRoute, fail('GET'));
  await sidebar(page, 'Disputes');
  await expect(page.getByRole('alert')).toContainText('Could not load disputes');
  await expect(page.getByText('No disputes')).toHaveCount(0); // F06
  await page.unroute(listRoute);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: /Tunde Bello/ })).toBeVisible();

  await page.route(detailRoute, fail('GET'));
  await page.goto(disputeUrl());
  await expect(page.getByRole('alert')).toContainText('Could not load this dispute');
  await expect(page.getByText('Dispute not found')).toHaveCount(0);
  await page.unroute(detailRoute);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(REASON)).toBeVisible();

  const resolveRoute = new RegExp(`/disputes/${disputeId}/resolve$`);
  await page.route(resolveRoute, fail('POST'));
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await page.getByRole('radio', { name: /payment is valid/i }).check();
  await page.getByLabel('Resolution note').fill('This resolution must not stick.');
  await page.getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(page.getByText('Could not resolve the dispute. Please try again.')).toBeVisible();
  await expect(page.getByText(/Dispute resolved\./)).toHaveCount(0);
  expect((await apiDispute()).status).toBe('open');
});

test('the admin resolves it; the ledger, dashboard, activity log and contributor all agree', async ({ browser }) => {
  const page = await open(browser, admin);

  // Prime the dashboard cache, so a missing invalidation would show stale data (F11).
  await expect(page.getByText('Open Disputes')).toBeVisible();
  await sidebar(page, 'Disputes');
  await page.getByRole('link', { name: /Tunde Bello/ }).click();

  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await page.getByRole('radio', { name: /not valid/i }).check();
  await page.getByLabel('Resolution note').fill('The bank shows the transfer was returned.');
  await page.getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(page.getByText('Dispute resolved. The payment was reversed.')).toBeVisible();
  await expect(page.getByText('Payment reversed')).toBeVisible(); // F03
  await expect(page.getByText(/Resolved by Adaeze Okafor/)).toBeVisible();
  await expect(page.getByLabel('Add note')).toHaveCount(0); // F09

  await sidebar(page, 'Dashboard');
  await expect(page.getByText('Open Disputes')).toHaveCount(0);

  await sidebar(page, 'Activities');
  await expect(page.getByText('Dispute Raised').first()).toBeVisible();
  await expect(page.getByText('Dispute Resolved').first()).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Payment ruled invalid');

  const stored = await apiDispute();
  expect(stored).toMatchObject({ status: 'resolved', outcome: 'payment_invalid', resolved_by_name: 'Adaeze Okafor' });
  expect((await api('POST', `/v1/workspaces/${workspaceId}/disputes/${disputeId}/note`, raiser, { note: 'too late' })).status).toBe(422);
  const ledger = await api('GET', `/v1/workspaces/${workspaceId}/containers/${containerId}/ledger`, admin);
  expect(ledger.data.entries.filter((e: any) => e.entry_type === 'reversal')).toHaveLength(1);

  // The contributor learns the decision from the notification and its link.
  const mine = await open(browser, raiser);
  await sidebar(mine, 'Notifications');
  const notice = mine.getByRole('main').getByRole('button', { name: /was resolved/ });
  await expect(notice).toContainText('the payment was reversed');
  await notice.click();
  await expect(mine).toHaveURL(new RegExp(disputeId));
  await expect(mine.getByText('Payment reversed')).toBeVisible();
  await expect(mine.getByText('The bank shows the transfer was returned.')).toBeVisible();
});

test('a page left open while someone else resolves catches up instead of pretending', async ({ browser }) => {
  await confirmedPayment(admin, raiser, workspaceId, containerId, 7000);
  const entries = (await api('GET', `/v1/workspaces/${workspaceId}/containers/${containerId}/ledger?status=confirmed`, admin)).data.entries;
  const entry = entries.find((e: any) => Number(e.original_amount) === 7000);
  const raised = await api('POST', `/v1/workspaces/${workspaceId}/containers/${containerId}/ledger/${entry.id}/dispute`, raiser, { reason: 'Second payment looks off' });
  const secondId = raised.data.dispute.id;

  const page = await open(browser, raiser);
  await page.goto(`/app/disputes/${secondId}`);
  await page.getByLabel('Add note').fill('I have one more detail.');
  const resolved = await api('POST', `/v1/workspaces/${workspaceId}/disputes/${secondId}/resolve`, admin, {
    outcome: 'payment_valid', resolution_note: 'Matched against the statement.',
  });
  expect(resolved.status).toBe(200);

  await page.getByRole('button', { name: 'Add Note' }).click();
  await expect(page.getByText('This dispute is resolved. Notes can no longer be added.')).toBeVisible();
  await expect(page.getByText('Payment upheld')).toBeVisible();
  await expect(page.getByLabel('Add note')).toHaveCount(0);
});

test('switching workspace never shows the other workspace\'s disputes', async ({ browser }) => {
  const secondName = 'Bello Savings Circle';
  await createWorkspace(admin, secondName);
  const page = await open(browser, admin);

  await sidebar(page, 'Disputes');
  await expect(page.getByRole('link', { name: /Tunde Bello/ }).first()).toBeVisible();

  await chooseWorkspace(page, secondName);
  await sidebar(page, 'Disputes');
  await expect(page.getByText('No disputes')).toBeVisible();
  await expect(page.getByText(REASON)).toHaveCount(0);

  await page.goto(disputeUrl());
  await expect(page.getByText('Dispute not found')).toBeVisible();
  await expect(page.getByText(REASON)).toHaveCount(0);
});

test('the contributor\'s dispute page fits a phone screen and works by keyboard', async ({ browser }) => {
  const page = await open(browser, raiser, WS, { viewport: { width: 360, height: 740 } });
  await page.goto(disputeUrl());
  await expect(page.getByText('Payment reversed')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const link = page.getByRole('link', { name: 'View in ledger' });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/containers/${containerId}/ledger`));
});
