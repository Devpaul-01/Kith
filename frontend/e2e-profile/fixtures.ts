import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const STANDIN = 'http://localhost:3001';
export const API = 'http://localhost:3000';
export const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpXqAAAAABJRU5ErkJggg==', 'base64');

export interface TestUser { id: string; email: string; password: string }

async function post(request: APIRequestContext, url: string, data: unknown, headers: Record<string, string> = {}) {
  const res = await request.post(url, { data, headers });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return res;
}

/** A user with a profile row and a workspace, so the app lets them into /app. */
export async function createUser(request: APIRequestContext, profile: Record<string, unknown> = {}): Promise<TestUser> {
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`;
  const password = 'E2e-Password-1';
  const user = (await (await post(request, `${STANDIN}/__test__/users`, { email, password })).json()) as TestUser;
  await post(request, `${STANDIN}/rest/v1/users`, {
    id: user.id, email, full_name: 'Ada Lovelace', country_of_residence: 'NG', timezone: 'Africa/Lagos', auth_provider: 'email', ...profile,
  });
  const ws = await (await post(request, `${STANDIN}/rest/v1/workspaces`, { name: 'E2E Family', created_by: user.id }, { Prefer: 'return=representation' })).json();
  await post(request, `${STANDIN}/rest/v1/workspace_members`, { workspace_id: ws[0].id, user_id: user.id, role: 'admin', display_name: 'Ada' });
  return user;
}

export async function openProfile(page: Page, user: TestUser) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app/);
  await page.goto('/app/settings/profile');
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible();
}

export const row = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`${STANDIN}/rest/v1/users?id=eq.${id}`)).json())[0];
export const contacts = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`${STANDIN}/rest/v1/user_contacts?user_id=eq.${id}&order=created_at`)).json()) as Array<{ id: string; type: string; value: string; is_primary: boolean; label: string | null }>;
export const objectsOf = async (request: APIRequestContext, id: string) =>
  ((await (await request.get(`${STANDIN}/__test__/objects`)).json()) as string[]).filter((k) => k.includes(id));
export const failNext = (request: APIRequestContext, op: 'upload' | 'save-profile') => post(request, `${STANDIN}/__test__/fail`, { op });

export async function apiToken(request: APIRequestContext, user: TestUser) {
  const res = await post(request, `${API}/v1/auth/login`, { email: user.email, password: user.password });
  const body = await res.json();
  return (body.data ?? body).access_token as string;
}
