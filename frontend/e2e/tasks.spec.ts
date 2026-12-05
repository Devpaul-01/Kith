import { test, expect } from './support/fixtures';
import { addMember, createEvent, createTask, createWorkspace } from './support/api';
import { sql } from './support/env';

const tasks = (containerId: string) =>
  sql(
    `select title, status, coalesce(assigned_to::text, ''), (admin_confirmed_at is not null)::text
       from container_tasks where container_id = :'c' and deleted_at is null order by created_at;`,
    { c: containerId },
  );

test.describe('Tasks', () => {
  test('a task needs a title, and can be created with nothing else', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    await page.goto(`/app/containers/${event.id}/tasks`);
    await page.locator('main').getByRole('button', { name: 'Add Task' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New Task' });

    await dialog.getByRole('button', { name: 'Create Task' }).click();
    await expect(dialog.getByText('Title is required')).toBeVisible();
    expect(tasks(event.id)).toEqual([]);

    await dialog.getByRole('textbox', { name: 'Title' }).fill('Book the hall');
    await dialog.getByRole('button', { name: 'Create Task' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('Book the hall')).toBeVisible();
    expect(tasks(event.id)).toEqual([['Book the hall', 'pending', '', 'false']]);
  });

  test('a task is assigned, worked through by the member, and confirmed by the admin', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    const admin = await signIn(ws.admin);
    await admin.goto(`/app/containers/${event.id}/tasks`);

    await admin.locator('main').getByRole('button', { name: 'Add Task' }).first().click();
    const dialog = admin.getByRole('dialog', { name: 'New Task' });
    await dialog.getByRole('textbox', { name: 'Title' }).fill('Order chairs');
    await dialog.locator('select[name=assigned_to]').selectOption(member.memberId);
    await dialog.getByRole('button', { name: 'Create Task' }).click();
    await expect(dialog).toBeHidden();
    expect(tasks(event.id)).toEqual([['Order chairs', 'pending', member.memberId, 'false']]);

    const worker = await signIn(member);
    await worker.goto(`/app/containers/${event.id}/tasks`);
    await worker.getByRole('button', { name: 'Start', exact: true }).click();
    await worker.getByRole('dialog', { name: 'Start Task' }).getByRole('button', { name: 'Start Task' }).click();
    await expect(worker.getByRole('button', { name: 'Complete', exact: true })).toBeVisible();
    expect(tasks(event.id)[0][1]).toBe('in_progress');

    await worker.getByRole('button', { name: 'Complete', exact: true }).click();
    await worker.getByRole('dialog', { name: 'Complete Task' }).getByRole('button', { name: 'Mark Complete' }).click();
    await expect(worker.getByText('Awaiting confirmation')).toBeVisible();
    expect(tasks(event.id)[0].slice(1)).toEqual(['completed', member.memberId, 'false']);

    await admin.reload();
    await admin.getByRole('button', { name: 'Confirm task' }).click();
    await admin.getByRole('dialog', { name: 'Confirm Task' }).getByRole('button', { name: 'Confirm Task' }).click();
    await expect(admin.locator('main').getByText('Confirmed', { exact: true })).toBeVisible();
    expect(tasks(event.id)[0].slice(1)).toEqual(['completed', member.memberId, 'true']);
  });

  test('deleting a task asks first', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await createTask(ws, event.id, 'Print invitations');
    const page = await signIn(ws.admin);
    await page.goto(`/app/containers/${event.id}/tasks`);

    page.once('dialog', (d) => d.dismiss());
    await page.getByRole('button', { name: 'Delete task' }).click();
    await page.waitForTimeout(500);
    expect(tasks(event.id)).toHaveLength(1);

    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete task' }).click();
    await expect(page.getByText('No tasks yet')).toBeVisible();
    expect(tasks(event.id)).toEqual([]);
  });

  test('a member sees no controls for a task that is not theirs', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await createTask(ws, event.id, 'Admin only job', ws.admin);
    const page = await signIn(member);

    await page.goto(`/app/containers/${event.id}/tasks`);

    await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete task' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Task' })).toHaveCount(0);
  });
});
