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
