// Groups audit browser journeys (G-E2E-01 … 15). The audit's own spec was never
// committed; these were written from its report. Real login, API and database.
import { test, expect, Page } from '@playwright/test';

const API = process.env.E2E_API_URL || 'http://localhost:3000';
const RUN = Date.now().toString(36);
const CORS = { 'access-control-allow-origin': 'http://localhost:5173', 'access-control-allow-credentials': 'true' };
const GROUPS_URL = /\/v1\/workspaces\/[^/]+\/groups$/;
let seq = 1;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `10.77.${Math.floor(seq / 250)}.${(seq++ % 250) + 1}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json.data;
}

interface Account { email: string; password: string; token: string }
interface Tenant extends Account { ws: string }

async function account(): Promise<Account> {
  const email = `groups-${RUN}-${seq}@example.test`;
  const password = 'SecurePass123!';
  const data = await call('POST', '/v1/auth/signup', undefined, { email, password, full_name: 'Groups Admin', country_of_residence: 'Nigeria' });
  return { email, password, token: data.access_token };
}

async function tenant(): Promise<Tenant> {
  const a = await account();
  const data = await call('POST', '/v1/workspaces', a.token, { name: 'Audit Family', base_currency: 'NGN' });
  return { ...a, ws: data.id || data.workspace.id };
}

const base = (t: Tenant) => `/v1/workspaces/${t.ws}`;
const person = async (t: Tenant, name: string): Promise<string> =>
  (await call('POST', `${base(t)}/members`, t.token, { display_name: name, is_proxy: true })).member.id;
const makeGroup = async (t: Tenant, name: string, ids: string[] = []): Promise<string> =>
  (await call('POST', `${base(t)}/groups`, t.token, { name, member_ids: ids })).group.id;
const groupsOf = async (t: Tenant): Promise<any[]> => (await call('GET', `${base(t)}/groups`, t.token)).groups;

async function signIn(page: Page, who: Account) {
  // One client address per test, so the per-IP login limit does not fail later tests.
  const ip = `10.88.${Math.floor(seq / 250)}.${(seq++ % 250) + 1}`;
  await page.context().route(`${API}/**`, (route) => route.fallback({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  await page.addInitScript(() => localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now())));
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function openGroups(page: Page, who: Account) {
  await signIn(page, who);
  await page.goto('/app/groups');
  await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
}

const card = (page: Page, name: string) => page.getByRole('heading', { name, level: 3 });
const createButton = (page: Page) => page.getByRole('button', { name: 'Create Group' }).first();
const submitCreate = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Create Group' });

test('G-E2E-01 create a group with a member; it persists', async ({ page }) => {
  const t = await tenant();
  await person(t, 'Ada Obi');
  await openGroups(page, t);
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('Cousins');
  await page.getByLabel(/Description/).fill('The cousins');
  await page.getByRole('dialog').getByRole('checkbox', { name: /Ada Obi/ }).check();
  await submitCreate(page).click();
  await expect(card(page, 'Cousins')).toBeVisible();
  await page.reload();
  await expect(card(page, 'Cousins')).toBeVisible();
  await expect(page.getByText('1 member', { exact: true })).toBeVisible();
  expect(await groupsOf(t)).toMatchObject([{ name: 'Cousins', description: 'The cousins', member_count: 1 }]);
});

test('G-E2E-02 edit a group, add a member and remove one', async ({ page }) => {
  const t = await tenant();
  const first = await person(t, 'Ada Obi');
  const second = await person(t, 'Bola Ade');
  await makeGroup(t, 'Elders', [first]);
  page.on('dialog', (d) => d.accept());
  await openGroups(page, t);
  await card(page, 'Elders').click();

  await page.getByTitle('Edit group').click();
  await page.getByLabel('Group Name').fill('Council');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('dialog').getByText('Council')).toBeVisible();

  await page.getByTitle('Add members').click();
  await page.getByRole('checkbox', { name: /Bola Ade/ }).check();
  await page.getByRole('button', { name: 'Add 1 Member' }).click();
  await expect(page.getByText('2 members').first()).toBeVisible();

  await page.getByRole('button', { name: 'Remove Ada Obi from group' }).click();
  await expect(page.getByRole('dialog').getByText('1 member', { exact: true })).toBeVisible();
  const [group] = await groupsOf(t);
  expect(group.name).toBe('Council');
  expect(group.members.map((m: any) => m.id)).toEqual([second]);
});

test('G-E2E-03 delete asks first, then deletes', async ({ page }) => {
  const t = await tenant();
  await makeGroup(t, 'Temporary');
  await openGroups(page, t);
  const remove = page.getByRole('button', { name: 'Delete group Temporary' });
  page.once('dialog', (d) => d.dismiss());
  await remove.click();
  await expect(card(page, 'Temporary')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await remove.click();
  await expect(page.getByText('No groups yet')).toBeVisible();
  expect(await groupsOf(t)).toEqual([]);
});

test('G-E2E-04 a member removed on the Members page leaves the group', async ({ page }) => {
  const t = await tenant();
  const stays = await person(t, 'Stays Here');
  const leaves = await person(t, 'Leaves Soon');
  await makeGroup(t, 'Pair', [stays, leaves]);
  await openGroups(page, t);
  await expect(page.getByText('2 members')).toBeVisible();

  // In-app navigation on purpose: the cached list must not survive the removal.
  await page.getByRole('link', { name: 'Members', exact: true }).first().click();
  await page.getByText('Leaves Soon').first().click();
  await page.getByTitle('Remove member').click();
  await page.locator('div.fixed').filter({ hasText: 'Are you sure you want to remove' }).getByRole('button', { name: /^Remove/ }).click();
  await expect(page).toHaveURL(/\/app\/members$/);
  await page.getByRole('link', { name: 'Groups', exact: true }).first().click();

  await expect(page.getByText('1 member', { exact: true })).toBeVisible();
  await card(page, 'Pair').click();
  await expect(page.getByRole('dialog').getByText('Stays Here')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Leaves Soon')).toHaveCount(0);
});

test('G-E2E-05 a one-member group says "1 member"', async ({ page }) => {
  const t = await tenant();
  await makeGroup(t, 'Solo', [await person(t, 'Only One')]);
  await openGroups(page, t);
  await card(page, 'Solo').click();
  await expect(page.getByRole('dialog').getByText('1 member', { exact: true })).toBeVisible();
});

test('G-E2E-06 a whitespace-only name is rejected inline', async ({ page }) => {
  const t = await tenant();
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && GROUPS_URL.test(r.url())) posts += 1; });
  await openGroups(page, t);
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('     ');
  await submitCreate(page).click();
  await expect(page.getByText('Group name is required')).toBeVisible();
  expect(posts).toBe(0);
});

test('G-E2E-07 a dropped create request can be retried', async ({ page }) => {
  const t = await tenant();
  await openGroups(page, t);
  let dropped = false;
  await page.route(GROUPS_URL, (route) => {
    if (route.request().method() === 'POST' && !dropped) { dropped = true; return route.abort('connectionreset'); }
    return route.fallback();
  });
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('Retry');
  await submitCreate(page).click();
  await expect(page.getByText(/could not reach the server/i)).toBeVisible();
  await submitCreate(page).click();
  await expect(card(page, 'Retry')).toBeVisible();
  expect(await groupsOf(t)).toHaveLength(1);
});

test('G-E2E-08 loading, load failure and retry are distinct from an empty list', async ({ page }) => {
  const t = await tenant();
  await makeGroup(t, 'Survivor');
  await signIn(page, t);
  let mode: 'slow-fail' | 'ok' = 'slow-fail';
  let requests = 0;
  await page.route(GROUPS_URL, async (route) => {
    if (route.request().method() !== 'GET' || mode === 'ok') return route.fallback();
    requests += 1;
    await new Promise((r) => setTimeout(r, 300));
    return route.fulfill({ status: 500, headers: CORS, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) });
  });
  await page.goto('/app/groups');
  await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
  await expect(page.getByText('No groups yet')).toHaveCount(0);
  await expect(page.getByText(/groups? total/)).toHaveCount(0);

  const error = page.getByText('We couldn’t load your groups.');
  await expect(error).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('No groups yet')).toHaveCount(0);

  const before = requests;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => requests).toBeGreaterThan(before);
  // The old error must give way to the spinner first. Otherwise the next line can match it,
  // the API comes back mid-retry, and the button disappears before it can be clicked.
  await expect(error).toBeHidden();
  await expect(error).toBeVisible({ timeout: 20_000 }); // still down

  mode = 'ok';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, 'Survivor')).toBeVisible();
});

test('G-E2E-09 Add from Group sees a group created a moment ago', async ({ page }) => {
  const t = await tenant();
  await person(t, 'Chidi Eze');
  const data = await call('POST', `${base(t)}/containers`, t.token, { name: 'Wedding', container_type: 'event' });
  const containerId = data.id || data.container.id;
  await signIn(page, t);
  await page.goto(`/app/containers/${containerId}/participants`);
  await page.getByRole('button', { name: 'Add from Group' }).click();
  await expect(page.getByText('Create a group first in the Groups section.')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('link', { name: 'Groups', exact: true }).first().click();
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('Planners');
  await page.getByRole('dialog').getByRole('checkbox', { name: /Chidi Eze/ }).check();
  await submitCreate(page).click();
  await expect(card(page, 'Planners')).toBeVisible();

  await page.getByRole('link', { name: 'Events & Pools' }).first().click();
  await page.getByText('Wedding').first().click();
  await page.getByRole('tab', { name: 'Participants' }).click();
  await page.getByRole('button', { name: 'Add from Group' }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption({ label: 'Planners (1 member)' });
  await page.getByRole('dialog').getByRole('button', { name: 'Add from Group' }).click();
  await expect(page.getByText('Added 1 participant from group')).toBeVisible();
});

test('G-E2E-10 a double click creates one group', async ({ page }) => {
  const t = await tenant();
  await openGroups(page, t);
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('Once');
  await submitCreate(page).dblclick();
  await expect(card(page, 'Once')).toBeVisible();
  expect(await groupsOf(t)).toHaveLength(1);
});

test('G-E2E-11 adding to a group deleted elsewhere says it is gone', async ({ page }) => {
  const t = await tenant();
  await person(t, 'Late Comer');
  const id = await makeGroup(t, 'Vanishing');
  await openGroups(page, t);
  await card(page, 'Vanishing').click();
  await page.getByTitle('Add members').click();
  await page.getByRole('checkbox', { name: /Late Comer/ }).check();
  await call('DELETE', `${base(t)}/groups/${id}`, t.token);
  await page.getByRole('button', { name: 'Add 1 Member' }).click();
  await expect(page.getByText('Group not found').first()).toBeVisible();
});

test('G-E2E-12 an ordinary member cannot open the Groups page', async ({ page }) => {
  const t = await tenant();
  const guest = await account();
  const invite = await call('POST', `${base(t)}/invites`, t.token, {});
  await call('POST', `/v1/invites/${invite.token}/accept`, guest.token, {});
  await signIn(page, guest);
  await page.goto('/app/groups');
  await expect(page.getByRole('button', { name: 'Create Group' })).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/app\/groups/);
});

test('G-E2E-13 no horizontal overflow on a 375px screen', async ({ page }) => {
  const t = await tenant();
  await makeGroup(t, 'A rather long group name that has to fit on a narrow phone screen ok', [await person(t, 'Narrow Screen')]);
  await page.setViewportSize({ width: 375, height: 760 });
  await openGroups(page, t);
  await expect(page.getByText('1 member', { exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('G-E2E-14 icon buttons have accessible names', async ({ page }) => {
  const t = await tenant();
  await makeGroup(t, 'Named', [await person(t, 'Ngozi Uche')]);
  await openGroups(page, t);
  await expect(page.getByRole('button', { name: 'Delete group Named' })).toBeVisible();
  await card(page, 'Named').click();
  await expect(page.getByRole('button', { name: 'Remove Ngozi Uche from group' })).toBeVisible();
});

test('G-E2E-15 a too-long description is explained inline, then can be corrected', async ({ page }) => {
  const t = await tenant();
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && GROUPS_URL.test(r.url())) posts += 1; });
  await openGroups(page, t);
  await createButton(page).click();
  await page.getByLabel('Group Name *').fill('Wordy');
  await page.getByLabel('Description (optional)').fill('x'.repeat(301));
  await submitCreate(page).click();
  await expect(page.getByText('Description must be at most 300 characters')).toBeVisible();
  expect(posts).toBe(0);

  await page.getByLabel('Description (optional)').fill('x'.repeat(300));
  await submitCreate(page).click();
  await expect(card(page, 'Wordy')).toBeVisible();
  expect(await groupsOf(t)).toHaveLength(1);
});
