import { test, expect } from './support/fixtures';
import { addMember, call, createEvent, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';

test.describe('Permissions', () => {
  test('a member is offered no admin pages, and opening one directly goes to the dashboard', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    const page = await signIn(member);

    const nav = page.getByRole('navigation');
    await expect(nav.getByRole('link', { name: 'Members' })).toBeVisible();
    for (const name of ['Groups', 'Disputes', 'Workspace', 'Activities']) {
      await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
    }
    for (const path of ['/app/groups', '/app/disputes', '/app/settings/workspace', `/app/containers/${event.id}/participants`]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/app\/dashboard$/);
    }
    await page.goto('/app/containers');
    await expect(page.locator('main').getByText(event.name)).toBeVisible();
    await expect(page.locator('main').getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
  });

  test('the API refuses a member who tries admin actions, and nothing changes', async () => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    const pending = await recordContribution(ws, event.id, member, 1200);
    const adminEntry = await recordContribution(ws, event.id, ws.admin, 3300);
    const base = `/v1/workspaces/${ws.id}`;
    const token = member.token;

    const attempts: [string, string, unknown?][] = [
      ['PATCH', base, { name: 'Taken over' }],
      ['POST', `${base}/invites`, {}],
      ['POST', `${base}/members`, { display_name: 'Sneaky' }],
      ['DELETE', `${base}/members/${ws.admin.memberId}`],
      ['POST', `${base}/containers`, { name: 'Mine', container_type: 'event', event_date: '2027-01-01' }],
      ['POST', `${base}/containers/${event.id}/ledger/${pending.id}/confirm`, {}],
      ['POST', `${base}/containers/${event.id}/ledger/${adminEntry.id}/add-correction`, { amount: 1, reason: 'Not mine to correct' }],
      ['PATCH', `${base}/containers/${event.id}/ledger/${adminEntry.id}`, { note: 'changed' }],
    ];
    for (const [method, path, body] of attempts) {
      const result = await call(method, path, { token, body });
      expect(result.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      expect(result.status, `${method} ${path}`).toBeLessThan(500);
    }

    // A status smuggled into an edit of their own entry is ignored, not obeyed.
    await call('PATCH', `${base}/containers/${event.id}/ledger/${pending.id}`, { token, body: { status: 'confirmed' } });

    expect(sqlValue(`select name from workspaces where id = :'w';`, { w: ws.id })).toBe(ws.name);
    expect(sqlValue(`select status from ledger_entries where id = :'e';`, { e: pending.id })).toBe('pending');
    expect(sql(`select count(*) from workspace_members where workspace_id = :'w' and deleted_at is null;`, { w: ws.id })).toEqual([['2']]);
    expect(sql(`select count(*) from containers where workspace_id = :'w';`, { w: ws.id })).toEqual([['1']]);
  });

  test('a member sees only their own contributions', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await recordContribution(ws, event.id, ws.admin, 9100);
    await recordContribution(ws, event.id, member, 350);

    const listed = await call(`GET`, `/v1/workspaces/${ws.id}/containers/${event.id}/ledger`, { token: member.token });
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.data)).not.toContain('9100');

    const page = await signIn(member);
    await page.goto(`/app/containers/${event.id}/ledger`);
    await expect(page.getByText('₦350')).toBeVisible();
    await expect(page.getByText('₦9,100')).toHaveCount(0);
  });

  test('another family cannot read or change anything here', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const entry = await recordContribution(ws, event.id, ws.admin, 8000);
    const other = await createWorkspace('Obi Outsider');
    const base = `/v1/workspaces/${ws.id}`;

    for (const [method, path, body] of [
      ['GET', base],
      ['GET', `${base}/members`],
      ['GET', `${base}/containers/${event.id}`],
      ['GET', `${base}/containers/${event.id}/ledger`],
      ['DELETE', `${base}/containers/${event.id}/ledger/${entry.id}`],
      // Their own workspace in the path, someone else's records after it.
      ['GET', `/v1/workspaces/${other.id}/containers/${event.id}`],
      ['GET', `/v1/workspaces/${other.id}/containers/${event.id}/ledger/${entry.id}`],
    ] as [string, string, unknown?][]) {
      const result = await call(method, path, { token: other.admin.token, body });
      expect([403, 404], `${method} ${path}`).toContain(result.status);
    }
    expect(sql(`select count(*) from ledger_entries where id = :'e';`, { e: entry.id })).toEqual([['1']]);

    const page = await signIn(other.admin);
    await page.goto(`/app/containers/${event.id}`);
    await expect(page.getByText('Container not found.')).toBeVisible();
    await expect(page.getByText(event.name)).toHaveCount(0);
  });

  test('the API requires a valid session', async () => {
    const ws = await createWorkspace();
    for (const token of [undefined, 'not-a-token']) {
      for (const path of ['/v1/auth/me', '/v1/workspaces', `/v1/workspaces/${ws.id}`, `/v1/workspaces/${ws.id}/agent/conversations`]) {
        expect((await call('GET', path, { token })).status, `${path} with ${token ?? 'no token'}`).toBe(401);
      }
    }
  });
});
