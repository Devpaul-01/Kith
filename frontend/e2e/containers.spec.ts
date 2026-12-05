import { test, expect } from './support/fixtures';
import { addMember, createEvent, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';
import type { Page } from '@playwright/test';

const container = (workspaceId: string, name: string) =>
  sql(
    `select id, container_type, status, enable_money, budget_target::float, budget_currency
       from containers where workspace_id = :'w' and name = :'n';`,
    { w: workspaceId, n: name },
  )[0];

const column = (id: string, name: 'name' | 'status' | 'deleted_at' | 'public_token') =>
  sqlValue(`select ${name} from containers where id = :'id';`, { id });

async function openCreateDialog(page: Page) {
  await page.goto('/app/containers');
  await page.locator('main').getByRole('button', { name: 'New', exact: true }).click();
  return page.getByRole('dialog', { name: 'Create Event or Pool' });
}

test.describe('Events and pools', () => {
  test('required fields are named, and nothing is sent until they are filled', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    const posts: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && r.url().includes('/containers') && posts.push(r.url()));

    const dialog = await openCreateDialog(page);
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(dialog.getByText('Name must be at least 2 characters').first()).toBeVisible();
    await expect(dialog.getByText('Event date is required for event containers').first()).toBeVisible();
    expect(posts).toEqual([]);
  });

  test('an event is created with every optional field left blank', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);

    const dialog = await openCreateDialog(page);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Quiet Dinner');
    await dialog.getByLabel('Event Date').fill('2027-04-02');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('Quiet Dinner')).toBeVisible();
    const [, type, status, money] = container(ws.id, 'Quiet Dinner');
    expect([type, status, money]).toEqual(['event', 'active', 'f']);
  });

  test('an event with a budget is created, edited, completed, deleted and restored', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);

    const dialog = await openCreateDialog(page);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Summer Reunion');
    await dialog.getByLabel('Event Date').fill('2027-03-14');
    await dialog.getByLabel('Enable Money Tracking').check();
    await dialog.getByLabel('Enable Tasks').check();
    await dialog.getByRole('spinbutton', { name: 'Budget Target' }).fill('250000');
    await dialog.locator('select[name=budget_currency]').selectOption('NGN');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden();

    const [id, , , money, target, currency] = container(ws.id, 'Summer Reunion');
    expect([money, target, currency]).toEqual(['t', '250000', 'NGN']);

    await page.locator('main').getByText('Summer Reunion').click();
    await expect(page).toHaveURL(new RegExp(`/app/containers/${id}$`));

    await page.getByRole('button', { name: 'Edit container' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Container' });
    await edit.getByRole('textbox', { name: 'Name', exact: true }).fill('Winter Reunion');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { name: 'Winter Reunion' })).toBeVisible();
    expect(column(id, 'name')).toBe('Winter Reunion');

    await page.getByRole('button', { name: 'Mark as completed' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete Container' });
    await complete.getByRole('button', { name: 'Complete Container' }).click();
    await expect(complete).toBeHidden();
    await expect.poll(() => column(id, 'status')).toBe('completed');

    page.on('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete container' }).click();
    await expect(page).toHaveURL(/\/app\/containers$/);
    expect(column(id, 'deleted_at')).not.toBe('');

    await page.getByRole('button', { name: 'Recently deleted' }).click();
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText('Nothing deleted')).toBeVisible();
    expect(column(id, 'deleted_at')).toBe('');
  });

  test('a recurring pool is created without an end date', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);

    const dialog = await openCreateDialog(page);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Monthly Dues');
    await dialog.locator('select[name=container_type]').selectOption('recurring');
    await dialog.locator('select[name=recurrence_cadence]').selectOption('monthly');
    await dialog.getByLabel('Start Date').fill('2027-01-01');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(dialog).toBeHidden();
    const [id, type] = container(ws.id, 'Monthly Dues');
    expect(type).toBe('recurring');
    await page.locator('main').getByText('Monthly Dues').click();
    await expect(page.getByRole('link', { name: 'Cycles' })).toBeVisible();
    expect(sqlValue(`select recurrence_end from containers where id = :'id';`, { id })).toBe('');
  });

  test('an active event can be archived', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    await page.goto(`/app/containers/${event.id}`);
    page.on('dialog', (d) => d.accept());

    await page.getByRole('button', { name: 'Archive container' }).click();

    await expect(page.getByRole('button', { name: 'Archive container' })).toHaveCount(0);
    expect(column(event.id, 'status')).toBe('archived');
  });

  test('a public link shows the confirmed total to someone signed out', async ({ signIn, page: visitor }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await recordContribution(ws, event.id, ws.admin, 40000);
    await recordContribution(ws, event.id, member, 999); // pending: not part of the public total
    const page = await signIn(ws.admin, { permissions: ['clipboard-read', 'clipboard-write'] });
    await page.goto(`/app/containers/${event.id}`);

    await page.getByRole('button', { name: 'Generate public link' }).click();
    await expect(page.getByText('Public link copied to clipboard')).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toContain(`/event/${column(event.id, 'public_token')}`);

    await visitor.goto(new URL(link).pathname);
    await expect(visitor.getByRole('heading', { name: event.name })).toBeVisible();
    await expect(visitor.getByText('₦40,000')).toBeVisible();
    await expect(visitor.getByText('₦40,999')).toHaveCount(0);

    await visitor.goto('/event/not-a-real-token');
    await expect(visitor.getByText('This link is invalid or the event is no longer available.')).toBeVisible();
  });

  test('an administrator opening an admin page directly is not bounced', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);

    await page.goto(`/app/containers/${event.id}/participants`);

    await expect(page.locator('main').getByText('Ada Admin')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/app/containers/${event.id}/participants$`));
  });
});
