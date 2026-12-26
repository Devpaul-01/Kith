// The Members journeys from the feature audit, against the real app, API and database.
// Every run creates its own users and workspaces, so nothing is shared or cleaned up.
import { test, expect, type Page, type Browser } from '@playwright/test';
import { logInViaUi } from './helpers';

const API = process.env.E2E_API_URL || 'http://localhost:3000';
const run = Date.now().toString(36);
let n = 0;
// The API rate-limits per client IP; give each caller its own.
const ip = () => `10.77.${Math.floor(Math.random() * 250)}.${(n++ % 250) + 1}`;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  return { status: res.status, data: json.data, error: json.error };
}

interface Person { email: string; password: string; token: string; name: string; id: string }

async function person(name: string): Promise<Person> {
  const email = `e2e+members-${run}-${n++}@example.test`;
  const password = 'SecurePass123!';
  const res = await call('POST', '/v1/auth/signup', undefined, { email, password, full_name: name, country_of_residence: 'Nigeria' });
  expect(res.status, JSON.stringify(res.error)).toBeLessThan(300);
  return { email, password, name, token: res.data.access_token, id: '' };
}

const members = async (ws: string, token: string) =>
  (await call('GET', `/v1/workspaces/${ws}/members`, token)).data.members as any[];
const invite = async (ws: string, token: string) =>
  (await call('POST', `/v1/workspaces/${ws}/invites`, token, {})).data.token as string;

/** A workspace with its admin and one ordinary member, both with real logins. */
async function family(label: string) {
  const admin = await person(`Ada ${label}`);
  const created = await call('POST', '/v1/workspaces', admin.token, { name: `${label} Family`, base_currency: 'NGN' });
  const ws: string = created.data.workspace?.id ?? created.data.id;
  const member = await person(`Bola ${label}`);
  expect((await call('POST', `/v1/invites/${await invite(ws, admin.token)}/accept`, member.token, {})).status).toBeLessThan(300);
  const list = await members(ws, admin.token);
  admin.id = list.find((m) => m.role === 'admin').id;
  member.id = list.find((m) => m.role === 'member').id;
  return { ws, admin, member, path: `/v1/workspaces/${ws}/members` };
}

async function signIn(page: Page, who: Person) {
  const address = ip();
  await page.route(`${API}/**`, (route) => route.fallback({ headers: { ...route.request().headers(), 'x-forwarded-for': address } }));
  await logInViaUi(page, who);
  await expect(page).toHaveURL(/\/app\/dashboard/, { timeout: 15_000 });
}

/** Client-side navigation, keeping the signed-in session. */
async function goTo(page: Page, path: string) {
  await page.goto(path);
  await expect(page).toHaveURL(new RegExp(path));
}

async function separateBrowser(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}) {
  return (await browser.newContext(options)).newPage();
}

test.describe('Members', () => {
  test('1. an admin adds a member without a date of birth', async ({ page }) => {
    const f = await family('One');
    await signIn(page, f.admin);
    await goTo(page, '/app/members');
    await page.getByRole('button', { name: 'Add Member' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Display Name *').fill('Baby One');
    await dialog.getByRole('button', { name: 'Add Member' }).click();
    await expect(page.getByText('Member added successfully')).toBeVisible();
    await expect(page.getByRole('link', { name: /Baby One/ })).toBeVisible();
    await expect(page.getByText(/3 total · 1 admins/)).toBeVisible();
  });

  test('2. a member edits their own allowed fields', async ({ page }) => {
    const f = await family('Two');
    await signIn(page, f.member);
    await goTo(page, `/app/members/${f.member.id}`);
    await page.getByTitle('Edit member').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Role')).toHaveCount(0);
    await dialog.getByLabel('Display Name').fill('Bola Renamed');
    await dialog.getByLabel('Relationship to Head').fill('Cousin');
    await dialog.getByLabel('Date of Birth').fill('1991-03-02');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Member updated successfully')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bola Renamed' })).toBeVisible();
    const saved = (await call('GET', `${f.path}/${f.member.id}`, f.admin.token)).data.member;
    expect(saved).toMatchObject({ display_name: 'Bola Renamed', relationship_to_head: 'Cousin', date_of_birth: '1991-03-02', role: 'member' });
  });

  test('3. an admin views a member of their own workspace', async ({ page }) => {
    const f = await family('Three');
    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    await expect(page.getByRole('heading', { name: f.member.name })).toBeVisible();
    await expect(page.getByText('Joined', { exact: true })).toBeVisible();
    await expect(page.getByText(/invalid date/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Profile History' }).click();
    await expect(page.getByText('No profile changes recorded yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Contributions', exact: true }).click();
    await expect(page.getByText('Total Paid')).toBeVisible();
  });

  test("4 and 5. another workspace's member history and contributions are not readable", async ({ page }) => {
    const mine = await family('Four');
    const theirs = await family('Five');
    await call('PATCH', `${theirs.path}/${theirs.member.id}`, theirs.admin.token, { admin_notes: 'private to Five' });

    for (const sub of ['profile-history', 'contribution-summary', '']) {
      const res = await call('GET', `${mine.path}/${theirs.member.id}${sub ? `/${sub}` : ''}`, mine.admin.token);
      expect(res.status, sub).toBe(404);
      expect(JSON.stringify(res)).not.toContain('private to Five');
    }

    await signIn(page, mine.admin);
    await page.goto(`/app/members/${theirs.member.id}`);
    await expect(page.getByText('Member not found.')).toBeVisible();
    await expect(page.getByText(theirs.member.name)).toHaveCount(0);
  });

  test('6. a removed member can accept a new invitation', async ({ page }) => {
    const f = await family('Six');
    expect((await call('DELETE', `${f.path}/${f.member.id}`, f.admin.token)).status).toBeLessThan(300);
    const token = await invite(f.ws, f.admin.token);

    await page.goto('/login');
    await logInViaUi(page, f.member);
    await expect(page).toHaveURL(/\/workspace\/create/, { timeout: 15_000 });
    await page.goto(`/invite/${token}`);
    await page.getByRole('button', { name: 'Accept Invitation' }).click();
    await expect(page.getByText(/Joined Six Family/)).toBeVisible();

    const back = (await members(f.ws, f.admin.token)).find((m) => m.id === f.member.id);
    expect(back).toMatchObject({ role: 'member', is_active: true });
  });

  test('7. admins demoting and removing each other at once leave one usable admin', async () => {
    const f = await family('Seven');
    for (let round = 0; round < 6; round++) {
      // Put both back to being admins, using whichever one still is.
      const before = await members(f.ws, (await call('GET', f.path, f.admin.token)).status === 200 ? f.admin.token : f.member.token);
      const admins = before.filter((m) => m.role === 'admin');
      if (admins.length < 2) {
        const [left] = admins;
        const [actor, other] = left.id === f.admin.id ? [f.admin, f.member] : [f.member, f.admin];
        if (!before.some((m) => m.id === other.id)) break; // the last round removed them
        expect((await call('PATCH', `${f.path}/${other.id}`, actor.token, { role: 'admin' })).status).toBe(200);
      }
      const removing = round === 5;
      const results = await Promise.all([
        call('PATCH', `${f.path}/${f.member.id}`, f.admin.token, { role: 'member' }),
        removing
          ? call('DELETE', `${f.path}/${f.admin.id}`, f.member.token)
          : call('PATCH', `${f.path}/${f.admin.id}`, f.member.token, { role: 'member' }),
      ]);
      expect(results.filter((r) => r.status < 300).length, JSON.stringify(results)).toBeLessThanOrEqual(1);

      const asAdmin = await call('GET', f.path, f.admin.token);
      const view = asAdmin.status === 200 ? asAdmin : await call('GET', f.path, f.member.token);
      const usable = (view.data.members as any[]).filter((m) => m.role === 'admin' && m.is_active !== false);
      expect(usable.length, `round ${round}`).toBeGreaterThanOrEqual(1);
    }
  });

  test('8. a concurrent edit is not silently overwritten', async ({ page }) => {
    const f = await family('Eight');
    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    await page.getByTitle('Edit member').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Display Name').fill('Mine');

    expect((await call('PATCH', `${f.path}/${f.member.id}`, f.member.token, { display_name: 'Theirs' })).status).toBe(200);
    await dialog.getByRole('button', { name: 'Save Changes' }).click();

    await expect(dialog.getByText(/someone else changed this member/i)).toBeVisible();
    await expect(dialog.getByLabel('Display Name')).toHaveValue('Theirs');
    await expect(page.getByText('Member updated successfully')).toHaveCount(0);
    expect((await call('GET', `${f.path}/${f.member.id}`, f.admin.token)).data.member.display_name).toBe('Theirs');
  });

  test('9. removing a member updates both screens', async ({ page, browser }) => {
    const f = await family('Nine');
    const theirs = await separateBrowser(browser);
    await signIn(theirs, f.member);
    await signIn(page, f.admin);

    await goTo(page, `/app/members/${f.member.id}`);
    await page.getByTitle('Remove member').click();
    await page.getByRole('button', { name: 'Remove Member', exact: true }).click();
    await expect(page.getByText('Member removed')).toBeVisible();
    await expect(page).toHaveURL(/\/app\/members$/);
    await expect(page.getByText(/1 total · 1 admins/)).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(f.member.name) })).toHaveCount(0);

    await theirs.goto('/app/members');
    await expect(theirs).toHaveURL(/\/workspace\/select/, { timeout: 15_000 });
    await expect(theirs.getByRole('alert')).toContainText(/no longer have access/i);
    await expect(theirs.getByText(/invite your first member/i)).toHaveCount(0);
    await theirs.context().close();
  });

  test('10. member rows work from the keyboard', async ({ page }) => {
    const f = await family('Ten');
    await signIn(page, f.admin);
    await goTo(page, '/app/members');
    const row = page.getByRole('link', { name: new RegExp(f.member.name) });
    await expect(row).toBeVisible();
    await page.getByPlaceholder('Search members...').focus();
    for (let i = 0; i < 10 && !(await row.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/app/members/${f.member.id}$`));
  });

  test('11. a date of birth reads the same in every time zone', async ({ browser }) => {
    const f = await family('Eleven');
    await call('PATCH', `${f.path}/${f.member.id}`, f.admin.token, { date_of_birth: '1990-05-14' });
    for (const timezoneId of ['America/Los_Angeles', 'UTC', 'Pacific/Auckland']) {
      const page = await separateBrowser(browser, { timezoneId });
      await signIn(page, f.admin);
      await goTo(page, `/app/members/${f.member.id}`);
      await expect(page.getByText('May 14, 1990'), timezoneId).toBeVisible();
      await page.getByTitle('Edit member').click();
      await expect(page.getByRole('dialog').getByLabel('Date of Birth')).toHaveValue('1990-05-14');
      await page.context().close();
    }
  });

  test('12. a failed save or removal is not reported as a success', async ({ page }) => {
    const f = await family('Twelve');
    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    await page.route(`**/v1/workspaces/${f.ws}/members/${f.member.id}`, (route) =>
      ['PATCH', 'DELETE'].includes(route.request().method())
        ? route.fulfill({
          status: 500, contentType: 'application/json',
          headers: { 'access-control-allow-origin': new URL(page.url()).origin, 'access-control-allow-credentials': 'true' },
          body: JSON.stringify({ success: false, error: { message: 'The server could not do that' } }),
        })
        : route.fallback());

    await page.getByTitle('Edit member').click();
    await page.getByRole('dialog').getByLabel('Display Name').fill('Never Saved');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('The server could not do that').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('Member updated successfully')).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByTitle('Remove member').click();
    await page.getByRole('button', { name: 'Remove Member', exact: true }).click();
    await expect(page.getByText('The server could not do that').first()).toBeVisible();
    await expect(page.getByText('Member removed')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(f.member.id));
  });

  test('13. Add Member shows the manager it will save', async ({ page }) => {
    const f = await family('Thirteen');
    await signIn(page, f.admin);
    await goTo(page, '/app/members');
    await page.getByRole('button', { name: 'Add Member' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Managed By').locator('option:checked')).toContainText(/You|Ada Thirteen/);
    await dialog.getByLabel('Display Name *').fill('Baby Thirteen');
    await dialog.getByRole('button', { name: 'Add Member' }).click();
    await expect(page.getByText('Member added successfully')).toBeVisible();

    await page.getByRole('link', { name: /Baby Thirteen/ }).click();
    await expect(page.getByText('Managed By').locator('..')).toContainText(f.admin.name);
  });

  test('14. an admin edits a member who has no login', async ({ page }) => {
    const f = await family('Fourteen');
    const added = await call('POST', f.path, f.admin.token, { display_name: 'Gran Fourteen' });
    expect(added.status, JSON.stringify(added.error)).toBe(201);
    const gran = (await members(f.ws, f.admin.token)).find((m) => m.display_name === 'Gran Fourteen');

    await signIn(page, f.admin);
    await goTo(page, `/app/members/${gran.id}`);
    await page.getByTitle('Edit member').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Role')).toBeDisabled();
    await expect(dialog.getByText('No login, so they cannot be an admin.')).toBeVisible();
    await expect(dialog.getByLabel('Managed By (Admin)')).toHaveValue(f.admin.id);
    await dialog.getByLabel('Display Name').fill('Grandma Fourteen');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Member updated successfully')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Grandma Fourteen' })).toBeVisible();
    await page.getByRole('button', { name: 'Profile History' }).click();
    await expect(page.getByText(/Gran Fourteen/).first()).toBeVisible();
  });

  test('15. deactivating and reactivating a member shows up in Activities', async ({ page }) => {
    const f = await family('Fifteen');
    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    for (const status of ['Inactive', 'Active']) {
      await page.getByTitle('Edit member').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Status').selectOption({ label: status });
      await dialog.getByRole('button', { name: 'Save Changes' }).click();
      await expect(dialog).toHaveCount(0);
    }
    await goTo(page, '/app/activities');
    const log = page.getByRole('main');
    await expect(log.getByText(/deactivated/i).first()).toBeVisible();
    await expect(log.getByText(/reactivated/i).first()).toBeVisible();
  });

  test("16. removing an admin hands over their members and cancels their invite links", async ({ page, browser }) => {
    const f = await family('Sixteen');
    expect((await call('PATCH', `${f.path}/${f.member.id}`, f.admin.token, { role: 'admin' })).status).toBe(200);
    expect((await call('POST', f.path, f.member.token, { display_name: 'Ward Sixteen' })).status).toBe(201);
    const link = await invite(f.ws, f.member.token);
    const ward = (await members(f.ws, f.admin.token)).find((m) => m.display_name === 'Ward Sixteen');

    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    await page.getByTitle('Remove member').click();
    await page.getByRole('button', { name: 'Remove Member', exact: true }).click();
    await expect(page.getByText('Member removed')).toBeVisible();

    await page.getByRole('link', { name: /Ward Sixteen/ }).click();
    await expect(page).toHaveURL(new RegExp(ward.id));
    await expect(page.getByText('Managed By').locator('..')).toContainText(f.admin.name);

    const visitor = await separateBrowser(browser);
    await visitor.goto(`/invite/${link}`);
    await expect(visitor.getByText('This invite link is invalid or has expired.')).toBeVisible();
    await visitor.context().close();
  });

  test('17. a contribution with no target is not shown as paid or pending', async ({ page }) => {
    const f = await family('Seventeen');
    const created = await call('POST', `/v1/workspaces/${f.ws}/containers`, f.admin.token, {
      name: 'Open Collection', container_type: 'event', enable_money: true,
    });
    expect(created.status, JSON.stringify(created.error)).toBeLessThan(300);
    const container = created.data.container ?? created.data;
    const joined = await call('POST', `/v1/workspaces/${f.ws}/containers/${container.id}/participants`, f.admin.token, {
      participants: [{ workspace_member_id: f.member.id, money_enabled: true }],
    });
    expect(joined.status, JSON.stringify(joined.error)).toBeLessThan(300);

    await signIn(page, f.admin);
    await goTo(page, `/app/members/${f.member.id}`);
    await page.getByRole('button', { name: 'Contributions', exact: true }).click();
    await expect(page.getByText('Open Collection')).toBeVisible();
    await expect(page.getByText('No target')).toBeVisible();
    await expect(page.getByText(/^(paid|pending)$/)).toHaveCount(0);
  });
});
