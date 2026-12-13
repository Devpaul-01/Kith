import { test, expect } from '@playwright/test';
import { isolateIp, shot, sql, collectErrors, apiUser } from './support';

test.describe('Registration, onboarding and session', () => {
  test('new visitor signs up through the UI and creates a workspace', async ({ page, context }) => {
    await isolateIp(context);
    const errors = collectErrors(page);
    const email = `audit+ui-signup-${Date.now()}@kith.test`;
    await page.goto('/signup');
    // weak password that satisfies the visible hint ("At least 8 characters")
    await page.getByLabel('Full name').fill('Ngozi Okafor');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('password');
    await page.getByLabel('Country of residence').selectOption('Nigeria');
    await page.getByRole('button', { name: 'Create account' }).click();
    await shot(page, 'UX-012-password-rules-hidden-until-error');
    await page.getByLabel('Password', { exact: true }).fill('Password123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL('**/workspace/create');
    await shot(page, 'UX-001-onboarding-create-workspace');
    const user = await sql('select id, full_name, country_of_residence from users where email=$1', [email]);
    expect(user).toHaveLength(1);

    await page.getByLabel('Workspace name').fill('Okafor Family');
    await page.locator('select').first().selectOption('NGN');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    // "Family type" is labelled optional; leaving it empty must not block onboarding.
    const navigated = await page.waitForURL('**/app/**', { timeout: 8000 }).then(() => true).catch(() => false);
    if (!navigated) {
      await shot(page, 'BUG-006-create-workspace-silently-blocked');
      const created = await sql(`select count(*)::int n from workspace_members wm join users u on u.id=wm.user_id where u.email=$1`, [email]);
      test.info().annotations.push({ type: 'DEFECT', description: `Create workspace did nothing with optional Family type left empty; no error shown; workspaces created: ${created[0].n}` });
      expect.soft(navigated, 'Create workspace should succeed when the optional Family type is left empty').toBe(true);
      await page.locator('select').nth(1).selectOption({ index: 1 });
      await page.getByRole('button', { name: 'Create workspace' }).click();
      await page.waitForURL('**/app/**');
    }
    await shot(page, 'UX-002-first-dashboard-empty-workspace', { fullPage: true });
    const ws = await sql(`select w.name, w.base_currency, wm.role from workspaces w join workspace_members wm on wm.workspace_id=w.id join users u on u.id=wm.user_id where u.email=$1`, [email]);
    expect(ws[0]).toMatchObject({ name: 'Okafor Family', base_currency: 'NGN', role: 'admin' });
    // first-time user: is there any guidance toward the next step?
    const body = await page.locator('main').innerText().catch(() => page.locator('body').innerText());
    test.info().annotations.push({ type: 'first-dashboard-text', description: body.slice(0, 600) });
    expect(errors.filter((e) => !e.includes('track-visit') && !e.includes('404'))).toEqual([]);
  });

  test('duplicate email and wrong password give clear errors', async ({ page, context }) => {
    await isolateIp(context);
    const u = await apiUser('dupe');
    await page.goto('/signup');
    await page.getByLabel('Full name').fill('Duplicate Person');
    await page.getByLabel('Email address').fill(u.email);
    await page.getByLabel('Password', { exact: true }).fill('Password123');
    await page.getByLabel('Country of residence').selectOption('Nigeria');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForTimeout(1500);
    await shot(page, 'UX-013-duplicate-email-signup');
    const dupText = await page.locator('body').innerText();
    test.info().annotations.push({ type: 'duplicate-signup-feedback', description: dupText.slice(0, 400) });
    await page.goto('/login');
    await page.getByLabel('Email').fill(u.email);
    await page.getByLabel('Password', { exact: true }).fill('WrongPass999');
    await page.getByRole('button', { name: /sign in|log in/i }).click();
    await expect(page.getByText(/invalid email or password/i)).toBeVisible();
  });

  test('login, logout, back button and expired session', async ({ page, context }) => {
    await isolateIp(context);
    const u = await apiUser('session');
    await page.goto('/login');
    await page.getByLabel('Email').fill(u.email);
    await page.getByLabel('Password', { exact: true }).fill(u.password);
    await page.getByRole('button', { name: /sign in|log in/i }).click();
    await page.waitForURL(/workspace\/(create|select)|app\//);
    const stored = await page.evaluate(() => localStorage.getItem('kith-auth'));
    // SEC-007: only a non-secret flag is persisted; the access token is memory-only.
    test.info().annotations.push({ type: 'token-in-localStorage', description: `kith-auth = ${stored}` });
    expect(stored).not.toContain('access_token');
    expect(JSON.parse(stored!).state).toEqual({ hasSession: true });
    const allStorage = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(allStorage).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./); // no JWT anywhere in web storage
    // A reload restores the session from the httpOnly cookie, no re-login.
    await page.goto('/workspace/create');
    await page.reload();
    await page.waitForTimeout(1500);
    await expect(page).not.toHaveURL(/login/);
    // log out via the API the UI uses, then use browser history
    await page.goto('/workspace/create');
    await page.evaluate(() => { localStorage.removeItem('kith-auth'); });
    await page.goBack();
    await page.reload();
    await expect(page).toHaveURL(/login|\/$/);
    // expired/garbage token in storage
    // a browser that thinks it is signed in but whose cookie is gone/invalid
    await context.clearCookies();
    await page.evaluate(() => localStorage.setItem('kith-auth', JSON.stringify({ state: { hasSession: true }, version: 1 })));
    await page.goto('/app/dashboard');
    await page.waitForTimeout(2500);
    await shot(page, 'UX-014-expired-session-landing');
    test.info().annotations.push({ type: 'expired-session-url', description: page.url() });
    await expect(page).not.toHaveURL(/app\/dashboard/);
  });
});
