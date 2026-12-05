/**
 * Seeds data through the real API, so tests can start from the state they need
 * and spend the browser on the workflow under test.
 */
import { API_URL, clearRateLimits } from './env';

export const PASSWORD = 'SecurePass123!';

export interface Account {
  name: string;
  email: string;
  password: string;
  token: string;
}

export interface Member extends Account {
  memberId: string;
}

export interface Workspace {
  id: string;
  name: string;
  admin: Member;
}

let sequence = 0;
const unique = () => `${Date.now().toString(36)}${(sequence += 1)}${Math.floor(Math.random() * 1e4)}`;

export async function call<T = any>(method: string, path: string, options: { token?: string; body?: unknown } = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : {};
  return { status: response.status, data: parsed.data as T, error: parsed.error as { code?: string; message?: string } | undefined };
}

async function must<T = any>(method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<T> {
  const result = await call<T>(method, path, options);
  if (result.status >= 300) throw new Error(`Seeding failed: ${method} ${path} -> ${result.status} ${result.error?.message}`);
  return result.data;
}

export async function createAccount(name: string): Promise<Account> {
  clearRateLimits();
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${unique()}@e2e.kith.test`;
  const data = await must('POST', '/v1/auth/signup', {
    body: { email, password: PASSWORD, full_name: name, country_of_residence: 'Nigeria' },
  });
  return { name, email, password: PASSWORD, token: data.access_token };
}

export async function createWorkspace(adminName = 'Ada Admin', currency = 'NGN'): Promise<Workspace> {
  const account = await createAccount(adminName);
  const name = `Family ${unique()}`;
  const data = await must('POST', '/v1/workspaces', { token: account.token, body: { name, base_currency: currency } });
  return { id: data.workspace.id, name, admin: { ...account, memberId: data.member.id } };
}

export async function createInvite(ws: Workspace): Promise<string> {
  const data = await must('POST', `/v1/workspaces/${ws.id}/invites`, { token: ws.admin.token });
  return data.token;
}

export async function addMember(ws: Workspace, name = 'Bola Member'): Promise<Member> {
  const invite = await createInvite(ws);
  const account = await createAccount(name);
  const data = await must('POST', `/v1/public/invites/${invite}/accept`, { token: account.token });
  return { ...account, memberId: data.member.id };
}

export async function createEvent(
  ws: Workspace,
  options: { name?: string; participants?: Member[]; budget?: number } = {},
): Promise<{ id: string; name: string }> {
  const name = options.name ?? `Reunion ${unique()}`;
  const data = await must('POST', `/v1/workspaces/${ws.id}/containers`, {
    token: ws.admin.token,
    body: {
      name, container_type: 'event', event_date: '2027-03-14', enable_money: true, enable_tasks: true,
      budget_target: options.budget ?? 100000, budget_currency: 'NGN',
    },
  });
  const participants = options.participants ?? [ws.admin];
  await must('POST', `/v1/workspaces/${ws.id}/containers/${data.container.id}/participants`, {
    token: ws.admin.token,
    body: { participants: participants.map((m) => ({ workspace_member_id: m.memberId, money_enabled: true, tasks_enabled: true })) },
  });
  return { id: data.container.id, name };
}

export async function createTask(ws: Workspace, containerId: string, title: string, assignee?: Member) {
  const data = await must('POST', `/v1/workspaces/${ws.id}/containers/${containerId}/tasks`, {
    token: ws.admin.token,
    body: { title, ...(assignee ? { assigned_to: assignee.memberId } : {}) },
  });
  return data.task as { id: string };
}

/** Recorded by `by`: an admin's entry is confirmed at once, a member's is pending. */
export async function recordContribution(ws: Workspace, containerId: string, by: Member, amount: number) {
  const data = await must('POST', `/v1/workspaces/${ws.id}/containers/${containerId}/ledger`, {
    token: by.token,
    body: { entry_type: 'contribution', contributor_id: by.memberId, original_amount: amount, original_currency: 'NGN', base_amount: amount },
  });
  return data.entry as { id: string; status: string };
}
