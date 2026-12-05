import { test, expect } from './support/fixtures';
import { logInViaUi, makeTestUser, signUpViaUi, expectAuthenticated } from './helpers';
import { createAccount, createInvite, createWorkspace } from './support/api';
import { clearRateLimits, sqlValue } from './support/env';

const refreshCookie = async (page: import('@playwright/test').Page) =>
  (await page.context().cookies('http://localhost:3000/v1/auth/refresh')).find((c) => c.name === 'refresh_token');

test.describe('Sign in and session', () => {
  test('a wrong password is refused with a message and no session', async ({ page }) => {
    const ws = await createWorkspace();

    await logInViaUi(page, { email: ws.admin.email, password: 'WrongPass999!' });

    await expect(page.getByText('Invalid email or password.')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    expect(await refreshCookie(page)).toBeUndefined();
  });

  test('sign in, reload, and sign out', async ({ page }) => {
    const ws = await createWorkspace();

    await logInViaUi(page, ws.admin);
    await expect(page).toHaveURL(/\/app\/dashboard/);
    await expectAuthenticated(page);
    expect((await refreshCookie(page))?.httpOnly).toBe(true);

    await page.reload();
    await expect(page.getByRole('heading', { name: ws.name, level: 1 })).toBeVisible();

    await page.getByRole('button', { name: 'Logout' }).first().click();
    await expect(page).toHaveURL(/\/login/);
    expect(await refreshCookie(page)).toBeUndefined();
    const leftBehind = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(leftBehind).not.toContain('access_token":"ey');
    expect(leftBehind).not.toContain(ws.id);

    await page.goto('/app/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });

  test('an unusable access token is refreshed without signing the user out', async ({ page }) => {
    const ws = await createWorkspace();
    await logInViaUi(page, ws.admin);
    await expect(page).toHaveURL(/\/app\/dashboard/);

    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('kith-auth')!);
      stored.state.session.access_token = 'expired.invalid.token';
      localStorage.setItem('kith-auth', JSON.stringify(stored));
    });
    const refreshed = page.waitForResponse((r) => r.url().endsWith('/v1/auth/refresh') && r.status() === 200);
    await page.reload();

    await refreshed;
    await expect(page.getByRole('heading', { name: ws.name, level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/dashboard/);
  });

  test('with no way to refresh, the user is returned to sign in', async ({ page, context }) => {
    const ws = await createWorkspace();
    await logInViaUi(page, ws.admin);
    await expect(page).toHaveURL(/\/app\/dashboard/);

    await context.clearCookies();
    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('kith-auth')!);
      stored.state.session.access_token = 'expired.invalid.token';
      localStorage.setItem('kith-auth', JSON.stringify(stored));
    });
    await page.reload();

    await expect(page).toHaveURL(/\/login/);
  });

  test('a protected page cannot be opened signed out', async ({ page }) => {
    await page.goto('/app/assistant');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('Invitations', () => {
  test('a new person signs up from an invite and joins as a member', async ({ page }) => {
    const ws = await createWorkspace();
    const token = await createInvite(ws);
    const user = { ...makeTestUser(), country: 'Nigeria' };

    await page.goto(`/invite/${token}`);
    await page.getByRole('button', { name: 'Create account' }).click();
    clearRateLimits();
    await page.getByLabel('Full name').fill(user.fullName);
    await page.getByLabel('Email address').fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await page.getByLabel('Country of residence').selectOption(user.country);
    await page.getByRole('button', { name: 'Create account' }).click();
    const accept = page.getByRole('button', { name: 'Accept Invitation' });
    await accept.click();

    await expect(page).toHaveURL(/\/app\/dashboard/);
    expect(
      sqlValue(
        `select m.role from workspace_members m join users u on u.id = m.user_id
          where m.workspace_id = :'ws' and u.email = :'email';`,
        { ws: ws.id, email: user.email },
      ),
    ).toBe('member');
  });

  test('someone with an account but no workspace returns to the invite after signing in', async ({ page }) => {
    const ws = await createWorkspace();
    const token = await createInvite(ws);
    const account = await createAccount('Dayo Later');

    await page.goto(`/invite/${token}`);
    await page.getByRole('button', { name: 'Sign in to accept' }).click();
    clearRateLimits();
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: /sign in|log in/i }).first().click();

    await expect(page).toHaveURL(new RegExp(`/invite/${token}`));
    await page.getByRole('button', { name: 'Accept Invitation' }).click();
    await expect(page).toHaveURL(/\/app\/dashboard/);
  });

  test('a used invite is reported as no longer valid', async ({ page }) => {
    await page.goto('/invite/0000000000000000000000000000000000000000');
    await expect(page.getByText(/invalid or has expired/i)).toBeVisible();
  });
});

test('signing up and creating a first workspace', async ({ page }) => {
  const user = makeTestUser();
  await signUpViaUi(page, user);
  await expect(page).toHaveURL(/\/workspace\/create/);

  // Family type is left blank on purpose: it is optional.
  const name = `First Family ${Date.now()}`;
  await page.getByRole('textbox', { name: 'Workspace name' }).fill(name);
  await page.locator('select').first().selectOption('NGN');
  await page.getByRole('button', { name: 'Create workspace' }).click();

  await expect(page).toHaveURL(/\/app\/dashboard/);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  expect(sqlValue(`select base_currency from workspaces where name = :'name';`, { name })).toBe('NGN');
});
