import { test, expect } from '@playwright/test';
import { seed, signInAs, isolateIp, shot, sql, collectErrors } from './support';

test.describe('Invites, joining and role boundaries', () => {
  test('admin creates invite in UI, new person joins through it, link is single-use', async ({ browser }) => {
    const s = await seed('inv', { members: 0 });
    // --- admin generates a link from the header button
    const adminCtx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    await signInAs(adminCtx, s.admin, s.workspaceId);
    const admin = await adminCtx.newPage();
    await admin.goto('/app/dashboard');
    await admin.getByTitle('Invite members').click();
    await shot(admin, 'UX-040-invite-modal-before-link');
    await admin.getByRole('button', { name: /create|generate/i }).first().click();
    await admin.waitForTimeout(1500);
    await shot(admin, 'UX-041-invite-modal-link-created');
    const modalText = await admin.getByRole('dialog').innerText().catch(() => '');
    test.info().annotations.push({ type: 'invite-modal-text', description: modalText.slice(0, 500) });
    const inv = await sql(`select token, expires_at, used_at from invite_links where workspace_id=$1 order by created_at desc limit 1`, [s.workspaceId]);
    expect(inv).toHaveLength(1);
    const token = inv[0].token;
    test.info().annotations.push({ type: 'invite-expiry', description: String(inv[0].expires_at) });

    // --- logged-out invitee opens the link
    const newCtx = await browser.newContext();
    await isolateIp(newCtx);
    const p = await newCtx.newPage();
    const errors = collectErrors(p);
    await p.goto(`/invite/${token}`);
    await expect(p.getByText("You're invited!")).toBeVisible();
    await shot(p, 'UX-042-invite-landing-logged-out');
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.waitForURL('**/signup');
    const email = `audit+invitee-${Date.now()}@kith.test`;
    await p.getByLabel('Full name').fill('Chiamaka Invitee');
    await p.getByLabel('Email address').fill(email);
    await p.getByLabel('Password', { exact: true }).fill('Password123');
    await p.getByLabel('Country of residence').selectOption('Nigeria');
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.waitForURL(`**/invite/${token}`, { timeout: 15000 });
    await shot(p, 'UX-043-invite-after-signup-accept');
    await p.getByRole('button', { name: 'Accept Invitation' }).click();
    await p.waitForURL('**/app/dashboard', { timeout: 15000 });
    await shot(p, 'UX-044-invitee-first-dashboard', { fullPage: true });
    const joined = await sql(`select wm.role from workspace_members wm join users u on u.id=wm.user_id where u.email=$1 and wm.workspace_id=$2`, [email, s.workspaceId]);
    expect(joined).toHaveLength(1);
    expect(joined[0].role).toBe('member');
    test.info().annotations.push({ type: 'invitee-console-errors', description: errors.join(' | ').slice(0, 800) });

    // --- a second person tries the same link
    const thirdCtx = await browser.newContext();
    await isolateIp(thirdCtx);
    const p3 = await thirdCtx.newPage();
    await p3.goto(`/invite/${token}`);
    await p3.waitForTimeout(1500);
    await shot(p3, 'UX-045-reused-invite-link');
    await expect(p3.getByText(/invalid or has expired/i)).toBeVisible();
    // The message does not tell the second person *why* (already used) or what to do next.
    await adminCtx.close(); await newCtx.close(); await thirdCtx.close();
  });

  test('member cannot reach admin screens or confirm money', async ({ browser }) => {
    const s = await seed('role', { members: 1 });
    const m = s.members[0];
    const ctx = await browser.newContext();
    await signInAs(ctx, m, s.workspaceId);
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    const results: Record<string, string> = {};
    for (const path of ['/app/disputes', '/app/settings/workspace', '/app/groups', `/app/containers/${s.containerId}/participants`, `/app/containers/${s.containerId}/cycles`]) {
      await page.goto(path);
      await page.waitForTimeout(1500);
      results[path] = new URL(page.url()).pathname;
      expect(results[path], `member must not stay on ${path}`).not.toBe(path);
    }
    test.info().annotations.push({ type: 'member-admin-route-results', description: JSON.stringify(results) });
    // header invite button is admin-only
    await page.goto('/app/dashboard');
    await expect(page.getByTitle('Invite members')).toHaveCount(0);
    // member records a payment; it must stay pending and member gets no confirm control
    const r = await fetch(`http://localhost:3000${s.base}/ledger`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${m.token}`, 'x-forwarded-for': '10.77.0.9' }, body: JSON.stringify({ entry_type: 'contribution', original_amount: 7000, original_currency: 'NGN', base_amount: 7000, note: 'role test' }) });
    expect(r.status).toBeLessThan(300);
    await page.goto(`/app/containers/${s.containerId}/ledger`);
    await page.waitForTimeout(1500);
    await shot(page, 'UX-046-member-ledger-view');
    await expect(page.getByRole('button', { name: /confirm/i })).toHaveCount(0);
    const st = await sql(`select status from ledger_entries where container_id=$1 and note='role test'`, [s.containerId]);
    expect(st[0].status).toBe('pending');
    test.info().annotations.push({ type: 'console', description: errors.join(' | ').slice(0, 600) });
    await ctx.close();
  });

  test('member removed by admin is locked out on next navigation', async ({ browser }) => {
    const s = await seed('rm', { members: 1 });
    const m = s.members[0];
    const ctx = await browser.newContext();
    await signInAs(ctx, m, s.workspaceId);
    const page = await ctx.newPage();
    await page.goto(`/app/containers/${s.containerId}/summary`);
    await page.waitForTimeout(1200);
    const rm = await fetch(`http://localhost:3000/v1/workspaces/${s.workspaceId}/members/${m.memberId}`, { method: 'DELETE', headers: { authorization: `Bearer ${s.admin.token}`, 'x-forwarded-for': '10.77.0.10' } });
    test.info().annotations.push({ type: 'remove-status', description: String(rm.status) });
    await page.reload();
    await page.waitForTimeout(2500);
    await shot(page, 'UX-047-removed-member-after-reload');
    const txt = await page.locator('body').innerText();
    test.info().annotations.push({ type: 'removed-member-sees', description: `${new URL(page.url()).pathname} :: ${txt.slice(0, 300)}` });
    expect(txt).not.toContain('rm Wedding Fund');
    await ctx.close();
  });
});
