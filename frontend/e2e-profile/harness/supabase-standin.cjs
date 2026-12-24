/* eslint-disable */
// LOCAL TEST STAND-IN for Supabase (Auth + Storage), in front of a real PostgREST + Postgres.
//
// It is NOT Supabase. It implements just the HTTP calls this app makes, so browser tests can
// run without a hosted project. It proves the app's behaviour, not GoTrue's or Storage's.
// Never point it at anything but a local throwaway database.
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const PORT = 3001;
const REST_PORT = 3002;
const SECRET = 'e2e-only-jwt-secret-at-least-32-characters';
const DB_URL = process.env.E2E_DATABASE_URL || 'postgres://postgres:test@localhost:5432/kith_e2e';
const dbName = new URL(DB_URL).pathname.slice(1);
const dbHost = new URL(DB_URL).hostname;
if (!dbName.endsWith('_e2e') || !['localhost', '127.0.0.1'].includes(dbHost)) {
  throw new Error('Refusing to reset a database that is not a local *_e2e database');
}

// Fresh schema on every run.
const admin = DB_URL.replace(/\/[^/]+$/, '/postgres');
execFileSync('psql', [admin, '-q', '-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`, '-c', `CREATE DATABASE ${dbName}`]);
execFileSync('psql', [DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.resolve(__dirname, '../../../migrations/001_schema.sql')], { stdio: 'ignore' });

const rest = spawn(process.env.POSTGREST_BIN || 'postgrest', [], {
  env: { ...process.env, PGRST_DB_URI: DB_URL, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: new URL(DB_URL).username, PGRST_JWT_SECRET: SECRET, PGRST_SERVER_PORT: String(REST_PORT) },
  stdio: 'ignore',
});
const stop = () => { rest.kill(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop); process.on('exit', () => rest.kill());

const users = new Map();    // email -> {id,email,password}
const access = new Map();   // token -> email
const refresh = new Map();  // token -> email
const objects = new Map();  // bucket/path -> Buffer
const signed = new Map();   // token -> bucket/path
let failures = {};          // op -> remaining count
const rand = () => crypto.randomBytes(18).toString('hex');
const takeFailure = (op) => (failures[op] > 0 ? (failures[op] -= 1, true) : false);

const send = (res, status, body, headers = {}) => {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': '*', 'Content-Type': isBuf ? 'application/octet-stream' : 'application/json', ...headers,
  });
  res.end(body === undefined ? '' : isBuf ? body : JSON.stringify(body));
};
const authUser = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: new Date().toISOString(), app_metadata: {}, user_metadata: {}, identities: [], created_at: new Date().toISOString() });
const session = (u) => {
  const a = rand(); const r = rand(); access.set(a, u.email); refresh.set(r, u.email);
  return { access_token: a, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: r, user: authUser(u) };
};
const notFound = (res) => send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });

function forwardRest(req, res, body) {
  const p = req.url.replace(/^\/rest\/v1/, '') || '/';
  const proxy = http.request({ host: '127.0.0.1', port: REST_PORT, path: p, method: req.method, headers: { ...req.headers, 'content-length': body.length } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  proxy.on('error', (e) => send(res, 502, { message: e.message }));
  proxy.end(body);
}

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const json = () => JSON.parse(body.toString() || '{}');
    if (req.method === 'OPTIONS') return send(res, 204);

    // ── test controls ──
    if (p === '/__test__/health') {
      return http.get(`http://127.0.0.1:${REST_PORT}/users?limit=1`, (r) => { r.resume(); send(res, r.statusCode === 200 ? 200 : 503, {}); }).on('error', () => send(res, 503, {}));
    }
    if (p === '/__test__/users') { const u = { id: crypto.randomUUID(), ...json() }; users.set(u.email, u); return send(res, 200, u); }
    if (p === '/__test__/fail') { const { op, times = 1 } = json(); failures[op] = times; return send(res, 200, {}); }
    if (p === '/__test__/reset-failures') { failures = {}; return send(res, 200, {}); }
    if (p === '/__test__/objects') return send(res, 200, [...objects.keys()]);

    // ── rest ──
    if (p.startsWith('/rest/v1')) {
      if (req.method === 'PATCH' && p === '/rest/v1/users' && body.includes('avatar_url') && takeFailure('save-profile')) return send(res, 500, { message: 'injected database failure', code: '08006' });
      return forwardRest(req, res, body);
    }

    // ── auth ──
    if (p === '/auth/v1/token') {
      const d = json();
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const email = refresh.get(d.refresh_token);
        if (!email) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        refresh.delete(d.refresh_token);
        return send(res, 200, session(users.get(email)));
      }
      const u = users.get(d.email);
      if (!u || u.password !== d.password) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
      return send(res, 200, session(u));
    }
    if (p === '/auth/v1/user') {
      const email = access.get((req.headers.authorization || '').replace('Bearer ', ''));
      return email ? send(res, 200, authUser(users.get(email))) : send(res, 401, { msg: 'invalid token' });
    }
    if (p === '/auth/v1/logout') return send(res, 204);

    // ── storage ──
    const m = p.match(/^\/storage\/v1\/object\/(.*)$/);
    if (m) {
      const rest_ = m[1];
      if (rest_.startsWith('upload/sign/')) {
        const key = rest_.slice('upload/sign/'.length);
        if (req.method === 'POST') { const t = rand(); signed.set(t, key); return send(res, 200, { url: `/object/upload/sign/${key}?token=${t}` }); }
        if (req.method === 'PUT') {
          if (signed.get(url.searchParams.get('token')) !== key) return send(res, 400, { message: 'invalid token' });
          if (takeFailure('upload')) return send(res, 500, { message: 'injected upload failure' });
          objects.set(key, body); return send(res, 200, { Key: key });
        }
      }
      if (rest_.startsWith('sign/')) {
        const key = rest_.slice(5);
        if (req.method === 'POST') { if (!objects.has(key)) return notFound(res); const t = rand(); signed.set(t, key); return send(res, 200, { signedURL: `/object/sign/${key}?token=${t}` }); }
        if (signed.get(url.searchParams.get('token')) !== key || !objects.has(key)) return notFound(res);
        return send(res, 200, objects.get(key), { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      }
      if (rest_.startsWith('list/')) {
        const prefix = `${rest_.slice(5)}/${json().prefix}/`;
        return send(res, 200, [...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ name: k.slice(prefix.length) })));
      }
      if (req.method === 'DELETE') { for (const pre of json().prefixes || []) objects.delete(`${rest_}/${pre}`); return send(res, 200, []); }
      if (req.method === 'GET') return objects.has(rest_) ? send(res, 200, objects.get(rest_)) : notFound(res);
    }
    return send(res, 404, { message: `stand-in has no route ${req.method} ${p}` });
  });
}).listen(PORT, () => console.log(`supabase stand-in on ${PORT}`));
