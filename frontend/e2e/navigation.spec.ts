import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { addMember, createEvent, createTask, createWorkspace } from './support/api';
import { sql } from './support/env';

/** Every failed API response this page receives. */
function watchFailures(page: Page): string[] {
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/v1/') && r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return failed;
}

const PAGES: [link: string, path: string][] = [
  ['Assistant', '/app/assistant'],
  ['Events & Pools', '/app/containers'],
  ['Members', '/app/members'],
  ['Timeline', '/app/timeline'],
  ['Notifications', '/app/notifications'],
  ['Groups', '/app/groups'],
  ['Disputes', '/app/disputes'],
  ['Profile', '/app/settings/profile'],
  ['Workspace', '/app/settings/workspace'],
  ['Activities', '/app/activities'],
  ['Dashboard', '/app/dashboard'],
];

test.describe('Loading and navigation', () => {
  test('a signed-out visitor gets the landing page, and unknown addresses lead back to it', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.goto('/no/such/page');
    await expect(page).toHaveURL(/localhost:\d+\/$/);
  });

  test('every page in the sidebar loads for an admin without a failed request', async ({ signIn }) => {
    const ws = await createWorkspace();
    await createEvent(ws);
    const page = await signIn(ws.admin);
    const failed = watchFailures(page);

    for (const [link, path] of PAGES) {
      await page.getByRole('navigation').getByRole('link', { name: link, exact: true }).click();
      await expect(page, link).toHaveURL(new RegExp(`${path}$`));
      await expect(page.locator('main').getByRole('heading').first(), link).toBeVisible();
      await page.waitForLoadState('networkidle');
    }
    expect(failed).toEqual([]);
  });

  test('the name in the header opens the profile page', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);

    await page.locator('header').getByRole('button', { name: /Ada Admin/ }).click();

    await expect(page).toHaveURL(/\/app\/settings\/profile$/);
    await expect(page.getByRole('textbox', { name: 'Full Name' })).toHaveValue('Ada Admin');
  });

  test('a member reads and clears their notifications', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await createTask(ws, event.id, 'Fetch the drinks', member);
    const unread = () => Number(sql(`select count(*) from notifications where recipient_id = :'m' and not is_read;`, { m: member.memberId })[0][0]);
    await expect.poll(unread, { timeout: 20_000 }).toBeGreaterThan(0);
    const page = await signIn(member);

    await page.goto('/app/notifications');
    await page.locator('main').getByRole('button', { name: 'Mark all read' }).click();

    await expect(page.locator('main').getByRole('button', { name: 'Mark all read' })).toHaveCount(0);
    expect(unread()).toBe(0);
  });
});
