import { test, expect } from './support/fixtures';
import { addMember, call, createWorkspace } from './support/api';
import { sql, sqlValue } from './support/env';

const member = (id: string) =>
  sql(`select display_name, is_active::text, (deleted_at is null)::text from workspace_members where id = :'id';`, { id })[0];

test.describe('Members, groups and settings', () => {
  test('an admin invites someone from the members page', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await page.goto('/app/members');

    await page.locator('main').getByRole('button', { name: 'Invite', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite Member' });
    await dialog.getByRole('button', { name: /generate/i }).click();

    const link = await dialog.locator('input[readonly]').inputValue();
    const token = link.split('/invite/')[1];
    expect(sqlValue(`select workspace_id from invite_links where token = :'t';`, { t: token })).toBe(ws.id);
  });

  test('a member without an account is added with no date of birth', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await page.goto('/app/members');

    await page.locator('main').getByRole('button', { name: 'Add Member' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Member' });
    await dialog.getByRole('textbox', { name: 'Display Name *' }).fill('Grandma Efe');
    await dialog.getByRole('checkbox', { name: /proxy member/ }).check();
    await dialog.locator('select[name=proxy_managed_by]').selectOption(ws.admin.memberId);
    await dialog.getByRole('button', { name: 'Add Member' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('Grandma Efe')).toBeVisible();
    expect(
      sql(
        `select is_proxy::text, is_active::text, coalesce(date_of_birth::text, '') from workspace_members
          where workspace_id = :'w' and display_name = 'Grandma Efe';`,
        { w: ws.id },
      ),
    ).toEqual([['true', 'true', '']]);
  });

  test('editing a member leaves them active unless that is what was changed', async ({ signIn }) => {
    const ws = await createWorkspace();
    const bola = await addMember(ws);
    const page = await signIn(ws.admin);
    await page.goto(`/app/members/${bola.memberId}`);

    await page.getByRole('button', { name: 'Edit member' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: /Display Name/ }).fill('Bola Adeyemi');
    await dialog.getByRole('button', { name: /save/i }).click();
    await expect(page.getByRole('heading', { name: 'Bola Adeyemi' })).toBeVisible();
    expect(member(bola.memberId)).toEqual(['Bola Adeyemi', 'true', 'true']);

    await page.getByRole('button', { name: 'Edit member' }).click();
    await dialog.locator('select[name=is_active]').selectOption('false');
    await dialog.getByRole('button', { name: /save/i }).click();
    await expect(page.locator('main').getByText('Inactive').first()).toBeVisible();
    expect(member(bola.memberId)).toEqual(['Bola Adeyemi', 'false', 'true']);
  });

  test('removing a member asks first and ends their access', async ({ signIn }) => {
    const ws = await createWorkspace();
    const bola = await addMember(ws);
    const page = await signIn(ws.admin);
    await page.goto(`/app/members/${bola.memberId}`);

    await page.getByRole('button', { name: 'Remove member' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(member(bola.memberId)[2]).toBe('true');

    await page.getByRole('button', { name: 'Remove member' }).click();
    await page.getByRole('button', { name: 'Remove Member', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/members$/);
    await expect(page.locator('main').getByText('Bola Member')).toHaveCount(0);

    const rows = sql(`select (deleted_at is null)::text from workspace_members where id = :'id';`, { id: bola.memberId });
    expect(rows.length === 0 || rows[0][0] === 'false').toBe(true);
    const after = await fetch(`${process.env.E2E_API_URL || 'http://localhost:3000'}/v1/workspaces/${ws.id}/members`, {
      headers: { Authorization: `Bearer ${bola.token}` },
    });
    expect([403, 404]).toContain(after.status);
  });

  test('a group is created with a member in it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const bola = await addMember(ws);
    const page = await signIn(ws.admin);
    await page.goto('/app/groups');

    await page.locator('main').getByRole('button', { name: 'Create Group' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Create Group' });
    await dialog.getByRole('textbox', { name: 'Group Name *' }).fill('Planners');
    await dialog.getByRole('checkbox', { name: /Bola Member/ }).check();
    await dialog.getByRole('button', { name: 'Create Group' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('Planners')).toBeVisible();
    expect(
      sql(
        `select m.workspace_member_id from groups g join group_members m on m.group_id = g.id
          where g.workspace_id = :'w' and g.name = 'Planners';`,
        { w: ws.id },
      ),
    ).toEqual([[bola.memberId]]);
  });

  test('a milestone appears on the timeline', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await page.goto('/app/timeline');

    await page.locator('main').getByRole('button', { name: 'Add Milestone' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add Milestone' });
    await dialog.getByRole('textbox', { name: 'Title *' }).fill('House warming');
    await dialog.getByLabel('Date *').fill('2026-06-20');
    await dialog.getByRole('button', { name: 'Create Milestone' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('main').getByText('House warming')).toBeVisible();
    expect(sqlValue(`select milestone_date::text from milestones where workspace_id = :'w' and title = 'House warming';`, { w: ws.id })).toBe('2026-06-20');
  });

  test('workspace settings are saved and survive a reload', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await page.goto('/app/settings/workspace');
    const name = page.getByRole('textbox', { name: 'Workspace Name' });
    await expect(name).toHaveValue(ws.name);

    await name.fill(`${ws.name} Renamed`);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Workspace settings saved successfully')).toBeVisible();
    await page.reload();
    await expect(name).toHaveValue(`${ws.name} Renamed`);
    expect(sql(`select name, base_currency from workspaces where id = :'w';`, { w: ws.id })).toEqual([[`${ws.name} Renamed`, 'NGN']]);

    await page.getByRole('tab', { name: 'Preferences' }).or(page.getByRole('button', { name: 'Preferences' })).first().click();
    const days = page.getByRole('textbox', { name: /Reminder Days/ });
    await days.fill('7,2');
    await page.getByRole('button', { name: 'Save Preferences' }).click();
    await expect.poll(() =>
      sqlValue(`select setting_value->'reminder_days_before' from workspace_settings where workspace_id = :'w' and setting_key = 'notification_prefs';`, { w: ws.id }),
    ).toBe('[7, 2]');
  });

  test('saving a profile keeps the country and timezone chosen earlier', async ({ signIn }) => {
    const ws = await createWorkspace();
    const profile = () => sql(`select full_name, country_of_residence, timezone from users where email = :'e';`, { e: ws.admin.email })[0];
    const [, country, timezone] = profile();
    expect(country).toBe('Nigeria');
    const bio = () => sqlValue(`select bio from users where email = :'e';`, { e: ws.admin.email });
    await call('PATCH', '/v1/auth/profile', { token: ws.admin.token, body: { bio: 'Keeper of the family accounts' } });
    const page = await signIn(ws.admin);
    await page.goto('/app/settings/profile');
    await expect(page.locator('select[name=country_of_residence]')).toHaveValue(country);
    await expect(page.locator('select[name=timezone]')).toHaveValue(timezone);
    await expect(page.locator('textarea[name=bio]')).toHaveValue('Keeper of the family accounts');

    await page.getByRole('textbox', { name: 'Full Name' }).fill('Ada Okafor');
    await page.getByRole('button', { name: 'Save Changes' }).click();

    await expect(page.getByText('Profile updated')).toBeVisible();
    expect(profile()).toEqual(['Ada Okafor', country, timezone]);
    expect(bio()).toBe('Keeper of the family accounts');

    // Changing a value back again after a save is still saved.
    await page.getByRole('textbox', { name: 'Full Name' }).fill('Ada Admin');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => profile()[0]).toBe('Ada Admin');
  });
});
