import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { createRequire } from 'module';
import { randomUUID } from 'crypto';

const require_ = createRequire(import.meta.url);
const env = require_('./stack/env.cjs');
const { Client } = require_('../../backend/node_modules/pg');

async function sql(text: string, params: unknown[] = []) {
  const c = new Client({ connectionString: env.DATABASE_URL });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}

interface Person { userId: string; memberId: string; token: string }
async function newUser(role: string) {
  const userId = randomUUID();
  const email = `e2e-${userId}@kith.test`;
  await sql('INSERT INTO users (id, email, full_name) VALUES ($1,$2,$3)', [userId, email, `E2E ${role}`]);
  const token = `e2e.${Buffer.from(JSON.stringify({ sub: userId, email })).toString('base64url')}.sig`;
  return { userId, token };
}
async function join(ws: string, user: { userId: string; token: string }, role: 'admin' | 'member'): Promise<Person> {
  const [m] = await sql('INSERT INTO workspace_members (workspace_id, user_id, role, display_name) VALUES ($1,$2,$3,$4) RETURNING id', [ws, user.userId, role, `E2E ${role}`]);
  return { ...user, memberId: m.id };
}
const person = async (ws: string, role: 'admin' | 'member') => join(ws, await newUser(role), role);
async function family() {
  const user = await newUser('admin');
  const [w] = await sql("INSERT INTO workspaces (name, base_currency, created_by) VALUES ('E2E family','NGN',$1) RETURNING id", [user.userId]);
  return { ws: w.id as string, admin: await join(w.id, user, 'admin') };
}
async function addMilestone(ws: string, by: string, title: string, type = 'custom', date = '2026-01-01') {
  const [m] = await sql('INSERT INTO milestones (workspace_id, created_by, title, milestone_type, milestone_date) VALUES ($1,$2,$3,$4,$5) RETURNING id', [ws, by, title, type, date]);
  return m.id as string;
}
const addEvent = async (ws: string, by: string, name: string) => (await sql(
  "INSERT INTO containers (workspace_id, created_by, name, container_type, status) VALUES ($1,$2,$3,'event','active') RETURNING id", [ws, by, name]))[0].id as string;

async function signIn(context: BrowserContext, who: Person, ws: string) {
  await context.route('**/v1/auth/refresh', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    headers: { 'access-control-allow-origin': env.APP, 'access-control-allow-credentials': 'true' },
    body: JSON.stringify({ success: true, data: { access_token: who.token, expires_in: 3600 } }),
  }));
  await context.addInitScript(([w]) => {
    localStorage.setItem('kith-auth', JSON.stringify({ state: { hasSession: true }, version: 1 }));
    localStorage.setItem('kith-workspace', JSON.stringify({ state: { activeWorkspaceId: w }, version: 0 }));
    localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now()));
  }, [ws]);
}
const nav = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).first().click();
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes' }).click();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwwZGBgAAB3yBfyKDmncAAAAAElFTkSuQmCC', 'base64');

test('type is chosen on create, survives a title-only edit, and a member sees it', async ({ page, context, browser }) => {
  const { ws, admin } = await family();
  await signIn(context, admin, ws);
  await page.goto('/app/timeline');
  await page.getByRole('button', { name: 'Add Milestone' }).first().click();
  await page.getByLabel('Title *').fill('Our wedding');
  await page.getByLabel('Date *').fill('2026-05-05');
  await page.getByLabel('Type').selectOption('wedding');
  await page.getByRole('button', { name: 'Create Milestone' }).click();
  await expect(page.getByText('💍 Wedding')).toBeVisible();

  await page.getByRole('button', { name: 'Edit milestone' }).click();
  await expect(page.getByLabel('Type')).toHaveValue('wedding');
  await page.getByLabel('Title').fill('Our big day');
  await save(page);
  await expect(page.getByRole('main').getByText('Our big day', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('💍 Wedding')).toBeVisible();
  expect((await sql('SELECT milestone_type FROM milestones WHERE workspace_id=$1', [ws]))[0].milestone_type).toBe('wedding');

  const member = await person(ws, 'member');
  const other = await browser.newContext({ baseURL: env.APP, serviceWorkers: 'block' });
  await signIn(other, member, ws);
  const view = await other.newPage();
  await view.goto('/app/timeline');
  await expect(view.getByText('💍 Wedding')).toBeVisible();
  await expect(view.getByRole('button', { name: 'Edit milestone' })).toHaveCount(0);
  await other.close();
});

test('empty PATCH returns neither a foreign nor a deleted milestone', async ({ request }) => {
  const a = await family();
  const b = await family();
  const foreign = await addMilestone(b.ws, b.admin.memberId, 'B secret');
  const deleted = await addMilestone(a.ws, a.admin.memberId, 'A deleted');
  await sql('UPDATE milestones SET deleted_at = now() WHERE id=$1', [deleted]);
  for (const id of [foreign, deleted]) {
    const res = await request.patch(`${env.API}/v1/workspaces/${a.ws}/milestones/${id}`, { data: {}, headers: { authorization: `Bearer ${a.admin.token}` } });
    expect(res.status()).toBe(404);
    expect(await res.text()).not.toMatch(/secret|A deleted/);
  }
});

test('an uploaded photo loads through a signed URL; a bad file shows why', async ({ page, context, request }) => {
  const { ws, admin } = await family();
  const id = await addMilestone(ws, admin.memberId, 'With photo');
  await signIn(context, admin, ws);
  await page.goto('/app/timeline');

  await page.getByRole('button', { name: 'Add photo' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'family.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: /^Upload/ }).click();
  const img = page.getByRole('img', { name: 'family.png' });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  expect(await img.getAttribute('src')).toContain('/object/sign/');
  const [row] = await sql('SELECT photos FROM milestones WHERE id=$1', [id]);
  expect(row.photos[0].url).toMatch(new RegExp(`^workspaces/${ws}/milestones/${id}/`));
  expect((await request.get(`${env.GATEWAY}/storage/v1/object/public/kith-files/${row.photos[0].url}`)).status()).toBe(400);

  await page.getByRole('button', { name: 'Add photo' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await page.getByRole('button', { name: /^Upload/ }).click();
  await expect(page.getByText(/does not match its declared type/)).toBeVisible();
});

test('all 55 entries sharing one date can be browsed', async ({ page, context }) => {
  const { ws, admin } = await family();
  for (let i = 1; i <= 55; i += 1) await addMilestone(ws, admin.memberId, `Same day #${i}.`);
  await signIn(context, admin, ws);
  await page.goto('/app/timeline');
  await expect(page.getByText('50 events loaded')).toBeVisible();
  await page.getByRole('button', { name: 'Load older' }).click();
  await expect(page.getByText('55 total events')).toBeVisible();
  const titles = await page.getByRole('main').getByText(/^Same day #\d+\.$/).allTextContents();
  expect(new Set(titles).size).toBe(55);
  expect(titles).toHaveLength(55);
  await expect(page.getByRole('button', { name: 'Load older' })).toHaveCount(0);
});

for (const [kind, fail] of [['500', (r: any) => r.fulfill({ status: 500, headers: { 'access-control-allow-origin': env.APP, 'access-control-allow-credentials': 'true' }, contentType: 'application/json', body: '{}' })], ['network failure', (r: any) => r.abort('internetdisconnected')]] as const) {
  test(`a ${kind} shows an error with retry, not an empty timeline`, async ({ page, context }) => {
    const { ws, admin } = await family();
    await addMilestone(ws, admin.memberId, 'Still here');
    await signIn(context, admin, ws);
    let broken = true;
    await page.route('**/timeline**', (route) => (route.request().resourceType() !== 'document' && route.request().url().startsWith(env.API) && broken ? fail(route) : route.fallback()));
    await page.goto('/app/timeline');
    await expect(page.getByText("We couldn't load your timeline")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('No timeline events yet')).toHaveCount(0);
    broken = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('main').getByText('Still here', { exact: true })).toBeVisible();
  });
}

test('completing then archiving an event updates the timeline without a reload', async ({ page, context }) => {
  const { ws, admin } = await family();
  await addEvent(ws, admin.memberId, 'Naming ceremony');
  await addEvent(ws, admin.memberId, 'Never finished');
  await signIn(context, admin, ws);
  page.on('dialog', (d) => d.accept());
  await page.goto('/app/timeline');
  await expect(page.getByText('No timeline events yet')).toBeVisible();
  await page.evaluate(() => { (window as any).noReload = true; });

  await nav(page, 'Events & Pools');
  await page.getByText('Naming ceremony').click();
  await page.getByTitle('Mark as completed').click();
  await page.getByRole('button', { name: 'Complete Container' }).click();
  await expect(page.getByText('Container marked as completed')).toBeVisible();
  await nav(page, 'Timeline');
  await expect(page.getByRole('main').getByText('Naming ceremony', { exact: true })).toBeVisible();

  await nav(page, 'Events & Pools');
  await page.getByText('Naming ceremony').click();
  await page.getByTitle('Archive container').click();
  await expect(page.getByText('Container archived')).toBeVisible();
  await nav(page, 'Timeline');
  await expect(page.getByRole('main').getByText('Naming ceremony', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('main').getByText('Never finished', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).noReload)).toBe(true);
});

test('cancelled edits do not return, and a milestone deleted elsewhere is removed', async ({ page, context }) => {
  const { ws, admin } = await family();
  const id = await addMilestone(ws, admin.memberId, 'Original');
  await signIn(context, admin, ws);
  await page.goto('/app/timeline');
  await expect(page.getByRole('main').getByText('Original', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit milestone' }).click();
  await page.getByLabel('Title').fill('Abandoned');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Edit milestone' }).click();
  await expect(page.getByLabel('Title')).toHaveValue('Original');

  await sql('UPDATE milestones SET deleted_at = now() WHERE id=$1', [id]);
  await page.getByLabel('Title').fill('Too late');
  await save(page);
  await expect(page.getByText('This milestone no longer exists.')).toBeVisible();
  await expect(page.getByRole('main').getByText('Original', { exact: true })).toHaveCount(0);
});

test('dashboard Recent Milestones follows timeline changes immediately', async ({ page, context }) => {
  const { ws, admin } = await family();
  await addMilestone(ws, admin.memberId, 'Old news', 'custom', '2020-01-01');
  await signIn(context, admin, ws);
  page.on('dialog', (d) => d.accept());
  await page.goto('/app/dashboard');
  await expect(page.getByText('Old news')).toBeVisible();

  await nav(page, 'Timeline');
  await page.getByRole('button', { name: 'Add Milestone' }).first().click();
  await page.getByLabel('Title *').fill('Fresh news');
  await page.getByLabel('Date *').fill('2026-06-01');
  await page.getByRole('button', { name: 'Create Milestone' }).click();
  await nav(page, 'Dashboard');
  await expect(page.getByText('Fresh news')).toBeVisible();

  await nav(page, 'Timeline');
  await page.getByRole('button', { name: 'Edit milestone' }).first().click();
  await page.getByLabel('Title').fill('Edited news');
  await save(page);
  await expect(page.getByText('Milestone updated')).toBeVisible();
  await nav(page, 'Dashboard');
  await expect(page.getByText('Edited news')).toBeVisible();

  await nav(page, 'Timeline');
  await page.getByRole('button', { name: 'Delete milestone' }).first().click();
  await expect(page.getByText('Milestone deleted')).toBeVisible();
  await nav(page, 'Dashboard');
  await expect(page.getByText('Old news')).toBeVisible();
  await expect(page.getByText('Edited news')).toHaveCount(0);
});

test('a signing outage hides photos but the timeline and edits keep working', async ({ page, context, request }) => {
  const { ws, admin } = await family();
  const id = await addMilestone(ws, admin.memberId, 'Outage photo');
  const path = `workspaces/${ws}/milestones/${id}/old.png`;
  await sql('UPDATE milestones SET photos = $2::jsonb WHERE id = $1', [id, JSON.stringify([{ url: path, name: 'old.png', size: 1, mime_type: 'image/png' }])]);
  await signIn(context, admin, ws);
  await request.post(`${env.GATEWAY}/__signing?down=1`);
  try {
    await page.goto('/app/timeline');
    await expect(page.getByRole('img', { name: 'old.png: photo unavailable' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit milestone' }).click();
    await page.getByLabel('Title').fill('Saved during outage');
    await save(page);
    await expect(page.getByText('Milestone updated')).toBeVisible();
    await expect(page.getByRole('main').getByText('Saved during outage', { exact: true })).toBeVisible();
  } finally {
    await request.post(`${env.GATEWAY}/__signing?down=0`);
  }
});
