// Seeds a demo workspace through the REAL API (signup, avatar upload, invites, events, payments).
// Needs the local stack from docs/e2e-local-setup.md. Local use only.
import { readFile } from 'node:fs/promises';

export const API = process.env.E2E_API_URL || 'http://localhost:3000';
if (!/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(API)) throw new Error('Refusing to seed a non-local API');
export const PASSWORD = 'E2e-Str0ng!Passw0rd';

export async function call(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json.data ?? json;
}

export async function uploadAvatar(token, fixture) {
  const bytes = await readFile(new URL(`./fixtures/${fixture}.png`, import.meta.url));
  const { upload_url, file_path } = await call('/v1/auth/avatar/upload-url', {
    token, method: 'POST', body: { filename: `${fixture}.png`, content_type: 'image/png', file_size: bytes.length },
  });
  const put = await fetch(upload_url, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: bytes });
  if (!put.ok) throw new Error(`upload failed ${put.status} ${await put.text()}`);
  await call('/v1/auth/profile', { token, method: 'PATCH', body: { avatar_url: file_path } });
}

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export async function seed() {
  const run = Date.now().toString(36);
  const people = {};
  for (const [key, full_name, photo] of [
    ['ada', 'Ada Okafor', 'ada'], ['bola', 'Bola Adeyemi', 'bola'], ['chidi', 'Chidi Nwosu', 'chidi'],
    ['dami', 'Dami Balogun', 'dami'], ['eze', 'Eze Obi', null],
  ]) {
    const email = `${key}.${run}@example.com`;
    const s = await call('/v1/auth/signup', { method: 'POST', body: { email, password: PASSWORD, full_name, country_of_residence: 'NG' } });
    if (photo) await uploadAvatar(s.access_token, photo);
    people[key] = { email, full_name, token: s.access_token };
  }
  const admin = people.ada.token;
  const { workspace } = await call('/v1/workspaces', { token: admin, method: 'POST', body: { name: 'The Okafor Family', base_currency: 'NGN', timezone: 'Africa/Lagos' } });
  const w = `/v1/workspaces/${workspace.id}`;
  for (const key of ['bola', 'chidi', 'dami', 'eze']) {
    const invite = await call(`${w}/invites`, { token: admin, method: 'POST', body: { role: 'member' } });
    const token = invite.token ?? invite.invite?.token ?? invite.invite_url.split('/').pop();
    await call(`/v1/public/invites/${token}/accept`, { token: people[key].token, method: 'POST' });
  }
  await call(`${w}/members`, { token: admin, method: 'POST', body: { display_name: 'Grandma Ngozi', relationship_category: 'blood' } });
  const { members } = await call(`${w}/members`, { token: admin });
  const id = {};
  for (const m of members) id[m.display_name.split(' ')[0].toLowerCase()] = m.id;

  const create = (body) => call(`${w}/containers`, { token: admin, method: 'POST', body });
  const { container: event } = await create({
    name: "Mama's 70th Birthday", subtitle: 'Lagos, one big weekend', container_type: 'event', enable_money: true, enable_tasks: true,
    event_date: day(40), event_type_category: 'celebration', budget_target: 600000, budget_currency: 'NGN',
  });
  const { container: pool } = await create({
    name: 'Monthly Family Dues', container_type: 'recurring', enable_money: true, recurrence_cadence: 'monthly', recurrence_start: day(-10), budget_currency: 'NGN',
  });
  const c = `${w}/containers/${event.id}`;
  const everyone = [id.ada, id.bola, id.chidi, id.dami, id.eze, id.grandma];
  for (const target of [c, `${w}/containers/${pool.id}`]) {
    await call(`${target}/participants`, { token: admin, method: 'POST', body: { participants: everyone.map((workspace_member_id) => ({
      workspace_member_id, money_enabled: true, tasks_enabled: target === c, target: { amount: 100000, due_date: day(20) },
    })) } });
  }
  const pay = (token, contributor_id, original_amount) => call(`${c}/ledger`, { token, method: 'POST', body: { entry_type: 'contribution', contributor_id, original_amount, payment_method: 'bank_transfer' } });
  // Payments an admin records are confirmed at once; a member's own entry stays pending.
  for (const [who, amount] of [['bola', 100000], ['chidi', 60000], ['grandma', 50000]]) await pay(admin, id[who], amount);
  await pay(people.dami.token, id.dami, 40000);
  const disputed = await pay(admin, id.eze, 25000);
  const raised = await call(`${c}/ledger/${(disputed.entry ?? disputed).id}/dispute`, { token: people.eze.token, method: 'POST', body: { reason: 'I sent 30,000, not 25,000.' } });
  const disputeId = (raised.dispute ?? raised).id;
  await call(`${w}/disputes/${disputeId}/note`, { token: admin, method: 'POST', body: { note: 'Checking the bank statement now.' } });
  for (const [title, who] of [['Book the hall', 'bola'], ['Order the cake', 'dami'], ['Confirm the caterer', 'eze']]) {
    await call(`${c}/tasks`, { token: admin, method: 'POST', body: { title, assigned_to: id[who], due_date: day(12) } });
  }
  await call(`${w}/groups`, { token: admin, method: 'POST', body: { name: 'Lagos cousins', member_ids: [id.bola, id.chidi, id.dami, id.eze] } });
  await call(`${w}/milestones`, { token: admin, method: 'POST', body: { title: 'Chidi graduated', milestone_date: day(-30), milestone_type: 'graduation' } });
  await call(c, { token: admin, method: 'PATCH', body: { public_show_names: true } });
  const link = await call(`${c}/generate-public-link`, { token: admin, method: 'POST' });

  return {
    run, password: PASSWORD, workspaceId: workspace.id, eventId: event.id, poolId: pool.id, disputeId,
    publicToken: link.public_token, members: id,
    emails: Object.fromEntries(Object.entries(people).map(([k, p]) => [k, p.email])),
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  console.log(JSON.stringify(await seed(), null, 2));
}
