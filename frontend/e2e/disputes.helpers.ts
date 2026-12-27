// Helpers for disputes.spec.ts. Data is seeded through the public API (real
// signup, invites, ledger entries, confirmation); the browser then signs in
// through the real login form. Nothing is stubbed.
import { type Browser, type BrowserContext, type Page, expect } from '@playwright/test';
import { logInViaUi } from './helpers';

export const API = process.env.E2E_API_URL || 'http://localhost:3000';
const PASSWORD = 'SecurePass123!';
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;

// Each actor presents its own client address so the API's per-IP limiters do not
// couple unrelated actors in one test run (same technique as the audit suites).
const randomIp = () => `10.${20 + Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 250)}.${(seq++ % 250) + 1}`;

export interface Actor { email: string; password: string; name: string; token: string; ip: string; memberId: string }

export async function api(method: string, path: string, actor?: Pick<Actor, 'token' | 'ip'>, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': actor?.ip ?? randomIp(),
      ...(actor?.token ? { authorization: `Bearer ${actor.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  return { status: res.status, data: json?.data, json };
}

async function must(method: string, path: string, actor?: Actor, body?: unknown) {
  const r = await api(method, path, actor, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
  return r.data;
}

export async function signUp(label: string, fullName: string): Promise<Actor> {
  const email = `disputes-${label}-${RUN}@example.test`;
  const actor: Actor = { email, password: PASSWORD, name: fullName, token: '', ip: randomIp(), memberId: '' };
  const data = await must('POST', '/v1/auth/signup', actor, {
    email, password: PASSWORD, full_name: fullName, country_of_residence: 'Nigeria',
  });
  if (!data?.access_token) {
    throw new Error('Signup returned no session. Run the local stack with e-mail confirmation off (see docs/e2e-local-setup.md).');
  }
  actor.token = data.access_token;
  return actor;
}

export async function createWorkspace(admin: Actor, name: string): Promise<string> {
  const data = await must('POST', '/v1/workspaces', admin, { name, base_currency: 'NGN' });
  return data.id ?? data.workspace?.id;
}

export async function join(admin: Actor, workspaceId: string, member: Actor) {
  const invite = await must('POST', `/v1/workspaces/${workspaceId}/invites`, admin, {});
  await must('POST', `/v1/invites/${invite.token}/accept`, member, {});
  const list = await must('GET', `/v1/workspaces/${workspaceId}/members`, admin);
  const rows = list.members ?? list;
  member.memberId = rows.find((m: any) => m.display_name === member.name).id;
  admin.memberId = rows.find((m: any) => m.role === 'admin').id;
}

export async function createEvent(admin: Actor, workspaceId: string, name: string, members: Actor[]): Promise<string> {
  const data = await must('POST', `/v1/workspaces/${workspaceId}/containers`, admin, {
    name, container_type: 'event', enable_money: true, budget_currency: 'NGN',
  });
  const containerId = data.id ?? data.container?.id;
  await must('POST', `/v1/workspaces/${workspaceId}/containers/${containerId}/participants`, admin, {
    participants: members.map((m) => ({ workspace_member_id: m.memberId, money_enabled: true })),
  });
  return containerId;
}

/** `member` records a payment and `admin` confirms it, so it can be disputed. */
export async function confirmedPayment(admin: Actor, member: Actor, workspaceId: string, containerId: string, amount: number) {
  const base = `/v1/workspaces/${workspaceId}/containers/${containerId}/ledger`;
  const data = await must('POST', base, member, {
    contributor_id: member.memberId, entry_type: 'contribution', original_amount: amount, payment_method: 'bank_transfer',
  });
  const entryId: string = data.entry?.id ?? data.id;
  await must('POST', `${base}/${entryId}/confirm`, admin, {});
  return entryId;
}

/** A browser context signed in through the real login form, on the given workspace. */
export async function signedIn(browser: Browser, actor: Actor, workspaceName: string, opts: Parameters<Browser['newContext']>[0] = {}) {
  const context: BrowserContext = await browser.newContext(opts);
  await context.addInitScript(() => localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now())));
  await context.route(`${API}/**`, (route) => route.fallback({ headers: { ...route.request().headers(), 'x-forwarded-for': actor.ip } }));
  const page = await context.newPage();
  await logInViaUi(page, actor);
  await page.waitForURL(/\/(app|workspace)\//);
  await chooseWorkspace(page, workspaceName);
  return { context, page };
}

export async function chooseWorkspace(page: Page, workspaceName: string) {
  await page.goto('/workspace/select');
  await page.getByRole('button', { name: new RegExp(workspaceName) }).click();
  await expect(page).toHaveURL(/\/app\/dashboard/);
}

/** In-app navigation (no reload), so cached queries behave as they do for a real user. */
export async function sidebar(page: Page, label: string) {
  await page.getByRole('link', { name: label, exact: true }).first().click();
}
