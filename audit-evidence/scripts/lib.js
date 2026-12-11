// Shared helpers for the Kith audit API probes.
// Talks to the real running backend (http://localhost:3000) and reads
// persisted state straight from Postgres so results never rely on API
// messages alone. All data created here is disposable test data.
const { Client } = require('/home/claude/Kith/backend/node_modules/pg');
const fs = require('fs');
const path = require('path');

const API = process.env.API || 'http://localhost:3000';
const RUN = Date.now().toString(36);
let ipCounter = Math.floor(Math.random() * 200);
const log = [];

// Each signup/login uses a distinct X-Forwarded-For so the probe suite
// does not trip the 5-per-minute auth limiter (see SEC findings: the app
// trusts one proxy hop, so this header is honoured when the API is
// reached directly).
function fakeIp() { ipCounter = (ipCounter + 1) % 250; return `10.77.${Math.floor(Math.random()*250)}.${ipCounter + 1}`; }

async function api(method, p, { token, body, headers = {}, quiet } = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  if (!quiet) log.push({ method, path: p, status: res.status, body, response: json });
  return { status: res.status, json, data: json && json.data, headers: res.headers };
}

async function signup(label, opts = {}) {
  const email = `audit+${label}-${RUN}@kith.test`;
  const password = 'AuditPass123';
  const full_name = opts.name || `Audit ${label}`;
  const r = await api('POST', '/v1/auth/signup', { body: { email, password, full_name, country_of_residence: 'Nigeria' }, headers: { 'x-forwarded-for': fakeIp() } });
  if (r.status >= 300) throw new Error(`signup ${label} failed ${r.status} ${JSON.stringify(r.json)}`);
  return { email, password, token: r.data.access_token, userId: r.data.user.id, name: full_name };
}

async function db() { const c = new Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/kith' }); await c.connect(); return c; }

function save(name, extra = {}) {
  const out = path.join(__dirname, '..', 'api', `${name}.json`);
  fs.writeFileSync(out, JSON.stringify({ run: RUN, generated_at: new Date().toISOString(), ...extra, http_log: log }, null, 2));
  return out;
}

// Build a workspace with an admin + N members, one event container with money on,
// everyone added as a money-enabled participant with an optional target.
async function scenario(tag, { members = 1, currency = 'NGN', target = null } = {}) {
  const admin = await signup(`${tag}-admin`, { name: `Ada Admin ${tag}` });
  const ws = await api('POST', '/v1/workspaces', { token: admin.token, body: { name: `Audit ${tag} Family`, base_currency: currency } });
  if (ws.status >= 300) throw new Error('workspace ' + JSON.stringify(ws.json));
  const workspaceId = ws.data.id || ws.data.workspace?.id;
  const adminMember = ws.data.member?.id || ws.data.admin_member_id;
  const m = [];
  for (let i = 0; i < members; i++) {
    const u = await signup(`${tag}-m${i}`, { name: `Member${i} ${tag}` });
    const inv = await api('POST', `/v1/workspaces/${workspaceId}/invites`, { token: admin.token, body: {} });
    const tok = inv.data.token || inv.data.invite?.token;
    const acc = await api('POST', `/v1/invites/${tok}/accept`, { token: u.token, body: {}, headers: { 'x-forwarded-for': fakeIp() } });
    if (acc.status >= 300) throw new Error('accept ' + JSON.stringify(acc.json));
    u.memberId = acc.data.member?.id || acc.data.member_id || acc.data.id;
    m.push(u);
  }
  const ct = await api('POST', `/v1/workspaces/${workspaceId}/containers`, { token: admin.token, body: { name: `Audit ${tag} Pool`, container_type: 'event', enable_money: true, budget_target: 100000, budget_currency: currency } });
  if (ct.status >= 300) throw new Error('container ' + JSON.stringify(ct.json));
  const containerId = ct.data.id || ct.data.container?.id;
  const list = await api('GET', `/v1/workspaces/${workspaceId}/members`, { token: admin.token });
  const all = list.data.members || list.data;
  const adminRow = all.find((x) => x.role === 'admin');
  admin.memberId = adminMember || adminRow.id;
  const participants = [admin, ...m].map((u) => ({ workspace_member_id: u.memberId, money_enabled: true, ...(target ? { target: { amount: target, currency } } : {}) }));
  const pr = await api('POST', `/v1/workspaces/${workspaceId}/containers/${containerId}/participants`, { token: admin.token, body: { participants } });
  if (pr.status >= 300) throw new Error('participants ' + JSON.stringify(pr.json));
  return { admin, members: m, workspaceId, containerId, base: `/v1/workspaces/${workspaceId}/containers/${containerId}` };
}

module.exports = { api, signup, db, save, scenario, log, RUN };
