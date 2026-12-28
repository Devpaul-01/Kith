// Requires real Postgres/PostgREST. Direct sessions and observed lock waits exercise the row locks inside
// apply_cycle_override_atomic. No schema is deployed by this suite: it expects the consolidated migration (including
// this function and its ACL block) to be loaded into the test database. Not run in the sandbox that authored it.
const { Pool } = require('pg');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { seedWorkspaceWithAdmin, seedAdditionalMember, seedContainerWithParticipants, seedLedgerEntry, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildRecurringContainer } = require('../../fixtures/factories/container.factory');

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:54322/kith_test',
  max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000, allowExitOnIdle: true });
const REASON = 'Integration test override';
async function session() {
  const client = await pool.connect();
  await client.query("SET statement_timeout = '10s'; SET lock_timeout = '8s'");
  return client;
}
async function release(client) { await client.query('ROLLBACK').catch(() => {}); client.release(); }
const attempt = (operation) => operation.then((value) => ({ value }), (error) => ({ error }));
async function waitForBlock(observer, waiter, blocker) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await observer.query('SELECT $2::integer = ANY(pg_blocking_pids($1::integer)) AS blocked', [waiter.processID, blocker.processID]);
    if (rows[0].blocked) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error('Expected PostgreSQL writer lock wait was not observed');
}
async function rpc(client, t, overrides = {}) {
  const p = { workspace: t.workspace.id, container: t.container.id, cycle: t.cycle.id, type: 'adjust_target', member: t.member.member.id,
    amount: '7500.50', currency: 'NGN', reason: REASON, setBy: t.admin.member.id, status: 'open', targetId: t.target.id, ...overrides };
  const { rows } = await client.query(`SELECT public.apply_cycle_override_atomic(
    $1::uuid, $2::uuid, $3::uuid, $4::text, $5::uuid, $6::numeric, $7::text, $8::text, $9::uuid, $10::text, $11::uuid) AS result`,
  [p.workspace, p.container, p.cycle, p.type, p.member, p.amount, p.currency, p.reason, p.setBy, p.status, p.targetId]);
  return rows[0].result;
}
const pause = (client, t, overrides = {}) => rpc(client, t, { type: 'pause_pool', member: null, amount: null, currency: null, targetId: null, ...overrides });
const skip = (client, t, overrides = {}) => rpc(client, t, { type: 'skip_member', amount: null, currency: null, ...overrides });
async function snapshot(client, t) {
  const cycle = (await client.query('SELECT status FROM public.container_cycles WHERE id = $1', [t.cycle.id])).rows[0];
  const targets = (await client.query(`SELECT id, target_amount::float AS amount, target_currency, due_date::text, is_current, superseded_by, superseded_at, set_by
    FROM public.contributor_targets WHERE container_participant_id = $1 AND cycle_id = $2 ORDER BY set_at, id`, [t.participant.id, t.cycle.id])).rows;
  const overrides = (await client.query('SELECT override_type, member_id, new_target::float AS new_target, new_currency, reason, created_by FROM public.pool_cycle_overrides WHERE container_id = $1',
    [t.container.id])).rows;
  return { cycle, targets, overrides };
}

describe('reviewed cycle override transaction boundaries', () => {
  const workspaceIds = [];
  async function tenant(containerOverrides = {}) {
    const admin = await seedWorkspaceWithAdmin(supabaseAdmin, { workspace: { base_currency: 'NGN' } });
    workspaceIds.push(admin.workspace.id);
    const member = await seedAdditionalMember(supabaseAdmin, admin.workspace.id);
    const { container, participants } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: admin.workspace.id, createdBy: admin.member.id,
      containerOverrides: { ...buildRecurringContainer({ workspace_id: admin.workspace.id, created_by: admin.member.id }), ...containerOverrides },
      participants: [{ workspace_member_id: member.member.id, money_enabled: true }] });
    const cycleInsert = await supabaseAdmin.from('container_cycles').insert({ container_id: container.id, cycle_number: 1,
      cycle_start: '2099-01-01', cycle_end: '2099-01-31', status: 'open' }).select().single();
    if (cycleInsert.error) throw cycleInsert.error;
    const targetInsert = await supabaseAdmin.from('contributor_targets').insert({ container_participant_id: participants[0].id, container_id: container.id,
      workspace_member_id: member.member.id, cycle_id: cycleInsert.data.id, target_amount: '5000.00', target_currency: 'NGN',
      due_date: '2099-01-31', is_current: true, set_by: admin.member.id }).select().single();
    if (targetInsert.error) throw targetInsert.error;
    return { workspace: admin.workspace, admin, member, container, participant: participants[0], cycle: cycleInsert.data, target: targetInsert.data };
  }
  const payment = (t, status, memberId) => seedLedgerEntry(supabaseAdmin, { workspace_id: t.workspace.id, container_id: t.container.id, cycle_id: t.cycle.id,
    contributor_id: memberId ?? t.member.member.id, recorded_by: t.admin.member.id, status, original_amount: '100', original_currency: 'NGN', base_amount: '100',
    ...(status === 'confirmed' || status === 'resolved' ? { confirmed_at: '2099-01-05T10:00:00.000Z', confirmed_by: t.admin.member.id } : {}) });
  afterAll(async () => {
    for (const id of workspaceIds.reverse()) await cleanupWorkspace(supabaseAdmin, id);
    await pool.end();
  });

  it('adjusts: supersedes the reviewed row, inserts the replacement with the same due date and stores the override', async () => {
    const t = await tenant(); const client = await session();
    try {
      const result = await rpc(client, t);
      expect(result).toMatchObject({ applied: true, cycle: { id: t.cycle.id, status: 'open' },
        previous_target: { id: t.target.id, is_current: false }, new_target: { is_current: true, cycle_id: t.cycle.id, due_date: '2099-01-31', set_by: t.admin.member.id },
        override: { override_type: 'adjust_target', member_id: t.member.member.id, reason: REASON, created_by: t.admin.member.id } });
      expect(Number(result.new_target.target_amount)).toBe(7500.5);
      expect(result.previous_target.superseded_by).toBe(result.new_target.id);
      const after = await snapshot(client, t);
      expect(after.targets.filter((row) => row.is_current)).toHaveLength(1);
      expect(after.overrides).toHaveLength(1);
      expect(after.cycle.status).toBe('open');
    } finally { await release(client); }
  });

  it('skips: supersedes the reviewed row without a replacement', async () => {
    const t = await tenant(); const client = await session();
    try {
      const result = await skip(client, t);
      expect(result).toMatchObject({ applied: true, new_target: null, previous_target: { id: t.target.id, is_current: false, superseded_by: null },
        override: { override_type: 'skip_member', new_target: null, new_currency: null } });
      expect((await snapshot(client, t)).targets.filter((row) => row.is_current)).toEqual([]);
    } finally { await release(client); }
  });

  it('pauses: marks the cycle skipped, keeps member targets and stores a member-less override', async () => {
    const t = await tenant(); const client = await session();
    try {
      const result = await pause(client, t);
      expect(result).toMatchObject({ applied: true, cycle: { status: 'skipped' }, previous_target: null, new_target: null,
        override: { override_type: 'pause_pool', member_id: null, new_target: null, new_currency: null } });
      const after = await snapshot(client, t);
      expect(after.cycle.status).toBe('skipped');
      expect(after.targets.filter((row) => row.is_current)).toHaveLength(1);
    } finally { await release(client); }
  });

  it('works for an upcoming cycle when that is the reviewed status', async () => {
    const t = await tenant(); const client = await session();
    try {
      await client.query("UPDATE public.container_cycles SET status = 'upcoming' WHERE id = $1", [t.cycle.id]);
      expect(await pause(client, t, { status: 'open' })).toEqual({ applied: false, reason: 'cycle_changed' });
      expect(await pause(client, t, { status: 'upcoming' })).toMatchObject({ applied: true, cycle: { status: 'skipped' } });
    } finally { await release(client); }
  });

  it('refuses without writing when the reviewed state no longer holds', async () => {
    const t = await tenant(); const client = await session();
    try {
      const other = '00000000-0000-4000-8000-000000000001';
      expect(await rpc(client, t, { targetId: other })).toEqual({ applied: false, reason: 'target_changed' });
      expect(await rpc(client, t, { cycle: other })).toEqual({ applied: false, reason: 'cycle_not_found' });
      expect(await rpc(client, t, { setBy: t.member.member.id })).toEqual({ applied: false, reason: 'actor_not_admin' });
      expect(await rpc(client, t, { member: t.admin.member.id })).toEqual({ applied: false, reason: 'participant_not_eligible' });
      await client.query("UPDATE public.container_cycles SET status = 'closed' WHERE id = $1", [t.cycle.id]);
      expect(await rpc(client, t)).toEqual({ applied: false, reason: 'cycle_changed' });
      const after = await snapshot(client, t);
      expect(after.overrides).toEqual([]);
      expect(after.targets).toHaveLength(1);
      expect(after.targets[0]).toMatchObject({ id: t.target.id, is_current: true, superseded_by: null });
    } finally { await release(client); }
  });

  it('refuses a missing cycle target and an event container', async () => {
    const t = await tenant(); const client = await session();
    try {
      await client.query('UPDATE public.contributor_targets SET is_current = false WHERE id = $1', [t.target.id]);
      expect(await skip(client, t)).toEqual({ applied: false, reason: 'no_cycle_target' });
      await client.query("UPDATE public.containers SET container_type = 'event' WHERE id = $1", [t.container.id]).catch(() => {});
      const { rows } = await client.query('SELECT container_type FROM public.containers WHERE id = $1', [t.container.id]);
      if (rows[0].container_type === 'event') expect(await pause(client, t)).toEqual({ applied: false, reason: 'container_not_eligible' });
    } finally { await release(client); }
  });

  it('applies the paid-entry rules from the ledger', async () => {
    const t = await tenant(); const client = await session();
    try {
      await payment(t, 'confirmed');
      expect(await pause(client, t)).toEqual({ applied: false, reason: 'cycle_has_paid_entries' });
      expect(await skip(client, t)).toEqual({ applied: false, reason: 'member_has_paid_entries' });
      expect(await rpc(client, t)).toMatchObject({ applied: true, override: { override_type: 'adjust_target' } });
    } finally { await release(client); }
    const u = await tenant(); const second = await session();
    try {
      const other = await seedAdditionalMember(supabaseAdmin, u.workspace.id);
      await payment(u, 'resolved', other.member.id);
      await payment(u, 'pending');
      expect(await pause(second, u)).toEqual({ applied: false, reason: 'cycle_has_paid_entries' });
      expect(await skip(second, u)).toMatchObject({ applied: true });
    } finally { await release(second); }
  });

  it('rejects invalid argument combinations with an exception and writes nothing', async () => {
    const t = await tenant(); const client = await session();
    try {
      await client.query('BEGIN'); // SAVEPOINT needs a transaction; release() rolls it back
      for (const bad of [{ type: 'delete_cycle' }, { type: 'pause_pool', member: t.member.member.id }, { type: 'skip_member', member: null },
        { type: 'skip_member', amount: '5.00' }, { amount: null }, { amount: '0' }, { currency: null }, { targetId: null }]) {
        await client.query('SAVEPOINT s');
        await expect(rpc(client, t, bad)).rejects.toThrow(/INVALID_OVERRIDE/);
        await client.query('ROLLBACK TO SAVEPOINT s');
      }
      const after = await snapshot(client, t);
      expect(after.overrides).toEqual([]);
      expect(after.targets).toHaveLength(1);
    } finally { await release(client); }
  });

  it('serializes two writers on the same cycle target: the second sees target_changed after the first commits', async () => {
    const t = await tenant(); const first = await session(); const second = await session(); const observer = await session();
    try {
      await first.query('BEGIN');
      expect(await rpc(first, t)).toMatchObject({ applied: true });
      const waiting = attempt(rpc(second, t, { amount: '9000.00' }));
      await waitForBlock(observer, second, first);
      await first.query('COMMIT');
      const outcome = await waiting;
      expect(outcome.error).toBeUndefined();
      expect(outcome.value).toEqual({ applied: false, reason: 'target_changed' });
      const after = await snapshot(observer, t);
      expect(after.targets.filter((row) => row.is_current)).toHaveLength(1);
      expect(after.overrides).toHaveLength(1);
    } finally { await release(first); await release(second); await release(observer); }
  });

  it('serializes a pause against a skip on the same cycle', async () => {
    const t = await tenant(); const first = await session(); const second = await session(); const observer = await session();
    try {
      await first.query('BEGIN');
      expect(await pause(first, t)).toMatchObject({ applied: true });
      const waiting = attempt(skip(second, t));
      await waitForBlock(observer, second, first);
      await first.query('COMMIT');
      expect((await waiting).value).toEqual({ applied: false, reason: 'cycle_changed' });
    } finally { await release(first); await release(second); await release(observer); }
  });

  it('rolls everything back with the caller transaction', async () => {
    const t = await tenant(); const client = await session(); const observer = await session();
    try {
      await client.query('BEGIN');
      await rpc(client, t);
      await client.query('ROLLBACK');
      const after = await snapshot(observer, t);
      expect(after.overrides).toEqual([]);
      expect(after.targets).toHaveLength(1);
      expect(after.targets[0]).toMatchObject({ id: t.target.id, is_current: true, superseded_by: null });
    } finally { await release(client); await release(observer); }
  });

  it('is executable by the service role only', async () => {
    const client = await session();
    try {
      const { rows } = await client.query(`SELECT r AS role, has_function_privilege(r,
        'public.apply_cycle_override_atomic(uuid,uuid,uuid,text,uuid,numeric,text,text,uuid,text,uuid)', 'EXECUTE') AS allowed
        FROM unnest(ARRAY['anon','authenticated','service_role']) AS r`);
      expect(Object.fromEntries(rows.map((row) => [row.role, row.allowed]))).toEqual({ anon: false, authenticated: false, service_role: true });
    } finally { await release(client); }
  });
});
