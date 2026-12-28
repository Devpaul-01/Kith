// Activities (audit log) end-to-end journeys against the real stack: browser -> Vite app ->
// Express API -> Supabase-compatible REST + Auth -> Postgres. See docs/e2e-local-setup.md.
//
// Accounts and workspaces are created through the real API; every Activities interaction
// happens in the browser. Nothing is mocked except the one fault-injection test, which
// makes the list request fail on purpose.
//
// Optional: E2E_DATABASE_URL (a psql connection string for the SAME database) enables the
// large-export tests, which bulk-insert history that would take hours to create by hand.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { logInViaUi } from './helpers';

const API = process.env.E2E_API_URL || 'http://localhost:3000';
const DB_URL = process.env.E2E_DATABASE_URL;
const PASSWORD = 'SecurePass123!';
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

interface Account { email: string; password: string; token: string; name: string }
interface Workspace { id: string; name: string; adminMemberId: string }

async function call(request: APIRequestContext, method: 'get' | 'post' | 'patch' | 'delete', path: string, token?: string, data?: unknown) {
  const res = await request[method](`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, data: data as object | undefined });
  const body = await res.json().catch(() => null);
  return { status: res.status(), body };
}
async function ok(request: APIRequestContext, ...args: [Parameters<typeof call>[1], string, string?, unknown?]) {
  const res = await call(request, ...args);
  expect(res.status, `${args[0].toUpperCase()} ${args[1]} -> ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body?.data;
}

async function createAccount(request: APIRequestContext, name: string): Promise<Account> {
  const email = `e2e+${stamp()}@example.test`;
  await ok(request, 'post', '/v1/auth/signup', undefined, { email, password: PASSWORD, full_name: name, country_of_residence: 'Nigeria' });
  const session = await ok(request, 'post', '/v1/auth/login', undefined, { email, password: PASSWORD });
  return { email, password: PASSWORD, token: session.access_token, name };
}

async function createWorkspace(request: APIRequestContext, admin: Account, name: string): Promise<Workspace> {
  const data = await ok(request, 'post', '/v1/workspaces', admin.token, { name, base_currency: 'NGN' });
  return { id: data.workspace.id, name, adminMemberId: data.member.id };
}

/** A second real person joins through the real invite flow (this itself is an activity). */
async function join(request: APIRequestContext, admin: Account, ws: Workspace, name: string) {
  const account = await createAccount(request, name);
  const created = await ok(request, 'post', `/v1/workspaces/${ws.id}/invites`, admin.token, {});
  const token = created.invite?.token ?? created.token;
  const accepted = await ok(request, 'post', `/v1/invites/${token}/accept`, account.token, {});
  const members = await ok(request, 'get', `/v1/workspaces/${ws.id}/members`, admin.token);
  const memberId = accepted?.member?.id ?? members.members.find((m: { display_name: string }) => m.display_name === name).id;
  return { account, memberId: memberId as string };
}

async function openActivities(page: Page, who: Account, workspaceName?: string) {
  await logInViaUi(page, who);
  if (workspaceName) {
    // More than one workspace: the app asks which one to open first.
    await page.waitForURL(/\/workspace\/select/);
    await page.getByRole('button', { name: new RegExp(workspaceName) }).first().click();
  }
  await page.waitForURL(/\/app\//);
  await page.goto('/app/activities');
  await expect(page.getByRole('heading', { name: 'Activities', level: 1 })).toBeVisible();
}

const log = (page: Page) => page.getByRole('list', { name: 'Activity log' });
const items = (page: Page) => log(page).getByRole('listitem');
const itemFor = (page: Page, title: string) => items(page).filter({ has: page.getByText(title, { exact: true }) });
// Anchored at both ends: the workspace switcher button shows the workspace name.
const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filters( \(\d+ active\))?$/ });
const localToday = (page: Page, addDays = 0) => page.evaluate((n) => {
  const d = new Date(); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}, addDays);

function sql(statement: string) {
  execFileSync('psql', [DB_URL!, '-v', 'ON_ERROR_STOP=1', '-qc', statement]);
}

async function downloadCsv(page: Page): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Export' }).click()]);
  return readFileSync((await download.path())!, 'utf8');
}

// CI serves a production build, whose service worker would otherwise sit between the page
// and page.route() in the fault-injection journey.
test.use({ serviceWorkers: 'block' });

test.describe('Activities', () => {
  test('changes made across Kith show up with who, what and what kind (ACT-05, ACT-06, ACT-07)', async ({ page, request }) => {
    const admin = await createAccount(request, 'Adaeze Admin');
    const ws = await createWorkspace(request, admin, `Feed ${stamp()}`);
    const pat = await join(request, admin, ws, 'Promotee Pat');
    const chidi = await join(request, admin, ws, 'Chidi Leaver');

    await ok(request, 'patch', `/v1/workspaces/${ws.id}/members/${pat.memberId}`, admin.token, { role: 'admin' });
    const group = await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'The Elders', member_ids: [] });
    await ok(request, 'delete', `/v1/workspaces/${ws.id}/groups/${group.group.id}`, admin.token);
    // A permanent delete of someone with history is refused and must leave no trace (ACT-07).
    const forced = await call(request, 'delete', `/v1/workspaces/${ws.id}/members/${chidi.memberId}?force=true`, admin.token);
    expect(forced.status).toBe(409);

    await openActivities(page, admin);
    await expect(itemFor(page, 'Member Removed')).toHaveCount(0);
    await expect(itemFor(page, 'Member Joined')).toHaveCount(2); // AF-1: joins used to be invisible
    // Chidi now has history (joining), which is why the permanent delete above was refused.

    const role = itemFor(page, 'Member Role Changed');
    await expect(role).toHaveCount(1);
    await expect(role).toContainText('by Adaeze Admin · Member');
    await expect(role.getByRole('definition')).toHaveText(['Promotee Pat', 'member', 'admin']);

    const deleted = itemFor(page, 'Group Deleted');
    await expect(deleted).toContainText('by Adaeze Admin · Group');
    await expect(deleted.getByRole('definition')).toHaveText(['The Elders']);

    // Remove Chidi normally, then reload: exactly one entry, naming them.
    await ok(request, 'delete', `/v1/workspaces/${ws.id}/members/${chidi.memberId}`, admin.token);
    await page.reload();
    await expect(itemFor(page, 'Member Removed')).toHaveCount(1);
    await expect(itemFor(page, 'Member Removed').getByRole('definition')).toHaveText(['Chidi Leaver']);
  });

  test('the feed is current when you come back to it from another page', async ({ page, request }) => {
    const admin = await createAccount(request, 'Fresh Admin');
    const ws = await createWorkspace(request, admin, `Fresh ${stamp()}`);
    await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'First Group', member_ids: [] });
    await openActivities(page, admin);
    await expect(items(page)).toHaveCount(1);

    await page.getByRole('link', { name: 'Dashboard' }).first().click();
    await page.waitForURL(/\/app\/dashboard/);
    await expect(page.getByRole('heading', { name: 'Activities', level: 1 })).toHaveCount(0); // really left the page
    await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'Second Group', member_ids: [] });
    await page.getByRole('link', { name: 'Activities' }).first().click();

    await expect(items(page)).toHaveCount(2);
  });

  test('every action is filterable, and a removed member can be chosen as actor (ACT-09, ACT-10)', async ({ page, request }) => {
    const admin = await createAccount(request, 'Filter Admin');
    const ws = await createWorkspace(request, admin, `Filters ${stamp()}`);
    const gone = await join(request, admin, ws, 'Gone Gbenga');
    await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'Cousins', member_ids: [] });
    await ok(request, 'delete', `/v1/workspaces/${ws.id}/members/${gone.memberId}`, admin.token);

    await openActivities(page, admin);
    await filtersButton(page).click();

    const action = page.getByLabel('Action');
    for (const label of ['Member Invited', 'Member Joined', 'Member Role Changed', 'Group Deleted', 'Contribution Rejected', 'Container Restored']) {
      await expect(action.locator('option', { hasText: label })).toHaveCount(1);
    }

    await page.getByLabel('Actor').selectOption({ label: 'Gone Gbenga (removed)' });
    await expect(items(page)).toHaveCount(1);
    await expect(itemFor(page, 'Member Joined')).toContainText('by Gone Gbenga');

    await page.getByLabel('Actor').selectOption({ label: 'All Actors' });
    await action.selectOption({ label: 'Group Created' });
    await expect(items(page)).toHaveCount(1);
    await expect(items(page)).toContainText('Cousins');
  });

  test('a filter applied on page 2 starts from page 1, and stays visible when the panel is closed (ACT-11, ACT-13)', async ({ page, request }) => {
    const admin = await createAccount(request, 'Paging Admin');
    const ws = await createWorkspace(request, admin, `Paging ${stamp()}`);
    for (let i = 1; i <= 23; i += 1) {
      await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: `Group ${i}`, member_ids: [] });
    }
    const one = await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'Short Lived', member_ids: [] });
    await ok(request, 'delete', `/v1/workspaces/${ws.id}/groups/${one.group.id}`, admin.token);

    await openActivities(page, admin);
    await expect(items(page)).toHaveCount(20);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Page 2 of 2')).toBeVisible();
    await expect(items(page)).toHaveCount(5);

    await filtersButton(page).click();
    await page.getByLabel('Action').selectOption({ label: 'Group Deleted' });

    await expect(items(page)).toHaveCount(1);
    await expect(items(page)).toContainText('Short Lived');
    await expect(page.getByText('No activities found')).toHaveCount(0);

    await filtersButton(page).click(); // close the panel
    await expect(page.getByRole('button', { name: 'Filters (1 active)' })).toBeVisible();
    await expect(page.getByTestId('active-filter-count')).toHaveText('1');
  });

  for (const timezoneId of ['UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
    test.describe(`date filters in ${timezoneId}`, () => {
      test.use({ timezoneId });

      test('From = To = today shows today\'s activity; yesterday shows none (ACT-01)', async ({ page, request }) => {
        const admin = await createAccount(request, 'Date Admin');
        const ws = await createWorkspace(request, admin, `Dates ${stamp()}`);
        await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'Made Today', member_ids: [] });
        await openActivities(page, admin);
        await filtersButton(page).click();

        const today = await localToday(page);
        await page.getByLabel('From Date').fill(today);
        await page.getByLabel('To Date').fill(today);
        await expect(items(page)).toHaveCount(1);
        await expect(items(page)).toContainText('Made Today');
        expect(await downloadCsv(page)).toContain('Made Today');

        const yesterday = await localToday(page, -1);
        await page.getByLabel('From Date').fill(yesterday);
        await page.getByLabel('To Date').fill(yesterday);
        await expect(page.getByText('No activities found')).toBeVisible();
      });
    });
  }

  test('the downloaded CSV neutralises formulas, and a double click sends one request (ACT-02, ACT-14)', async ({ page, request }) => {
    const admin = await createAccount(request, 'Csv Admin');
    const ws = await createWorkspace(request, admin, `Csv ${stamp()}`);
    const evil = await join(request, admin, ws, 'Harmless Name');
    const formula = '=HYPERLINK("https://evil.example","Click")';
    await ok(request, 'patch', `/v1/workspaces/${ws.id}/members/${evil.memberId}`, evil.account.token, { display_name: formula });

    await openActivities(page, admin);
    let exportRequests = 0;
    page.on('request', (r) => { if (r.url().includes('/audit-log/export')) exportRequests += 1; });

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).dblclick()]);
    const csv = readFileSync((await download.path())!, 'utf8');

    expect(csv.split('\n')[0]).toBe('Date,Action,Actor,Target Type,Target ID,Metadata');
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"",""Click"")"`);
    expect(csv).not.toMatch(/(^|,)"=/m);
    await expect(page.getByRole('button', { name: 'Export' })).toBeEnabled();
    expect(exportRequests).toBe(1);
  });

  test('a failed load says so and Retry recovers (ACT-12)', async ({ page, request }) => {
    const admin = await createAccount(request, 'Error Admin');
    const ws = await createWorkspace(request, admin, `Errors ${stamp()}`);
    await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'Still Here', member_ids: [] });

    let failing = true;
    await page.route(/\/audit-log\?/, (route) => (failing
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x' } }) })
      : route.continue()));
    await openActivities(page, admin);

    await expect(page.getByRole('alert').filter({ hasText: "Couldn't load activities" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('No activities found')).toHaveCount(0);

    failing = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(items(page)).toHaveCount(1);
  });

  test('members get a limited log, without export or the person filter', async ({ page, request }) => {
    const admin = await createAccount(request, 'Role Admin');
    const ws = await createWorkspace(request, admin, `Roles ${stamp()}`);
    const plain = await join(request, admin, ws, 'Plain Ngozi');

    // Members may read a limited log through the API; export and the people lookup stay admin-only.
    for (const [path, status] of [['', 200], ['/actions', 200], ['/export', 403], ['/actors', 403]] as const) {
      expect((await call(request, 'get', `/v1/workspaces/${ws.id}/audit-log${path}`, plain.account.token)).status).toBe(status);
    }

    await logInViaUi(page, plain.account);
    await page.waitForURL(/\/app\//);
    await page.getByRole('link', { name: 'Activities' }).first().click();
    await expect(page.getByText('Recent happenings in your workspace')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(page.getByLabel('Action', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Actor', { exact: true })).toHaveCount(0);
  });

  test('each workspace shows only its own activity, with filters reset on switching', async ({ page, request }) => {
    const admin = await createAccount(request, 'Two Homes');
    const first = await createWorkspace(request, admin, `Alpha ${stamp()}`);
    const second = await createWorkspace(request, admin, `Beta ${stamp()}`);
    await ok(request, 'post', `/v1/workspaces/${first.id}/groups`, admin.token, { name: 'Only In Alpha', member_ids: [] });
    await ok(request, 'post', `/v1/workspaces/${second.id}/groups`, admin.token, { name: 'Only In Beta', member_ids: [] });

    await openActivities(page, admin, first.name);
    const switchTo = async (current: string, target: string) => {
      await page.getByRole('button', { name: current }).first().click();
      await page.getByRole('button', { name: target }).last().click();
      await page.waitForURL(/\/app\/dashboard/);
      await page.getByRole('link', { name: 'Activities' }).first().click();
    };
    await expect(items(page)).toContainText('Only In Alpha');

    await filtersButton(page).click();
    await page.getByLabel('Action').selectOption({ label: 'Group Created' });
    await switchTo(first.name, second.name);

    await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
    await expect(items(page)).toHaveCount(1);
    await expect(items(page)).toContainText('Only In Beta');
    await expect(log(page)).not.toContainText('Only In Alpha');
  });

  test('on a phone-width screen nothing scrolls sideways', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    const admin = await createAccount(request, 'Mobile Admin With A Rather Long Display Name');
    const ws = await createWorkspace(request, admin, `Phone ${stamp()}`);
    await ok(request, 'post', `/v1/workspaces/${ws.id}/groups`, admin.token, { name: 'A group with an extremely long name that has to wrap somewhere', member_ids: [] });
    await openActivities(page, admin);
    await filtersButton(page).click();

    await expect(items(page)).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test.describe('large histories', () => {
    test.skip(!DB_URL, 'set E2E_DATABASE_URL to run the large-export journeys');

    const seed = (ws: Workspace, count: number) => sql(`
      insert into audit_log (workspace_id, actor_member_id, action, target_type, metadata, created_at)
      select '${ws.id}', '${ws.adminMemberId}', 'task.created', 'task', jsonb_build_object('title', 'row-' || g), now() - (g || ' seconds')::interval
      from generate_series(1, ${count}) g`);

    test('1,200 entries: the download holds every one, oldest included (ACT-04)', async ({ page, request }) => {
      const admin = await createAccount(request, 'Big Admin');
      const ws = await createWorkspace(request, admin, `Big ${stamp()}`);
      seed(ws, 1200);
      await openActivities(page, admin);
      await expect(page.getByText('of 1200 entries')).toBeVisible();

      const csv = await downloadCsv(page);

      expect(csv.split('\n')).toHaveLength(1201);
      expect(csv).toContain('row-1200');
      await expect(page.getByText(/This file holds only/)).toHaveCount(0);
    });

    test('beyond 50,000 entries the page says the file is incomplete (ACT-04)', async ({ page, request }) => {
      test.setTimeout(120_000);
      const admin = await createAccount(request, 'Huge Admin');
      const ws = await createWorkspace(request, admin, `Huge ${stamp()}`);
      seed(ws, 50_010);
      await openActivities(page, admin);

      const csv = await downloadCsv(page);

      expect(csv.split('\n')).toHaveLength(50_001);
      await expect(page.getByRole('status').filter({ hasText: 'only the newest 50,000 of 50,010' })).toBeVisible();
    });
  });
});
