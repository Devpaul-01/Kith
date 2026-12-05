import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { addMember, createEvent, createTask, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';

/** How far the window and the main column can be scrolled sideways, in pixels. */
async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    return Math.max(document.documentElement.scrollWidth - window.innerWidth, main ? main.scrollWidth - main.clientWidth : 0);
  });
}

test.describe('On a phone', () => {
  test('the menu opens, goes to a page and closes again', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    const sidebar = page.locator('aside');
    await expect(sidebar).not.toBeInViewport();
    for (const control of await page.locator('header').getByRole('button').all()) await expect(control).toBeInViewport({ ratio: 1 });

    await page.getByRole('button', { name: 'Open menu' }).tap();
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await sidebar.getByRole('link', { name: 'Events & Pools' }).tap();

    await expect(page).toHaveURL(/\/app\/containers$/);
    await expect(sidebar).not.toBeInViewport();
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await sidebar.getByRole('button', { name: 'Close menu' }).tap();
    await expect(sidebar).not.toBeInViewport();
  });

  test('the main pages fit the screen', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws, 'Chukwuemeka Oluwaseun Adebayo-Nwosu');
    const event = await createEvent(ws, { name: 'A very long event name for the whole extended family reunion', participants: [ws.admin, member] });
    await recordContribution(ws, event.id, member, 1234567.89);
    await recordContribution(ws, event.id, ws.admin, 98000);
    await createTask(ws, event.id, 'Arrange transport for everyone travelling from out of town', member);
    const page = await signIn(ws.admin);

    const tooWide: string[] = [];
    for (const path of [
      '/app/dashboard', '/app/containers', `/app/containers/${event.id}`, `/app/containers/${event.id}/ledger`,
      `/app/containers/${event.id}/tasks`, `/app/containers/${event.id}/summary`, `/app/containers/${event.id}/participants`,
      '/app/members', `/app/members/${member.memberId}`, '/app/timeline', '/app/notifications', '/app/disputes',
      '/app/groups', '/app/settings/profile', '/app/settings/workspace', '/app/assistant',
    ]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const overflow = await sidewaysScroll(page);
      if (overflow > 0) tooWide.push(`${path.replace(event.id, ':id').replace(member.memberId, ':member')}: ${overflow}px`);
    }
    expect(tooWide).toEqual([]);
  });

  test('a contribution is recorded and the total follows', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    await page.goto(`/app/containers/${event.id}/ledger`);

    await page.locator('main').getByRole('button', { name: 'Add', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: 'Record Contribution' });
    await expect(dialog).toBeInViewport();
    await dialog.locator('select[name=contributor_id]').selectOption(ws.admin.memberId);
    await dialog.getByRole('spinbutton', { name: /amount/i }).first().fill('7500');
    await dialog.getByRole('button', { name: /record|save|submit/i }).tap();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('₦7,500').first()).toBeVisible();
    expect(sql(`select original_amount::float, base_amount::float, status from ledger_entries where container_id = :'c';`, { c: event.id }))
      .toEqual([['7500', '7500', 'confirmed']]);
  });

  test('a member finishes their task', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    const task = await createTask(ws, event.id, 'Fetch the drinks', member);
    const page = await signIn(member);
    await page.goto(`/app/containers/${event.id}/tasks`);

    await page.getByRole('button', { name: 'Start', exact: true }).tap();
    await page.getByRole('dialog', { name: 'Start Task' }).getByRole('button', { name: 'Start Task' }).tap();
    await page.getByRole('button', { name: 'Complete', exact: true }).tap();
    await page.getByRole('dialog', { name: 'Complete Task' }).getByRole('button', { name: 'Mark Complete' }).tap();

    await expect(page.getByText('Awaiting confirmation')).toBeVisible();
    expect(sqlValue(`select status from container_tasks where id = :'t';`, { t: task.id })).toBe('completed');
  });
});
