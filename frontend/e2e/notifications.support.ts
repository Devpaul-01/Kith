// Support for the notifications E2E journeys (e2e/notifications.spec.ts).
// Real backend, real Postgres, real Redis, real browser. Test data is created through the
// public API (signup, workspaces, invites, containers, ledger) and, where a precise
// notification state is needed, inserted with the service-role key - never production data.
import { BrowserContext, Page, expect } from '@playwright/test';

export const API = 'http://localhost:3000';
const SUPABASE_URL = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
const SERVICE_KEY = process.env.SUPABASE_SECRET_KEY || '';
const RUN = Date.now().toString(36);
let seq = 0;
const nextIp = () => `10.99.${Math.floor(Math.random() * 250)}.${(seq++ % 250) + 1}`;

export async function call(method: string, path: string, opts: { token?: string; body?: unknown; ip?: string } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': opts.ip || nextIp(), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, data: json?.data };
}

export interface Person { email: string; password: string; token: string; name: string; id?: string }

export async function newPerson(label: string): Promise<Person> {
  const email = `notif+${label}-${RUN}-${seq++}@kith.test`;
  const password = 'NotifPass123';
  const name = `E2E ${label}`;
  const r = await call('POST', '/v1/auth/signup', { body: { email, password, full_name: name, country_of_residence: 'Nigeria' } });
  if (r.status >= 300) throw new Error('signup failed: ' + JSON.stringify(r.json));
  return { email, password, token: r.data.access_token, name };
}

export async function createWorkspace(p: Person, name: string) {
  const r = await call('POST', '/v1/workspaces', { token: p.token, body: { name, base_currency: 'USD' } });
  if (r.status >= 300) throw new Error('workspace failed: ' + JSON.stringify(r.json));
  const id = r.data.id || r.data.workspace?.id;
  return { id: id as string, memberId: await memberIdOf(p, id) };
}

/** Member id of the caller's admin membership (a freshly created workspace has exactly one member). */
export async function memberIdOf(p: Person, workspaceId: string) {
  const r = await call('GET', `/v1/workspaces/${workspaceId}/members`, { token: p.token });
  const list = r.data.members || r.data;
  return list.find((m: any) => m.role === 'admin').id as string;
}

export async function addMember(admin: Person, member: Person, workspaceId: string) {
  const inv = await call('POST', `/v1/workspaces/${workspaceId}/invites`, { token: admin.token, body: {} });
  const acc = await call('POST', `/v1/invites/${inv.data.token}/accept`, { token: member.token, body: {} });
  if (acc.status >= 300) throw new Error('accept failed: ' + JSON.stringify(acc.json));
  const list = (await call('GET', `/v1/workspaces/${workspaceId}/members`, { token: admin.token })).data;
  const members = list.members || list;
  return members.find((m: any) => m.role !== 'admin').id as string;
}

// ── service-role REST (seeding + verification only) ──────────────────────────
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json', prefer: 'return=representation', ...(init.headers || {}) } });

export async function insertNotification(n: { recipient_id: string; workspace_id: string; title: string; type?: string; is_read?: boolean }) {
  const res = await rest('notifications', { method: 'POST', body: JSON.stringify({ type: 'task_assigned', body: 'e2e', is_read: false, ...n }) });
  if (!res.ok) throw new Error('notification insert failed: ' + (await res.text()));
  return (await res.json())[0] as { id: string };
}

export async function dbRow(table: string, query: string) {
  const res = await rest(`${table}?${query}`);
  return (await res.json()) as any[];
}
export const notificationIsRead = async (id: string) => (await dbRow('notifications', `id=eq.${id}&select=is_read`))[0]?.is_read as boolean;

// ── browser helpers ──────────────────────────────────────────────────────────
/** Restores a session the way the app does on reload: persisted flag + refresh endpoint handing back the token. */
export async function signInAs(ctx: BrowserContext, p: Person, activeWorkspaceId?: string) {
  const ip = nextIp();
  await ctx.route(`${API}/**`, (route) => route.fallback({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  await ctx.route('**/v1/auth/refresh', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    headers: { 'access-control-allow-origin': route.request().headers()['origin'] || '*', 'access-control-allow-credentials': 'true' },
    body: JSON.stringify({ success: true, data: { access_token: p.token, expires_in: 3600 } }),
  }));
  await ctx.addInitScript(([w]) => {
    if (sessionStorage.getItem('notif-e2e-seeded')) return;
    sessionStorage.setItem('notif-e2e-seeded', '1');
    localStorage.setItem('kith-auth', JSON.stringify({ state: { hasSession: true }, version: 1 }));
    if (w) localStorage.setItem('kith-workspace', JSON.stringify({ state: { activeWorkspaceId: w }, version: 0 }));
    localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now()));
  }, [activeWorkspaceId || '']);
}

export const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ });
export const drawer = (page: Page) => page.locator('div.fixed.right-0').filter({ has: page.getByRole('heading', { name: 'Notifications' }) });
const switcherTrigger = (page: Page) => page.locator('header button:has(svg.lucide-chevron-down)').first();

export async function expectUnread(page: Page, n: number) {
  if (n === 0) await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications');
  else await expect(bell(page)).toHaveAttribute('aria-label', `Notifications, ${n} unread`);
}

export async function currentWorkspaceName(page: Page) {
  return (await switcherTrigger(page).innerText()).trim();
}

export async function switchWorkspace(page: Page, to: string) {
  if ((await currentWorkspaceName(page)) === to) return;
  await switcherTrigger(page).click();
  await page.locator('div.shadow-dropdown').getByRole('button', { name: to, exact: true }).click();
  await expect(switcherTrigger(page)).toContainText(to);
}

export async function openDrawer(page: Page) {
  await bell(page).click();
  await expect(drawer(page)).toBeVisible();
}
export async function closeDrawer(page: Page) {
  await page.getByRole('button', { name: 'Close notifications' }).click();
}

/** A person with two workspaces (A first, B second/newest) and notifications in each. */
export async function seedTwoWorkspaces(tag: string) {
  const user = await newPerson(`${tag}-u`);
  const nameA = `Alpha ${tag}`; const nameB = `Beta ${tag}`;
  const A = await createWorkspace(user, nameA);
  const B = await createWorkspace(user, nameB);
  const a1 = await insertNotification({ recipient_id: A.memberId, workspace_id: A.id, title: `A one ${tag}` });
  const a2 = await insertNotification({ recipient_id: A.memberId, workspace_id: A.id, title: `A two ${tag}` });
  const b1 = await insertNotification({ recipient_id: B.memberId, workspace_id: B.id, title: `B one ${tag}` });
  return { user, nameA, nameB, A, B, a1, a2, b1, titles: { a1: `A one ${tag}`, a2: `A two ${tag}`, b1: `B one ${tag}` } };
}
