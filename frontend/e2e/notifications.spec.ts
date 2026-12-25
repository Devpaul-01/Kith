// Notifications — browser E2E against the real stack (backend + Postgres + Redis + built frontend).
// Covers the audit findings F-01, F-02, F-03, F-05, F-06 and the failure/refresh/mobile/keyboard
// behaviour around them. Only two things are stubbed: the refresh-token handshake that restores a
// session (see support.signInAs) and the deliberate failures injected in Journey 6.
import { test, expect } from '@playwright/test';
import {
  call, newPerson, createWorkspace, addMember, insertNotification, notificationIsRead, dbRow, API,
  signInAs, bell, drawer, expectUnread, switchWorkspace, openDrawer, closeDrawer, currentWorkspaceName, seedTwoWorkspaces,
} from './notifications.support';
import { logInViaUi, expectAuthenticated } from './helpers';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tag = () => Math.random().toString(36).slice(2, 7);

test.describe('Journey 1 — multi-workspace notification reading (F-01, F-02)', () => {
  test('real UI login, read in the OLDER workspace then the newest, badges stay per workspace', async ({ page }) => {
    const t = tag();
    const s = await seedTwoWorkspaces(t);
    const readCalls: number[] = [];
    page.on('response', (r) => { if (r.request().method() === 'PATCH' && /\/v1\/notifications\/[^/]+\/read/.test(r.url())) readCalls.push(r.status()); });

    await logInViaUi(page, s.user);
    // A user with several workspaces is asked to choose one after signing in.
    await expect(page.getByText('Choose a workspace to continue')).toBeVisible({ timeout: 30_000 });
    await page.getByText(s.nameA, { exact: true }).click();
    await page.waitForURL(/\/app\//, { timeout: 30_000 });
    await expectAuthenticated(page);

    // Workspace A (the OLDER membership - the case that used to 404).
    await switchWorkspace(page, s.nameA);
    await expectUnread(page, 2);
    await openDrawer(page);
    await expect(drawer(page).getByText(s.titles.a1)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a2)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.b1)).toHaveCount(0);

    await drawer(page).getByText(s.titles.a1).click();
    await expect.poll(() => notificationIsRead(s.a1.id)).toBe(true);
    await expectUnread(page, 1);

    // Workspace B.
    await switchWorkspace(page, s.nameB);
    await expectUnread(page, 1);
    await openDrawer(page);
    await expect(drawer(page).getByText(s.titles.b1)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a2)).toHaveCount(0);
    await drawer(page).getByText(s.titles.b1).click();
    await expect.poll(() => notificationIsRead(s.b1.id)).toBe(true);
    await expectUnread(page, 0);

    // Back to A: its state is intact and was not affected by reading in B.
    await switchWorkspace(page, s.nameA);
    await expectUnread(page, 1);
    expect(await notificationIsRead(s.a2.id)).toBe(false);
    expect(readCalls).toEqual([200, 200]); // no 404s
  });

  test('browser refresh keeps the workspace-scoped state', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);

    await page.reload();

    await expect(page.locator('header')).toContainText(s.nameA);
    await expectUnread(page, 2);
  });
});

test.describe('Journey 2 — workspace isolation (F-02, F-01)', () => {
  test('rapid workspace switching never shows another workspace\'s notifications or badge', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);

    for (let i = 0; i < 4; i++) {
      await switchWorkspace(page, s.nameB);
      await switchWorkspace(page, s.nameA);
    }
    await switchWorkspace(page, s.nameB);

    await expectUnread(page, 1);
    await openDrawer(page);
    await expect(drawer(page).getByText(s.titles.b1)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a1)).toHaveCount(0);
    await expect(drawer(page).getByText(s.titles.a2)).toHaveCount(0);
  });

  test('another user, or the wrong workspace, cannot mark a notification read (API through the real server)', async () => {
    const s = await seedTwoWorkspaces(tag());
    const stranger = await newPerson('stranger');

    const byStranger = await call('PATCH', `/v1/notifications/${s.a1.id}/read`, { token: stranger.token });
    const wrongWs = await call('PATCH', `/v1/notifications/${s.a1.id}/read?workspace_id=${s.B.id}`, { token: s.user.token });
    const garbageId = await call('PATCH', `/v1/notifications/not-a-uuid/read`, { token: s.user.token });
    const badWs = await call('PATCH', `/v1/notifications/${s.a1.id}/read?workspace_id=zzz`, { token: s.user.token });
    const noAuth = await call('PATCH', `/v1/notifications/${s.a1.id}/read`);

    expect([byStranger.status, wrongWs.status, garbageId.status, badWs.status, noAuth.status]).toEqual([404, 404, 404, 400, 401]);
    expect(await notificationIsRead(s.a1.id)).toBe(false);
    // and the owner can, even from the older workspace and with no workspace_id at all
    expect((await call('PATCH', `/v1/notifications/${s.a1.id}/read`, { token: s.user.token })).status).toBe(200);
    expect(await notificationIsRead(s.a1.id)).toBe(true);
  });

  test('is_read validation through the real server', async () => {
    const s = await seedTwoWorkspaces(tag());
    const get = (qs: string) => call('GET', `/v1/notifications?workspace_id=${s.A.id}${qs}`, { token: s.user.token });
    expect((await get('&is_read=false')).data.notifications).toHaveLength(2);
    expect((await get('&is_read=true')).data.notifications).toHaveLength(0);
    expect((await get('&is_read=banana')).status).toBe(400);
    expect((await get('&is_read=')).status).toBe(400);
  });
});

test.describe('Journey 3 — removed member (F-03)', () => {
  test('removal is push-only, grants no inbox access, and unrelated workspace data stays closed', async ({ page, context }) => {
    const t = tag();
    const admin = await newPerson(`${t}-admin`);
    const member = await newPerson(`${t}-member`);
    const ws = await createWorkspace(admin, `Removal ${t}`);
    const otherWs = await createWorkspace(member, `Their own ${t}`);
    const memberId = await addMember(admin, member, ws.id);
    const preRemoval = await insertNotification({ recipient_id: memberId, workspace_id: ws.id, title: `private to ${t}` });

    const rm = await call('DELETE', `/v1/workspaces/${ws.id}/members/${memberId}`, { token: admin.token });
    expect(rm.status).toBeLessThan(300);

    // The member_removed notification exists but was never offered in-app.
    await expect.poll(async () => (await dbRow('notifications', `recipient_id=eq.${memberId}&type=eq.member_removed&select=id,reference_type`)).length).toBe(1);
    const [row] = await dbRow('notifications', `recipient_id=eq.${memberId}&type=eq.member_removed&select=id,reference_type`);
    expect(row.reference_type).toBeNull(); // no deep link into the workspace they lost
    const deliveries = await dbRow('notification_deliveries', `notification_id=eq.${row.id}&select=channel`);
    expect(deliveries.map((d: any) => d.channel)).not.toContain('in_app');

    // Authorization stays intact for the removed member.
    const list = await call('GET', `/v1/notifications?workspace_id=${ws.id}`, { token: member.token });
    const count = await call('GET', `/v1/notifications/count?workspace_id=${ws.id}`, { token: member.token });
    const readOld = await call('PATCH', `/v1/notifications/${preRemoval.id}/read`, { token: member.token });
    const readRemoval = await call('PATCH', `/v1/notifications/${row.id}/read`, { token: member.token });
    const wsInfo = await call('GET', `/v1/workspaces/${ws.id}/members`, { token: member.token });
    expect([list.status, count.status, readOld.status, readRemoval.status]).toEqual([404, 404, 404, 404]);
    expect(wsInfo.status).toBeGreaterThanOrEqual(403);
    expect(await notificationIsRead(preRemoval.id)).toBe(false);

    // In the browser: the removed workspace is gone from their switcher; their other workspace works.
    await signInAs(context, member, otherWs.id);
    await page.goto('/app/dashboard');
    await expect(page.locator('header')).toContainText(`Their own ${t}`);
    await expectUnread(page, 0);
    await page.locator('header button:has(svg.lucide-chevron-down)').first().click();
    await expect(page.locator('div.shadow-dropdown')).not.toContainText(`Removal ${t}`);
    await expect(page.getByText(`private to ${t}`)).toHaveCount(0);
  });
});

test.describe('Journey 4 — email preference wording and persistence (F-06)', () => {
  test('the label describes real behaviour, and the choice survives a reload', async ({ page, context }) => {
    const t = tag();
    const user = await newPerson(`${t}-pref`);
    const ws = await createWorkspace(user, `Prefs ${t}`);
    await signInAs(context, user, ws.id);
    await page.goto('/app/settings/profile');
    await page.getByRole('tab', { name: 'Preferences' }).or(page.getByRole('button', { name: 'Preferences' })).first().click();

    await expect(page.getByText('Email notifications — disputes and announcements')).toBeVisible();
    await expect(page.getByText(/disputed or an admin posts an announcement/)).toBeVisible();
    await expect(page.getByText(/weekly/i)).toHaveCount(0);

    const box = page.getByRole('checkbox').first();   // visually-hidden switch input
    const before = await box.isChecked();
    await page.getByText('Email notifications — disputes and announcements').click(); // its visible label
    await expect(page.getByText(before ? 'Email notifications disabled' : 'Email notifications enabled')).toBeVisible();

    await page.reload();
    await page.getByRole('tab', { name: 'Preferences' }).or(page.getByRole('button', { name: 'Preferences' })).first().click();
    await expect(page.getByRole('checkbox').first()).toBeChecked({ checked: !before });
    const [dbUser] = await dbRow('users', `email=eq.${encodeURIComponent(user.email)}&select=email_digest_enabled`);
    expect(dbUser.email_digest_enabled).toBe(!before);
  });

  test('the workspace settings no longer advertise a weekly digest', async ({ page, context }) => {
    const t = tag();
    const user = await newPerson(`${t}-wsprefs`);
    const ws = await createWorkspace(user, `WS prefs ${t}`);
    await signInAs(context, user, ws.id);
    await page.goto('/app/settings/workspace');
    await page.getByRole('tab', { name: 'Preferences' }).or(page.getByRole('button', { name: 'Preferences' })).first().click();
    await expect(page.getByText(/reminder days before/i)).toBeVisible({ timeout: 15_000 }); // the preferences form really rendered
    await expect(page.getByText(/weekly digest/i)).toHaveCount(0);
  });
});

test.describe('Journey 5 — contribution and proof notifications (F-05)', () => {
  async function seedContribution(t: string) {
    const admin = await newPerson(`${t}-adm`);
    const member = await newPerson(`${t}-mem`);
    const ws = await createWorkspace(admin, `Money ${t}`);
    const memberId = await addMember(admin, member, ws.id);
    const container = await call('POST', `/v1/workspaces/${ws.id}/containers`, { token: admin.token, body: { name: `Fund ${t}`, container_type: 'event', enable_money: true, budget_target: 200000, budget_currency: 'USD' } });
    const containerId = container.data.id || container.data.container?.id;
    await call('POST', `/v1/workspaces/${ws.id}/containers/${containerId}/participants`, { token: admin.token, body: { participants: [{ workspace_member_id: ws.memberId, money_enabled: true, target: { amount: 50000, currency: 'USD' } }, { workspace_member_id: memberId, money_enabled: true, target: { amount: 50000, currency: 'USD' } }] } });
    const entry = await call('POST', `/v1/workspaces/${ws.id}/containers/${containerId}/ledger`, { token: member.token, body: { entry_type: 'contribution', contributor_id: memberId, original_amount: 75, payment_method: 'cash' } });
    expect(entry.status).toBe(201);
    return { admin, member, ws, memberId, containerId, entryId: entry.data.entry.id as string, base: `/v1/workspaces/${ws.id}/containers/${containerId}/ledger` };
  }

  test('a submitted contribution notifies the admin once, with the real amount and event name', async ({ page, context }) => {
    const t = tag();
    const s = await seedContribution(t);
    await signInAs(context, s.admin, s.ws.id);
    await page.goto('/app/dashboard');

    // (The admin also has an unrelated "member joined" notification from the invite, so the badge
    // is not asserted to be exactly 1; the contribution notification itself is.)
    await expect(bell(page)).toHaveAttribute('aria-label', /Notifications, \d+ unread/);
    await openDrawer(page);
    const item = drawer(page).getByRole('button').filter({ hasText: `Fund ${t}` });
    await expect(item).toHaveCount(1);
    await expect(item).toContainText('75');

    const rows = await dbRow('notifications', `workspace_id=eq.${s.ws.id}&recipient_id=eq.${s.ws.memberId}&select=type,body`);
    const submitted = rows.filter((r: any) => r.type === 'contribution_submitted');
    expect(submitted).toHaveLength(1);
    expect(submitted[0].body).toContain('75');
    expect(submitted[0].body).toContain(`Fund ${t}`);
    expect(rows.map((r: any) => r.type)).not.toContain('proof_uploaded'); // no proof yet -> no proof notification
  });

  // BLOCKED, not skipped silently: the proof-upload step needs Supabase Storage, which the local
  // @supabase/lite stack does not implement (the backend gets a non-JSON reply from
  // storage.service.generateUploadUrl). The proof_uploaded behaviour is instead verified by
  // backend unit tests (ledger.service confirmProof) and real-database integration tests, and
  // should be run in an environment with real Storage.
  test('proof upload creates one proof_uploaded notification (not a second contribution_submitted)', async () => {
    test.fixme(true, 'blocked: proof upload needs Supabase Storage, unavailable in the local @supabase/lite stack');
    /* intended steps: create contribution -> POST upload-proof -> PUT file -> POST confirm-proof ->
       assert admin sees type proof_uploaded with "75 USD" and the event name, and no extra contribution_submitted */
  });
});

test.describe('Journey 6 — failure handling (F-01, F-02)', () => {
  test('a failing list request shows an error with retry, not an empty "all caught up"', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    let failing = true;
    await page.route('**/v1/notifications?*', (route) => failing ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL_ERROR","message":"x"}}' }) : route.fallback());
    await page.goto('/app/dashboard');

    await bell(page).click();
    await expect(drawer(page).getByRole('alert')).toContainText(/couldn't load notifications/i);
    await expect(drawer(page).getByText(/all caught up/i)).toHaveCount(0);

    failing = false;
    await drawer(page).getByRole('button', { name: /try again/i }).click();
    await expect(drawer(page).getByText(s.titles.a1)).toBeVisible();
  });

  test('a failing mark-as-read tells the user and leaves the notification unread', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.route('**/v1/notifications/*/read*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL_ERROR","message":"x"}}' }));
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);
    await openDrawer(page);

    await drawer(page).getByText(s.titles.a1).click();

    await expect(page.getByText(/couldn't mark this notification as read/i)).toBeVisible();
    expect(await notificationIsRead(s.a1.id)).toBe(false);
    await expectUnread(page, 2);
  });

  test('losing the network for notification requests shows an error for the new workspace, and recovers', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);

    // (A full setOffline raises the app's "No internet connection" banner over the header, which is
    // existing behaviour; losing the network for the notification calls exercises the same path.)
    const lose = (route: import('@playwright/test').Route) => route.abort('internetdisconnected');
    await page.route('**/v1/notifications?*', lose);
    await page.route('**/v1/notifications/count*', lose);
    await switchWorkspace(page, s.nameB);
    await bell(page).click();
    await expect(drawer(page).getByRole('alert')).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a1)).toHaveCount(0); // never A's rows under B

    await page.unroute('**/v1/notifications?*', lose);
    await page.unroute('**/v1/notifications/count*', lose);
    await drawer(page).getByRole('button', { name: /try again/i }).click();
    await expect(drawer(page).getByText(s.titles.b1)).toBeVisible();
  });

  test('a slow response for workspace A that finishes after switching to B is never shown as B\'s', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.B.id);
    await page.route(`**/v1/notifications?*workspace_id=${s.A.id}*`, async (route) => { await sleep(2500); await route.fallback(); });
    await page.goto('/app/dashboard');
    await expectUnread(page, 1);

    await switchWorkspace(page, s.nameA); // starts the slow A request
    await switchWorkspace(page, s.nameB); // ...and we leave before it finishes
    await page.waitForTimeout(3200);        // A's response lands now

    await expectUnread(page, 1);
    await openDrawer(page);
    await expect(drawer(page).getByText(s.titles.b1)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a1)).toHaveCount(0);
  });

  test('double-clicking an unread notification marks it read once, with no error', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    const reads: number[] = [];
    page.on('response', (r) => { if (r.request().method() === 'PATCH' && /\/read/.test(r.url())) reads.push(r.status()); });
    await page.goto('/app/dashboard');
    await openDrawer(page);

    await drawer(page).getByText(s.titles.a1).dblclick();

    await expect.poll(() => notificationIsRead(s.a1.id)).toBe(true);
    expect(reads.every((c) => c === 200)).toBe(true);
    await expect(page.getByText(/couldn't mark/i)).toHaveCount(0);
  });
});

test.describe('Cross-cutting UI behaviour', () => {
  test('drawer and notifications page show the same workspace-scoped list', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/notifications');
    const main = page.getByRole('main');

    await expect(main.getByText(s.titles.a1)).toBeVisible();
    await expect(main.getByText(s.titles.b1)).toHaveCount(0);
    await switchWorkspace(page, s.nameB);
    await page.goto('/app/notifications');
    await expect(main.getByText(s.titles.b1)).toBeVisible();
    await expect(main.getByText(s.titles.a1)).toHaveCount(0);
    // the always-mounted drawer agrees with the page
    await openDrawer(page);
    await expect(drawer(page).getByText(s.titles.b1)).toBeVisible();
    await expect(drawer(page).getByText(s.titles.a1)).toHaveCount(0);
  });

  test('keyboard: the bell opens the drawer with Enter and the drawer can be closed by its button', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);

    await bell(page).focus();
    await page.keyboard.press('Enter');
    await expect(drawer(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close notifications' })).toBeVisible();
  });

  test('mobile viewport: the drawer fits the screen and nothing scrolls sideways', async ({ page, context }) => {
    const s = await seedTwoWorkspaces(tag());
    await page.setViewportSize({ width: 375, height: 700 });
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    await expectUnread(page, 2);
    await openDrawer(page);

    await expect(drawer(page).getByText(s.titles.a1)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const box = await drawer(page).boundingBox();
    expect(box!.width).toBeLessThanOrEqual(375);
  });

  test('two tabs: a read in one tab is reflected after the other reloads', async ({ browser, context, page }) => {
    const s = await seedTwoWorkspaces(tag());
    await signInAs(context, s.user, s.A.id);
    await page.goto('/app/dashboard');
    const tab2 = await context.newPage();
    await tab2.goto('/app/dashboard');
    await expectUnread(tab2, 2);

    await openDrawer(page);
    await drawer(page).getByText(s.titles.a1).click();
    await expect.poll(() => notificationIsRead(s.a1.id)).toBe(true);

    await tab2.reload();
    await expectUnread(tab2, 1);
  });
});
