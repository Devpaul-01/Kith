import { Page, BrowserContext, test } from '@playwright/test';
import { createRequire } from 'module';
const req = createRequire(import.meta.url);
const { Client } = req('../../backend/node_modules/pg');

export const API = 'http://localhost:3000';
export const EVIDENCE = '../audit-evidence';
const RUN = Date.now().toString(36);
let n = 0;
const ip = () => `10.88.${Math.floor(Math.random() * 250)}.${(n++ % 250) + 1}`;

export async function call(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.headers || {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, data: json?.data };
}

export interface U { email: string; password: string; token: string; name: string; memberId?: string }
export async function apiUser(label: string, name?: string): Promise<U> {
  const email = `audit+e2e-${label}-${RUN}-${n++}@kith.test`;
  const password = 'AuditPass123';
  const full = name || `E2E ${label}`;
  const r = await call('POST', '/v1/auth/signup', { body: { email, password, full_name: full, country_of_residence: 'Nigeria' } });
  if (r.status >= 300) throw new Error('signup ' + JSON.stringify(r.json));
  return { email, password, token: r.data.access_token, name: full };
}

/** Admin + members, one money-enabled event with everyone as participant. */
export async function seed(tag: string, { members = 1, target = 50000, currency = 'NGN' } = {}) {
  const admin = await apiUser(`${tag}-admin`, `Adaeze ${tag}`);
  const ws = await call('POST', '/v1/workspaces', { token: admin.token, body: { name: `${tag} Family`, base_currency: currency } });
  const workspaceId = ws.data.id || ws.data.workspace?.id;
  const ms: U[] = [];
  for (let i = 0; i < members; i++) {
    const u = await apiUser(`${tag}-m${i}`, `Tunde${i} ${tag}`);
    const inv = await call('POST', `/v1/workspaces/${workspaceId}/invites`, { token: admin.token, body: {} });
    const acc = await call('POST', `/v1/invites/${inv.data.token}/accept`, { token: u.token, body: {} });
    u.memberId = acc.data.member?.id || acc.data.member_id || acc.data.id;
    ms.push(u);
  }
  const list = await call('GET', `/v1/workspaces/${workspaceId}/members`, { token: admin.token });
  admin.memberId = (list.data.members || list.data).find((x: any) => x.role === 'admin').id;
  const ct = await call('POST', `/v1/workspaces/${workspaceId}/containers`, { token: admin.token, body: { name: `${tag} Wedding Fund`, container_type: 'event', enable_money: true, budget_target: 200000, budget_currency: currency } });
  const containerId = ct.data.id || ct.data.container?.id;
  await call('POST', `/v1/workspaces/${workspaceId}/containers/${containerId}/participants`, { token: admin.token, body: { participants: [admin, ...ms].map((u) => ({ workspace_member_id: u.memberId, money_enabled: true, target: { amount: target, currency } })) } });
  return { admin, members: ms, workspaceId, containerId, base: `/v1/workspaces/${workspaceId}/containers/${containerId}` };
}

/**
 * Signs a seeded API user into the browser the way the app now restores a session:
 * the persisted flag says "signed in" and the (stubbed) refresh endpoint hands back
 * that user's access token, exactly what the httpOnly refresh cookie does for real.
 * The access token itself is never written to localStorage any more (SEC-007).
 * Real cookie + UI-login behaviour is covered in 01-onboarding and 06-regression.
 */
export async function signInAs(ctx: BrowserContext, u: U, workspaceId?: string) {
  await ctx.route('**/v1/auth/refresh', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    headers: { 'access-control-allow-origin': route.request().headers()['origin'] || '*', 'access-control-allow-credentials': 'true' },
    body: JSON.stringify({ success: true, data: { access_token: u.token, expires_in: 3600 } }),
  }));
  await ctx.addInitScript(([t, w]) => {
    if (sessionStorage.getItem('audit-seeded')) return; // seed once per tab so logout/expiry tests behave
    sessionStorage.setItem('audit-seeded', '1');
    localStorage.setItem('kith-auth', JSON.stringify({ state: { hasSession: !!t }, version: 1 }));
    if (w) localStorage.setItem('kith-workspace', JSON.stringify({ state: { activeWorkspaceId: w }, version: 0 }));
    localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now()));
  }, [u.token, workspaceId || '']);
  await isolateIp(ctx);
}

export async function isolateIp(ctx: BrowserContext) {
  // Every browser test gets its own client IP at the API so the shared
  // per-IP limiters (see SEC-004) don't make unrelated tests flaky.
  const myIp = ip();
  await ctx.route('http://localhost:3000/**', (route) => route.fallback({ headers: { ...route.request().headers(), 'x-forwarded-for': myIp } }));
}

export async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/kith' });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}

export async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(400);
  const path = `${EVIDENCE}/${name}.png`;
  await page.screenshot({ path, fullPage: opts.fullPage ?? false });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

export function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL_CONNECTION_FAILED|fonts\.g|accounts\.google/.test(m.text())) errors.push('console: ' + m.text().slice(0, 200)); });
  return errors;
}
