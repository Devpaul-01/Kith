import { test, expect, type Page } from '@playwright/test';
import { API, PNG_1PX, apiToken, contacts, createUser, failNext, objectsOf, openProfile, row } from './fixtures';

const photo = (page: Page, name = 'me.png', buffer: Buffer = PNG_1PX, mimeType = 'image/png') =>
  page.getByLabel('Choose profile photo').setInputFiles({ name, mimeType, buffer });
const avatarImg = (page: Page) => page.getByRole('main').getByRole('img', { name: 'Ada Lovelace' });
const loaded = async (page: Page) =>
  expect.poll(() => avatarImg(page).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
const toast = (page: Page, text: string | RegExp) => expect(page.getByRole('status').filter({ hasText: text }).first()).toBeVisible();

async function uploadOk(page: Page) {
  await photo(page);
  await toast(page, 'Avatar updated');
  await loaded(page);
}

async function addContact(page: Page, value: string, opts: { type?: string; primary?: boolean } = {}) {
  await page.getByRole('button', { name: 'Add Contact' }).first().click();
  const dlg = page.getByRole('dialog');
  if (opts.type) await dlg.getByLabel('Contact Type').selectOption(opts.type);
  await dlg.getByLabel('Value').fill(value);
  if (opts.primary) await dlg.getByLabel('Set as primary contact').check();
  await dlg.getByRole('button', { name: 'Add Contact' }).click();
  await expect(dlg).toBeHidden();
}
const contactsTab = (page: Page) => page.getByRole('button', { name: 'Contacts', exact: true }).click();

test.describe('A. avatar update (PROF-01, PROF-06)', () => {
  test('upload → save → shown → survives reload → database holds the path', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await uploadOk(page);
    const stored = (await row(request, u.id)).avatar_url as string;
    expect(stored).toMatch(new RegExp(`^users/${u.id}/avatars/`));
    await expect(avatarImg(page)).toHaveAttribute('src', /\/storage\/v1\/object\/sign\//);
    await page.reload();
    await loaded(page);
  });
});

test.describe('B. avatar failure recovery', () => {
  test('wrong file type is refused and nothing is uploaded', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await photo(page, 'a.pdf', Buffer.from('%PDF-1.4'), 'application/pdf');
    await toast(page, 'Choose a JPG, PNG or WebP image.');
    expect(await objectsOf(request, u.id)).toHaveLength(0);
  });

  test('a file that only claims to be a PNG is rejected by the server and removed', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await photo(page, 'fake.png', Buffer.from('<script>alert(1)</script>'));
    await toast(page, /must be a JPG, PNG or WebP/);
    expect((await row(request, u.id)).avatar_url).toBeNull();
    expect(await objectsOf(request, u.id)).toHaveLength(0);
  });

  test('interrupted upload keeps the previous photo', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await uploadOk(page);
    const before = (await row(request, u.id)).avatar_url;
    await page.route('**/object/upload/sign/**', (r) => r.abort('connectionreset'));
    await photo(page);
    await toast(page, 'Upload failed. Check your connection and try again.');
    expect((await row(request, u.id)).avatar_url).toBe(before);
    await loaded(page);
  });

  test('database failure after upload keeps the previous photo and leaves no orphan', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await uploadOk(page);
    const before = (await row(request, u.id)).avatar_url as string;
    await failNext(request, 'save-profile');
    await photo(page);
    await expect(page.getByText(/Could not save the file/)).toBeVisible();
    expect((await row(request, u.id)).avatar_url).toBe(before);
    expect(await objectsOf(request, u.id)).toEqual([`kith-files-e2e/${before}`]);
    await page.reload();
    await loaded(page);
  });

  test('repeated changes leave exactly one stored file', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    const seen: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      await photo(page, `p${i}.png`);
      await expect.poll(async () => (await row(request, u.id)).avatar_url).not.toBe(seen.at(-1) ?? null);
      seen.push((await row(request, u.id)).avatar_url);
      await expect(page.getByRole('button', { name: 'Change photo' })).toBeEnabled();
    }
    await expect.poll(async () => objectsOf(request, u.id)).toEqual([`kith-files-e2e/${seen.at(-1)}`]);
  });

  test('another user\'s path, a foreign URL and a javascript: URL are refused by the API', async ({ request }) => {
    const a = await createUser(request);
    const b = await createUser(request);
    const token = await apiToken(request, b);
    for (const avatar_url of [`users/${a.id}/avatars/1.png`, 'https://evil.example/x.png', 'javascript:alert(1)']) {
      const res = await request.patch(`${API}/v1/auth/profile`, { data: { avatar_url }, headers: { Authorization: `Bearer ${token}` } });
      expect(res.status()).toBe(400);
    }
    expect((await row(request, b.id)).avatar_url).toBeNull();
  });
});

test.describe('C. contact editing (PROF-09)', () => {
  test('edit updates the original record, with no duplicate, and persists', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await contactsTab(page);
    await addContact(page, '8012345678');
    const [original] = await contacts(request, u.id);

    await page.getByRole('button', { name: 'Edit Phone contact 8012345678' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Value').fill('8099999999');
    await dlg.getByRole('button', { name: 'Save Changes' }).click();
    await toast(page, 'Contact updated');

    const after = await contacts(request, u.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: original.id, value: '8099999999' });
    await page.reload();
    await contactsTab(page);
    await expect(page.getByText('8099999999')).toBeVisible();
    await expect(page.getByText('8012345678')).toHaveCount(0);
  });
});

test.describe('D. primary contacts (PROF-03, PROF-08)', () => {
  test('exactly one primary per type, each type independent', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await contactsTab(page);
    await addContact(page, '111', { primary: true });
    await addContact(page, '222', { primary: true });
    await addContact(page, '333', { type: 'whatsapp', primary: true });
    let rows = await contacts(request, u.id);
    expect(rows.filter((r) => r.is_primary).map((r) => r.value).sort()).toEqual(['222', '333']);

    await page.getByRole('button', { name: 'Edit Phone contact 111' }).click();
    await page.getByRole('dialog').getByLabel('Set as primary contact').check();
    await page.getByRole('dialog').getByRole('button', { name: 'Save Changes' }).click();
    await toast(page, 'Contact updated');
    rows = await contacts(request, u.id);
    expect(rows.filter((r) => r.is_primary).map((r) => r.value).sort()).toEqual(['111', '333']);
    await expect(page.getByText('Primary', { exact: true })).toHaveCount(2);
  });
});

test.describe('E. contact validation (PROF-02, PROF-04)', () => {
  test('the dialog refuses blank and duplicate values with visible messages', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await contactsTab(page);
    await addContact(page, '111');
    await page.getByRole('button', { name: 'Add Contact' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Value').fill('   ');
    await dlg.getByRole('button', { name: 'Add Contact' }).click();
    await expect(dlg.getByRole('alert')).toHaveText('Enter a value');
    await dlg.getByLabel('Value').fill('111');
    await dlg.getByRole('button', { name: 'Add Contact' }).click();
    await expect(dlg.getByRole('alert')).toHaveText('You already have this contact.');
    expect(await contacts(request, u.id)).toHaveLength(1);
  });

  test('the API refuses bad types, long values, duplicates and two primaries, storing nothing', async ({ request }) => {
    const u = await createUser(request);
    const headers = { Authorization: `Bearer ${await apiToken(request, u)}` };
    const phone = (value: string, is_primary = false) => ({ type: 'phone', value, is_primary });
    for (const data of [{ type: 'myspace', value: 'x' }, phone(''), phone('   '), phone('x'.repeat(201))]) {
      expect((await request.post(`${API}/v1/auth/contacts`, { data, headers })).status()).toBe(400);
    }
    for (const list of [[phone('1'), phone('1')], [phone('1', true), phone('2', true)]]) {
      expect((await request.patch(`${API}/v1/auth/contacts`, { data: { contacts: list }, headers })).status()).toBe(400);
    }
    expect(await contacts(request, u.id)).toHaveLength(0);
  });
});

test.describe('F. profile form (PROF-05, PROF-10, PROF-12)', () => {
  test('stored values show, including a legacy country name and UTC', async ({ page, request }) => {
    const u = await createUser(request, { country_of_residence: 'Nigeria', timezone: 'UTC' });
    await openProfile(page, u);
    await expect(page.getByLabel('Country of Residence')).toHaveValue('NG');
    await expect(page.getByLabel('Timezone')).toHaveValue('UTC');
    await page.getByLabel('Full Name').fill('Ada King');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await toast(page, 'Profile updated');
    expect(await row(request, u.id)).toMatchObject({ full_name: 'Ada King', country_of_residence: 'Nigeria', timezone: 'UTC' });
  });

  test('name, bio limit, country and timezone save and persist', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await page.getByLabel('Full Name').fill('A');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Name must be at least 2 characters')).toBeVisible();

    await page.getByLabel('Full Name').fill('Ada King');
    await page.getByLabel('Bio').fill('x'.repeat(501)); // the browser enforces maxlength
    await expect(page.getByText('500/500 characters')).toBeVisible();
    await page.getByLabel('Country of Residence').selectOption('GH');
    await page.getByLabel('Timezone').selectOption('Africa/Accra');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await toast(page, 'Profile updated');
    await page.reload();
    await expect(page.getByLabel('Full Name')).toHaveValue('Ada King');
    await expect(page.getByLabel('Country of Residence')).toHaveValue('GH');
    await expect(page.getByLabel('Timezone')).toHaveValue('Africa/Accra');
    expect((await row(request, u.id)).bio).toHaveLength(500);
  });
});

test.describe('G. accessibility (PROF-11)', () => {
  test('named buttons, keyboard operation, visible focus, announced errors', async ({ page, request }) => {
    const u = await createUser(request);
    await openProfile(page, u);
    await contactsTab(page);
    await addContact(page, '111');
    const edit = page.getByRole('button', { name: 'Edit Phone contact 111' });
    await page.getByRole('button', { name: 'Add Contact' }).focus();
    await page.keyboard.press('Tab');
    await expect(edit).toBeFocused();
    expect(await edit.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByLabel('Value').fill('');
    await page.keyboard.press('Enter');
    const value = page.getByRole('dialog').getByLabel('Value');
    await expect(value).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('Enter a value');
    await page.keyboard.press('Escape');
    await edit.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Delete Phone contact 111' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete contact' }).click();
    await toast(page, 'Contact deleted');
    expect(await contacts(request, u.id)).toHaveLength(0);
  });
});

test.describe('H. ownership isolation', () => {
  test('user B cannot read, edit or delete user A\'s contact', async ({ request }) => {
    const a = await createUser(request);
    const b = await createUser(request);
    const aHeaders = { Authorization: `Bearer ${await apiToken(request, a)}` };
    const bHeaders = { Authorization: `Bearer ${await apiToken(request, b)}` };
    await request.post(`${API}/v1/auth/contacts`, { data: { type: 'phone', value: 'secret', is_primary: true }, headers: aHeaders });
    await request.post(`${API}/v1/auth/contacts`, { data: { type: 'phone', value: 'own' }, headers: bHeaders });
    const [target] = await contacts(request, a.id);

    expect((await request.patch(`${API}/v1/auth/contacts/${target.id}`, { data: { value: 'hijack' }, headers: bHeaders })).status()).toBe(404);
    expect((await request.delete(`${API}/v1/auth/contacts/${target.id}`, { headers: bHeaders })).status()).toBe(404);
    const bList = await (await request.get(`${API}/v1/auth/contacts`, { headers: bHeaders })).json();
    expect(JSON.stringify(bList)).not.toContain('secret');
    expect(await contacts(request, a.id)).toEqual([expect.objectContaining({ value: 'secret', is_primary: true })]);
  });

  test('mobile width: no horizontal overflow', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const u = await createUser(request);
    await openProfile(page, u);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('logged-out visitors are sent to login', async ({ page }) => {
    await page.goto('/app/settings/profile');
    await expect(page).toHaveURL(/\/login/);
  });
});
