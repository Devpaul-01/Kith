// tests/integration/routes/member.audit.test.js
//
// Regression tests for the Members production-readiness audit (F-01..F-21,
// S-1..S-6). Real app, real Postgres through PostgREST, real Redis. Each test
// states the correct behaviour, so a failure means the defect is back.
//
// Needs TEST_DATABASE_URL for the checks that have to go around PostgREST
// (concurrent transactions, fault injection).

const request = require('supertest');
const crypto = require('crypto');
const { Pool } = require('pg');
const { getTestApp } = require('../../helpers/testApp');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const { seedWorkspaceWithAdmin, seedAdditionalMember, cleanupWorkspace } = require('../../helpers/dbHelper');
const {
  buildContainer, buildParticipant, buildContributorTarget, buildLedgerEntry, buildMember,
} = require('../../fixtures/factories');
const memberRouter = require('../../../src/routes/member.routes');

const app = getTestApp();
const seededWorkspaceIds = [];
const dbUrl = process.env.TEST_DATABASE_URL;
const pool = dbUrl ? new Pool({ connectionString: dbUrl }) : null;
const itDb = dbUrl ? it : it.skip;

afterAll(async () => {
  for (const id of seededWorkspaceIds) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
  if (pool) await pool.end();
});

function auth(user) {
  return mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email }).authHeader;
}

async function seedTenant(overrides) {
  const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin, overrides);
  seededWorkspaceIds.push(workspace.id);
  const header = auth(user);
  const base = `/v1/workspaces/${workspace.id}/members`;
  return { workspace, user, member, header, base };
}

async function seedMember(workspaceId, member = {}) {
  const seeded = await seedAdditionalMember(supabaseAdmin, workspaceId, { member });
  return { ...seeded, header: auth(seeded.user) };
}

async function insert(table, row) {
  const { data, error } = await supabaseAdmin.from(table).insert(row).select().single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data;
}

async function row(table, id) {
  const { data, error } = await supabaseAdmin.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function usableAdmins(workspaceId) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members').select('id, user_id')
    .eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true).is('deleted_at', null);
  if (error) throw new Error(error.message);
  return data.filter((m) => m.user_id);
}

/** A participant with a target and one confirmed payment. */
async function seedMoney(tenant, memberId, { amount = 125, target = 500 } = {}) {
  const container = await insert('containers', buildContainer({ workspace_id: tenant.workspace.id, created_by: tenant.member.id, name: 'Secret roof fund' }));
  const participant = await insert('container_participants', buildParticipant({ container_id: container.id, workspace_member_id: memberId }));
  await insert('contributor_targets', buildContributorTarget({
    container_participant_id: participant.id, container_id: container.id, workspace_member_id: memberId,
    target_amount: target, set_by: tenant.member.id,
  }));
  await insert('ledger_entries', buildLedgerEntry({
    workspace_id: tenant.workspace.id, container_id: container.id, contributor_id: memberId,
    recorded_by: tenant.member.id, confirmed_by: tenant.member.id, status: 'confirmed',
    confirmed_at: new Date().toISOString(), base_amount: amount, original_amount: amount,
  }));
  return { container, participant };
}

// ── F-01 / F-02 / S-6 ─────────────────────────────────────────────
describe('F-01, F-02, S-6: member sub-resources are scoped to the workspace in the URL', () => {
  let a; let b; let victim;

  beforeAll(async () => {
    a = await seedTenant(); // attacker: admin of A
    b = await seedTenant(); // victim's family
    victim = await seedMember(b.workspace.id);
    await request(app).patch(`${b.base}/${victim.member.id}`).set('Authorization', b.header)
      .send({ date_of_birth: '1980-02-03', admin_notes: 'PRIVATE-NOTE-B-ONLY' }).expect(200);
    await seedMoney(b, victim.member.id);
  });

  it('profile history of a foreign member is 404 and leaks nothing', async () => {
    const res = await request(app).get(`${a.base}/${victim.member.id}/profile-history`).set('Authorization', a.header);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/PRIVATE-NOTE|1980-02-03/);
  });

  it('contribution summary of a foreign member is 404 and leaks no totals, targets or currency', async () => {
    const res = await request(app).get(`${a.base}/${victim.member.id}/contribution-summary`).set('Authorization', a.header);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/125|500|target|Secret roof|USD/);
  });

  // Also covers any sub-resource added later: the route list is read off the router.
  it('every /:memberId route answers 404 for a foreign member', async () => {
    const routes = memberRouter.stack
      .filter((l) => l.route && l.route.path.includes(':memberId'))
      .flatMap((l) => Object.keys(l.route.methods).map((method) => ({ method, path: l.route.path })));
    expect(routes.length).toBeGreaterThanOrEqual(5);

    for (const { method, path } of routes) {
      const url = a.base + path.replace(':memberId', victim.member.id);
      const res = await request(app)[method](url).set('Authorization', a.header).send({ display_name: 'Hacked' });
      expect([`${method} ${path}`, res.status]).toEqual([`${method} ${path}`, 404]);
    }
    expect((await row('workspace_members', victim.member.id)).deleted_at).toBeNull();
  });

  // trg_participant_same_workspace refuses this row today, so it can only be
  // data written before the trigger existed. The query still has to filter it:
  // without !inner PostgREST returns it with a null container and the foreign
  // target still attached.
  itDb('S-6: a participation in another workspace’s container is left out of the summary', async () => {
    const local = await seedMember(a.workspace.id);
    const container = await insert('containers', buildContainer({ workspace_id: b.workspace.id, created_by: b.member.id }));
    const participantId = crypto.randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query('INSERT INTO container_participants (id, container_id, workspace_member_id) VALUES ($1, $2, $3)',
        [participantId, container.id, local.member.id]);
      await client.query(
        `INSERT INTO contributor_targets (container_participant_id, container_id, workspace_member_id, target_amount, target_currency, set_by)
         VALUES ($1, $2, $3, 9999, 'NGN', $4)`,
        [participantId, container.id, local.member.id, b.member.id]);
      await client.query('COMMIT');

      const res = await request(app).get(`${a.base}/${local.member.id}/contribution-summary`).set('Authorization', a.header);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual(expect.objectContaining({ total_paid_base_currency: 0, containers: [] }));
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await client.query('DELETE FROM container_participants WHERE id = $1', [participantId]); // targets cascade
      client.release();
    }
  });

  it('the victim workspace admin and the victim still read both', async () => {
    const history = await request(app).get(`${b.base}/${victim.member.id}/profile-history`).set('Authorization', b.header);
    expect(history.status).toBe(200);
    expect(history.body.data.history.map((h) => h.new_value)).toContain('PRIVATE-NOTE-B-ONLY');

    for (const header of [b.header, victim.header]) {
      const summary = await request(app).get(`${b.base}/${victim.member.id}/contribution-summary`).set('Authorization', header);
      expect(summary.status).toBe(200);
      expect(summary.body.data.total_paid_base_currency).toBe(125);
      expect(summary.body.data.containers).toEqual([expect.objectContaining({ container_name: 'Secret roof fund', target_amount: 500, status: 'pending' })]);
    }
  });

  it('a plain member cannot read another member of their own workspace', async () => {
    const other = await seedMember(b.workspace.id);
    await request(app).get(`${b.base}/${victim.member.id}/contribution-summary`).set('Authorization', other.header).expect(403);
    await request(app).get(`${b.base}/${victim.member.id}/profile-history`).set('Authorization', other.header).expect(403);
  });
});

// ── F-05 ──────────────────────────────────────────────────────────
describe('F-05: a removed member can be re-invited', () => {
  async function invite(t) {
    const res = await request(app).post(`/v1/workspaces/${t.workspace.id}/invites`).set('Authorization', t.header).send({});
    expect(res.status).toBe(201);
    return res.body.data.token;
  }

  it('reactivates the same membership as a plain member and keeps their history', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id, { role: 'admin' });
    await seedMoney(t, m.member.id);
    await request(app).delete(`${t.base}/${m.member.id}`).set('Authorization', t.header).expect(200);
    await request(app).get(t.base).set('Authorization', m.header).expect(404);

    const token = await invite(t);
    const res = await request(app).post(`/v1/invites/${token}/accept`).set('Authorization', m.header).send({});

    expect(res.status).toBe(200);
    const after = await row('workspace_members', m.member.id);
    expect(after).toMatchObject({ deleted_at: null, is_active: true, role: 'member' });
    const { data: rows } = await supabaseAdmin.from('workspace_members').select('id').eq('workspace_id', t.workspace.id).eq('user_id', m.user.id);
    expect(rows).toHaveLength(1);
    const summary = await request(app).get(`${t.base}/${m.member.id}/contribution-summary`).set('Authorization', m.header);
    expect(summary.body.data.total_paid_base_currency).toBe(125);

    // Already back: a second invite is a clear conflict, not a second membership.
    const again = await request(app).post(`/v1/invites/${await invite(t)}/accept`).set('Authorization', m.header).send({});
    expect(again.status).toBe(409);
  });
});

// ── F-06 / F-08 ───────────────────────────────────────────────────
describe('F-06, F-08: a workspace always keeps a usable admin', () => {
  async function twoAdmins() {
    const t = await seedTenant();
    const second = await seedMember(t.workspace.id, { role: 'admin' });
    return { t, second };
  }

  const actions = {
    demote:     (t, id, header) => request(app).patch(`${t.base}/${id}`).set('Authorization', header).send({ role: 'member' }),
    deactivate: (t, id, header) => request(app).patch(`${t.base}/${id}`).set('Authorization', header).send({ is_active: false }),
    remove:     (t, id, header) => request(app).delete(`${t.base}/${id}`).set('Authorization', header),
  };

  it.each(Object.keys(actions))('two admins who %s each other at once leave at least one (20 rounds)', async (name) => {
    for (let round = 0; round < 20; round += 1) {
      const { t, second } = await twoAdmins();
      // Warm both membership caches so the two requests reach the write together.
      await request(app).get(t.base).set('Authorization', t.header).expect(200);
      await request(app).get(t.base).set('Authorization', second.header).expect(200);

      const results = await Promise.all([
        actions[name](t, second.member.id, t.header),
        actions[name](t, t.member.id, second.header),
      ]);

      const statuses = results.map((r) => r.status);
      expect((await usableAdmins(t.workspace.id)).length).toBeGreaterThanOrEqual(1);
      expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(1);
      expect(statuses.filter((s) => s >= 500)).toEqual([]);
    }
  }, 120000);

  itDb('the database itself serialises two overlapping transactions', async () => {
    const { t, second } = await twoAdmins();
    const [c1, c2] = [await pool.connect(), await pool.connect()];
    try {
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      await c1.query("UPDATE workspace_members SET role = 'member' WHERE id = $1", [second.member.id]);
      const blocked = c2.query("UPDATE workspace_members SET role = 'member' WHERE id = $1", [t.member.id])
        .then(() => 'committed', (e) => e.code);
      await new Promise((r) => setTimeout(r, 200));
      await c1.query('COMMIT');
      expect(await blocked).toBe('KTH01');
    } finally {
      await c2.query('ROLLBACK');
      c1.release(); c2.release();
    }
    expect((await usableAdmins(t.workspace.id)).map((m) => m.id)).toEqual([t.member.id]);
  });

  itDb('direct deletes of the last usable admin are refused, deleting the workspace is not', async () => {
    const t = await seedTenant();
    await expect(pool.query('DELETE FROM workspace_members WHERE id = $1', [t.member.id])).rejects.toMatchObject({ code: 'KTH01' });

    const { rows: [ws] } = await pool.query(
      "INSERT INTO workspaces (name, base_currency, created_by) VALUES ('Cascade', 'USD', $1) RETURNING id", [t.user.id]);
    await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role, display_name, invite_status) VALUES ($1, $2, 'admin', 'A', 'accepted')", [ws.id, t.user.id]);
    await expect(pool.query('DELETE FROM workspaces WHERE id = $1', [ws.id])).resolves.toMatchObject({ rowCount: 1 });
  });

  it('a login-less admin does not count towards the last-admin guard', async () => {
    const t = await seedTenant();
    await insert('workspace_members', buildMember({ workspace_id: t.workspace.id, user_id: null, invite_status: null, role: 'admin' }));

    const res = await request(app).patch(`${t.base}/${t.member.id}`).set('Authorization', t.header).send({ role: 'member' });

    expect(res.status).toBe(422);
    expect(await usableAdmins(t.workspace.id)).toHaveLength(1);
  });

  it('proxy members cannot be made admins, on create or on update', async () => {
    const t = await seedTenant();
    const created = await request(app).post(t.base).set('Authorization', t.header)
      .send({ display_name: 'Proxy Admin', is_proxy: true, proxy_managed_by: t.member.id, role: 'admin' });
    expect(created.status).toBe(400);

    const proxy = await request(app).post(t.base).set('Authorization', t.header)
      .send({ display_name: 'Grandma', is_proxy: true, proxy_managed_by: t.member.id });
    expect(proxy.status).toBe(201);
    const promoted = await request(app).patch(`${t.base}/${proxy.body.data.member.id}`).set('Authorization', t.header).send({ role: 'admin' });
    expect(promoted.status).toBe(422);
  });
});

// ── F-07 ──────────────────────────────────────────────────────────
describe('F-07: hard delete never reports a success that did not happen', () => {
  async function removedEvents(memberId) {
    const { data } = await supabaseAdmin.from('audit_log').select('id').eq('target_id', memberId).eq('action', 'member.removed');
    return data;
  }

  it('a member with linked records gets 409, stays, and is not audited as removed', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    const container = await insert('containers', buildContainer({ workspace_id: t.workspace.id, created_by: t.member.id }));
    await insert('container_participants', buildParticipant({ container_id: container.id, workspace_member_id: m.member.id }));

    const res = await request(app).delete(`${t.base}/${m.member.id}?force=true`).set('Authorization', t.header);

    expect(res.status).toBe(409);
    expect(await row('workspace_members', m.member.id)).toMatchObject({ deleted_at: null, is_active: true });
    expect(await removedEvents(m.member.id)).toHaveLength(0);
  });

  it('a member with no linked records is really deleted and audited once', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    await request(app).delete(`${t.base}/${m.member.id}?force=true`).set('Authorization', t.header).expect(200);
    expect(await row('workspace_members', m.member.id)).toBeNull();
    expect(await removedEvents(m.member.id)).toHaveLength(1);
  });
});

// ── F-09 / S-4 ────────────────────────────────────────────────────
describe('F-09: optimistic lock is atomic', () => {
  it('of two edits with the same version exactly one wins (20 rounds)', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    for (let round = 0; round < 20; round += 1) {
      const version = (await row('workspace_members', m.member.id)).updated_at;
      const results = await Promise.all(['A', 'B'].map((who) => request(app)
        .patch(`${t.base}/${m.member.id}`).set('Authorization', t.header)
        .send({ display_name: `Editor ${who} ${round}`, version })));

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200).body.data.member.display_name;
      expect((await row('workspace_members', m.member.id)).display_name).toBe(winner);
    }
    const { data: history } = await supabaseAdmin.from('member_profile_audit').select('*').eq('workspace_member_id', m.member.id);
    expect(history).toHaveLength(20);
  }, 120000);
});

describe('S-4: a member update and its history are one transaction', () => {
  itDb('if the history row cannot be written the member is not changed', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.test_block_history() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.new_value = 'S4-BLOCKED' THEN RAISE EXCEPTION 'history unavailable'; END IF; RETURN NEW; END $$;
      DROP TRIGGER IF EXISTS test_block_history ON public.member_profile_audit;
      CREATE TRIGGER test_block_history BEFORE INSERT ON public.member_profile_audit
        FOR EACH ROW EXECUTE FUNCTION public.test_block_history();`);
    try {
      const res = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ display_name: 'S4-BLOCKED' });
      expect(res.status).toBe(500);
      expect((await row('workspace_members', m.member.id)).display_name).toBe(m.member.display_name);
    } finally {
      await pool.query('DROP TRIGGER test_block_history ON public.member_profile_audit; DROP FUNCTION public.test_block_history();');
    }
  });
});

// ── F-10 / F-14 / F-15 ────────────────────────────────────────────
describe('F-10, F-14, F-15: bad writes are refused with a clear 4xx', () => {
  let t; let other;
  beforeAll(async () => { t = await seedTenant(); other = await seedTenant(); });

  it('F-10: a member with a login cannot be turned into a proxy', async () => {
    const m = await seedMember(t.workspace.id);
    const res = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ is_proxy: true });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/login|account/i);
  });

  it.each([
    ['a manager that does not exist', () => crypto.randomUUID()],
    ['a manager from another workspace', () => other.member.id],
  ])('F-10/F-15: %s is refused even when is_proxy is false', async (_label, managerId) => {
    const created = await request(app).post(t.base).set('Authorization', t.header)
      .send({ display_name: 'Nobody', is_proxy: false, proxy_managed_by: managerId() });
    expect(created.status).toBe(422);

    const m = await seedMember(t.workspace.id);
    const patched = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ proxy_managed_by: managerId() });
    expect(patched.status).toBe(422);
    expect((await row('workspace_members', m.member.id)).proxy_managed_by).toBeNull();
  });

  it('F-14: a removed member cannot be edited or re-activated', async () => {
    const m = await seedMember(t.workspace.id);
    await request(app).delete(`${t.base}/${m.member.id}`).set('Authorization', t.header).expect(200);
    const res = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ is_active: true, display_name: 'Zombie' });
    expect(res.status).toBe(404);
    expect(await row('workspace_members', m.member.id)).toMatchObject({ is_active: false, display_name: m.member.display_name });
  });
});

// ── F-04 / F-20 ───────────────────────────────────────────────────
describe('F-04, F-20, S-3: date of birth validation', () => {
  let t; let m;
  beforeAll(async () => { t = await seedTenant(); m = await seedMember(t.workspace.id); });

  it('creates a member when the date of birth is blank or omitted', async () => {
    for (const body of [{ date_of_birth: '' }, { date_of_birth: null }, {}]) {
      const res = await request(app).post(t.base).set('Authorization', t.header).send({ display_name: 'No Birthday', ...body });
      expect(res.status).toBe(201);
      expect(res.body.data.member.date_of_birth).toBeNull();
    }
  });

  it('clears an existing date of birth with an empty string', async () => {
    await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ date_of_birth: '1990-05-14' }).expect(200);
    const res = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ date_of_birth: '' });
    expect(res.status).toBe(200);
    expect(res.body.data.member.date_of_birth).toBeNull();
  });

  it.each(['2999-12-31', '1899-12-31', 'not-a-date', '2001-02-30'])('rejects %s on create and update', async (dob) => {
    await request(app).post(t.base).set('Authorization', t.header).send({ display_name: 'Time Traveller', date_of_birth: dob }).expect(400);
    await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ date_of_birth: dob }).expect(400);
  });
});

// ── F-21 / F-03 contract ──────────────────────────────────────────
describe('F-21 and self-service editing', () => {
  it('accepts a member’s own id in upper case', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    const url = `${t.base}/${m.member.id.toUpperCase()}`;
    const patched = await request(app).patch(url).set('Authorization', m.header).send({ display_name: 'Upper Case Me' });
    expect(patched.status).toBe(200);
    const got = await request(app).get(url).set('Authorization', m.header);
    expect(got.body.data.member.email).toBe(m.user.email);
  });

  it('a non-admin edits their own allowed fields only', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    const other = await seedMember(t.workspace.id);
    await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', m.header)
      .send({ display_name: 'My New Name', relationship_to_head: 'Cousin', date_of_birth: '' }).expect(200);
    await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', m.header).send({ role: 'admin' }).expect(403);
    await request(app).patch(`${t.base}/${other.member.id}`).set('Authorization', m.header).send({ display_name: 'Not Mine' }).expect(403);
    expect(await row('workspace_members', m.member.id)).toMatchObject({ display_name: 'My New Name', role: 'member' });
  });
});

// ── F-12 / F-16 / S-1 ─────────────────────────────────────────────
describe('F-12, F-16: what the list and detail pages are told', () => {
  it('counts leave out removed members', async () => {
    const t = await seedTenant();
    const gone = await seedMember(t.workspace.id);
    await seedMember(t.workspace.id);
    await request(app).delete(`${t.base}/${gone.member.id}`).set('Authorization', t.header).expect(200);
    const res = await request(app).get(t.base).set('Authorization', t.header);
    expect(res.body.data.members).toHaveLength(2);
    expect(res.body.data.meta).toEqual({ total: 2, admins_count: 1, proxy_count: 0, active_count: 2 });
  });

  it('names a proxy’s manager, and another admin takes over when that one is removed', async () => {
    const t = await seedTenant();
    const manager = await seedMember(t.workspace.id, { role: 'admin', display_name: 'Aunt Manager' });
    const proxy = await request(app).post(t.base).set('Authorization', t.header)
      .send({ display_name: 'Grandpa', is_proxy: true, proxy_managed_by: manager.member.id }).expect(201);
    const url = `${t.base}/${proxy.body.data.member.id}`;

    let res = await request(app).get(url).set('Authorization', t.header);
    expect(res.body.data.member.proxy_manager).toEqual({ display_name: 'Aunt Manager', status: 'active' });

    await request(app).delete(`${t.base}/${manager.member.id}`).set('Authorization', t.header).expect(200);
    res = await request(app).get(url).set('Authorization', t.header);
    expect(res.body.data.member.proxy_managed_by).toBe(t.member.id);
    expect(res.body.data.member.proxy_manager.status).toBe('active');

    const peer = await seedMember(t.workspace.id);
    res = await request(app).get(url).set('Authorization', peer.header);
    expect(res.body.data.member).not.toHaveProperty('proxy_manager');
    expect(res.body.data.member).toHaveProperty('joined_at');
  });
});

describe('S-1: totals are not cut off at the PostgREST row cap', () => {
  it('sums and counts 1,205 payments', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    const container = await insert('containers', buildContainer({ workspace_id: t.workspace.id, created_by: t.member.id }));
    const entries = Array.from({ length: 1205 }, () => buildLedgerEntry({
      workspace_id: t.workspace.id, container_id: container.id, contributor_id: m.member.id,
      recorded_by: t.member.id, status: 'confirmed', confirmed_at: new Date().toISOString(),
      base_amount: 1, original_amount: 1,
    }));
    for (let i = 0; i < entries.length; i += 500) {
      const { error } = await supabaseAdmin.from('ledger_entries').insert(entries.slice(i, i + 500));
      if (error) throw new Error(error.message);
    }

    const summary = await request(app).get(`${t.base}/${m.member.id}/contribution-summary`).set('Authorization', t.header);
    expect(summary.body.data.total_confirmed_count).toBe(1205);
    expect(summary.body.data.total_paid_base_currency).toBe(1205);

    const engagement = await request(app).get(`${t.base}/engagement`).set('Authorization', t.header);
    const mine = engagement.body.data.members.find((x) => x.member_id === m.member.id);
    expect(mine.confirmed_contributions_count).toBe(1205);
  }, 120000);
});

describe('A-1 to A-6: decided behaviour', () => {
  const add = (t, body) => request(app).post(t.base).set('Authorization', t.header).send(body);
  const patch = (t, id, body) => request(app).patch(`${t.base}/${id}`).set('Authorization', t.header).send(body);
  const invite = async (t) => (await request(app).post(`/v1/workspaces/${t.workspace.id}/invites`)
    .set('Authorization', t.header).send({}).expect(201)).body.data.token;

  it('A-1, A-2: someone added without a login is a proxy looked after by the admin who added them', async () => {
    const t = await seedTenant();
    const res = await add(t, { display_name: 'Baby', is_proxy: false }).expect(201);
    const { member } = res.body.data;
    expect(member).toMatchObject({ is_proxy: true, role: 'member', proxy_managed_by: t.member.id });

    for (const body of [{ is_proxy: false }, { role: 'admin' }, { proxy_managed_by: null }]) {
      expect((await patch(t, member.id, body)).status).toBe(422);
    }
    expect((await add(t, { display_name: 'Boss', role: 'admin' })).status).toBe(400);
  });

  it.each([['demoted', { role: 'member' }], ['deactivated', { is_active: false }]])(
    'A-2, A-4: a %s manager’s proxies pass to another admin, and Activities records it', async (_name, change) => {
      const t = await seedTenant();
      const manager = await seedMember(t.workspace.id, { role: 'admin' });
      const proxy = (await add(t, { display_name: 'Gran', proxy_managed_by: manager.member.id }).expect(201)).body.data.member;

      await patch(t, manager.member.id, change).expect(200);

      expect((await row('workspace_members', proxy.id)).proxy_managed_by).toBe(t.member.id);
      const { data } = await supabaseAdmin.from('audit_log').select('action, metadata').eq('target_id', manager.member.id);
      expect(data.map((d) => d.action)).toEqual([change.role ? 'member.role_changed' : 'member.deactivated']);
      if (change.role) expect(data[0].metadata).toMatchObject({ previous_role: 'admin', new_role: 'member' });
    });

  it('A-3: removing someone cancels unused invite links, so they cannot walk back in', async () => {
    const t = await seedTenant();
    const gone = await seedMember(t.workspace.id);
    const old = await invite(t);

    await request(app).delete(`${t.base}/${gone.member.id}`).set('Authorization', t.header).expect(200);

    const back = await request(app).post(`/v1/invites/${old}/accept`).set('Authorization', gone.header).send({});
    expect(back.status).toBe(404);
    // A link made afterwards is a deliberate invitation and works.
    await request(app).post(`/v1/invites/${await invite(t)}/accept`).set('Authorization', gone.header).send({}).expect(200);
  });

  it('A-3: removing someone without a login leaves invite links alone', async () => {
    const t = await seedTenant();
    const proxy = (await add(t, { display_name: 'Gran' }).expect(201)).body.data.member;
    const token = await invite(t);
    await request(app).delete(`${t.base}/${proxy.id}`).set('Authorization', t.header).expect(200);
    const preview = await request(app).get(`/v1/invites/${token}/preview`);
    expect(preview.body.data.is_valid).toBe(true);
  });

  it('A-6: a pool with no target is not reported as paid', async () => {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    const container = await insert('containers', buildContainer({ workspace_id: t.workspace.id, created_by: t.member.id }));
    await insert('container_participants', buildParticipant({ container_id: container.id, workspace_member_id: m.member.id }));
    const res = await request(app).get(`${t.base}/${m.member.id}/contribution-summary`).set('Authorization', t.header);
    expect(res.body.data.containers.map((c) => c.status)).toEqual(['no_target']);
  });
});

// ── Admin notes are never sent to the person they are about ───────
describe("admin notes stay out of the member's own responses", () => {
  const NOTE = 'admin-eyes-only';

  async function noted() {
    const t = await seedTenant();
    const m = await seedMember(t.workspace.id);
    await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', t.header).send({ admin_notes: NOTE }).expect(200);
    return { t, m };
  }

  it('on a self-edit, whether or not anything changed', async () => {
    const { t, m } = await noted();
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await request(app).patch(`${t.base}/${m.member.id}`).set('Authorization', m.header)
        .send({ relationship_to_head: 'Cousin' }).expect(200);
      expect(res.body.data.member.relationship_to_head).toBe('Cousin');
      expect(JSON.stringify(res.body)).not.toContain(NOTE);
    }
    // The note itself is untouched, and the admin still reads it.
    const seen = await request(app).get(`${t.base}/${m.member.id}`).set('Authorization', t.header).expect(200);
    expect(seen.body.data.member.admin_notes).toBe(NOTE);
  });

  it('when a removed member accepts a new invite', async () => {
    const { t, m } = await noted();
    await request(app).delete(`${t.base}/${m.member.id}`).set('Authorization', t.header).expect(200);
    const invite = await request(app).post(`/v1/workspaces/${t.workspace.id}/invites`).set('Authorization', t.header).send({}).expect(201);

    const res = await request(app).post(`/v1/invites/${invite.body.data.token}/accept`).set('Authorization', m.header).send({}).expect(200);

    expect(res.body.data.member.id).toBe(m.member.id);
    expect(JSON.stringify(res.body)).not.toContain(NOTE);
    expect((await row('workspace_members', m.member.id)).admin_notes).toBe(NOTE);
  });
});
