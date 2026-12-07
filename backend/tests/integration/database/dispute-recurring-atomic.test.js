// Requires real Postgres/PostgREST/Redis. Proves the approved recurring-cycle broadening of the
// reviewed raise/resolve dispute functions: the same scope rules apply in the database under lock,
// event behavior is unchanged, and resolution changes no money.
const { Pool } = require('pg');
const { supabaseAdmin } = require('../../../src/config/supabase');
const disputes = require('../../../src/services/dispute.service');
const { seedWorkspaceWithAdmin, seedAdditionalMember, seedContainerWithParticipants, seedLedgerEntry, cleanupWorkspace } = require('../../helpers/dbHelper');
const { REASON } = require('../../helpers/agent-dispute-raise');
const { RESOLUTION_NOTE } = require('../../helpers/agent-dispute-resolve');

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:54322/kith_test',
  max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000, allowExitOnIdle: true });
const attempt = (operation) => operation.then((value) => ({ value }), (error) => ({ error }));
const raiseRpc = (tenant, expected = tenant.expected) => pool.query(
  'SELECT public.raise_dispute_reviewed_atomic($1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb) AS result',
  [tenant.workspace.id, tenant.owner.user.id, tenant.owner.member.id, REASON, JSON.stringify(expected)],
).then(({ rows }) => rows[0].result);
const resolveRpc = (tenant, expected, dispute) => pool.query(`SELECT public.resolve_dispute_reviewed_atomic(
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::timestamptz, $7::jsonb) AS result`,
[tenant.workspace.id, dispute.id, tenant.admin.user.id, tenant.admin.member.id, RESOLUTION_NOTE,
  '2026-11-16T12:03:00.000Z', JSON.stringify(expected)]).then(({ rows }) => rows[0].result);
async function states(tenant) {
  const { rows } = await pool.query(`SELECT e.status AS entry_status, e.cycle_id,
    (SELECT count(*)::int FROM public.disputes d WHERE d.ledger_entry_id = e.id) AS disputes
    FROM public.ledger_entries e WHERE e.id = $1`, [tenant.entry.id]);
  return rows[0];
}

describe('reviewed disputes on recurring-cycle contributions', () => {
  const workspaceIds = [];
  async function cycleFor(containerId, overrides = {}) {
    const { data, error } = await supabaseAdmin.from('container_cycles').insert({
      container_id: containerId, cycle_number: 1, cycle_start: '2026-11-01', cycle_end: '2026-11-30', status: 'open', ...overrides,
    }).select().single();
    if (error) throw new Error(`cycle insert failed: ${error.message}`);
    return data;
  }
  async function tenant({ type = 'recurring', cycle = 'own', cycleStatus = 'open' } = {}) {
    const admin = await seedWorkspaceWithAdmin(supabaseAdmin, { workspace: { base_currency: 'NGN' } });
    workspaceIds.push(admin.workspace.id);
    const owner = await seedAdditionalMember(supabaseAdmin, admin.workspace.id);
    const participants = [{ workspace_member_id: owner.member.id, money_enabled: true }];
    const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: admin.workspace.id,
      createdBy: admin.member.id, containerOverrides: { container_type: type }, participants });
    let cycleId = null;
    if (cycle === 'own') cycleId = (await cycleFor(container.id, { status: cycleStatus })).id;
    if (cycle === 'foreign') {
      const { container: other } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: admin.workspace.id,
        createdBy: admin.member.id, containerOverrides: { container_type: 'recurring' }, participants: [] });
      cycleId = (await cycleFor(other.id)).id;
    }
    const entry = await seedLedgerEntry(supabaseAdmin, { workspace_id: admin.workspace.id, container_id: container.id,
      contributor_id: owner.member.id, recorded_by: owner.member.id, status: 'confirmed', cycle_id: cycleId,
      original_amount: '5000.25', original_currency: 'NGN', base_amount: '5000.25',
      recorded_at: '2026-11-15T12:01:00.123Z', confirmed_at: '2026-11-15T12:02:00.456Z', confirmed_by: admin.member.id });
    return { workspace: admin.workspace, admin, owner, container, entry, cycleId };
  }
  const contextFor = (t) => disputes.getRaiseDisputeContext({ workspaceId: t.workspace.id, containerId: t.container.id,
    entryId: t.entry.id, callerId: t.owner.member.id, userId: t.owner.user.id, isAdmin: false });
  afterAll(async () => {
    for (const id of workspaceIds.reverse()) await cleanupWorkspace(supabaseAdmin, id);
    await pool.end();
  });

  it.each(['open', 'closed'])('raises then resolves a dispute for a recurring entry in a %s cycle with no monetary change', async (cycleStatus) => {
    const t = await tenant({ cycleStatus });
    t.expected = await contextFor(t);
    expect(t.expected).toMatchObject({ container_type: 'recurring', entry: { cycle_id: t.cycleId, status: 'confirmed' } });

    const raised = await raiseRpc(t);
    expect(raised.entry).toMatchObject({ status: 'disputed', cycle_id: t.cycleId, base_amount: '5000.25' });
    expect(raised.dispute).toMatchObject({ status: 'open', ledger_entry_id: t.entry.id });
    await expect(states(t)).resolves.toMatchObject({ entry_status: 'disputed', cycle_id: t.cycleId, disputes: 1 });

    const resolveExpected = await disputes.getResolveDisputeContext({ workspaceId: t.workspace.id, disputeId: raised.dispute.dispute_id ?? raised.dispute.id,
      callerId: t.admin.member.id, userId: t.admin.user.id, isAdmin: true });
    const resolved = await resolveRpc(t, resolveExpected, { id: raised.dispute.dispute_id ?? raised.dispute.id });
    expect(resolved.entry).toMatchObject({ status: 'resolved', cycle_id: t.cycleId, base_amount: '5000.25' });
    expect(resolved.dispute).toMatchObject({ status: 'resolved' });
    await expect(states(t)).resolves.toMatchObject({ entry_status: 'resolved', cycle_id: t.cycleId });
  });

  it.each([
    ['a recurring entry with no cycle', { type: 'recurring', cycle: 'none' }],
    ['a recurring entry whose cycle belongs to another container', { type: 'recurring', cycle: 'foreign' }],
    ['an event entry that claims a cycle', { type: 'event', cycle: 'foreign' }],
  ])('rejects %s in the database and writes nothing', async (_label, options) => {
    const valid = await tenant();
    valid.expected = await contextFor(valid);
    const t = await tenant(options);
    // The eligibility rule runs before snapshot comparison, so any reviewed snapshot is refused.
    const outcome = await attempt(raiseRpc(t, valid.expected));
    expect(outcome.error).toBeDefined();
    await expect(states(t)).resolves.toMatchObject({ entry_status: 'confirmed', disputes: 0 });
  });

  it('keeps event behavior unchanged: an event entry with no cycle is still accepted', async () => {
    const t = await tenant({ type: 'event', cycle: 'none' });
    t.expected = await contextFor(t);
    expect(t.expected).toMatchObject({ container_type: 'event', entry: { cycle_id: null } });
    const raised = await raiseRpc(t);
    expect(raised.entry).toMatchObject({ status: 'disputed', cycle_id: null });
  });
});
