// Safety sweeps across every write tool.
//  1. Five simultaneous approvals of one card apply the change exactly once.
//  2. A card made by an admin cannot be used after that admin is demoted.
//  3. A card cannot be approved by another member or through another workspace.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { CASES } = require('./cases');

// Tables each tool may add rows to, used to count side effects of a replay.
const TABLES = ['containers', 'container_tasks', 'ledger_entries', 'disputes', 'groups', 'group_members', 'invite_links',
  'milestones', 'notifications', 'workspace_members', 'container_participants', 'contributor_targets', 'pool_cycle_overrides'];

describe('write tool safety sweeps', () => {
  const app = getTestApp();
  const h = auditHarness(app);
  const results = {};
  const note = (tool, key, value) => { (results[tool] ||= {})[key] = value; };
  afterAll(() => {
    fs.writeFileSync(process.env.SAFETY_OUT || path.join(__dirname, '.write-safety.json'), JSON.stringify(results, null, 1));
  });

  const count = async () => Object.fromEntries(await Promise.all(TABLES.map(async (table) => {
    const { count: total, error } = await h.db.from(table).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`${table}: ${error.message}`);
    return [table, total];
  })));
  const delta = (before, after) => Object.fromEntries(TABLES.filter((t) => after[t] !== before[t]).map((t) => [t, after[t] - before[t]]));

  const prepare = async (tool, spec) => {
    const w = await h.world();
    const s = spec(w);
    if (s.before) await s.before(h);
    const res = await h.proposeWrite(w, { tool, ...s });
    const proposal = h.proposalOf(res);
    expect(proposal).toBeDefined();
    return { w, s, proposal };
  };

  it.each(CASES)('%s: concurrent approvals apply once', async (tool, spec) => {
    // Baseline: what one approval adds.
    const one = await prepare(tool, spec);
    let before = await count();
    expect((await h.execute(one.w, one.proposal)).body.data.status).toBe('executed');
    const single = delta(before, await count());

    const many = await prepare(tool, spec);
    before = await count();
    let first = await h.decide(many.w.tenant, many.w.admin, many.proposal.id);
    const token = first.body?.data?.confirmation_token;
    const fire = () => (token
      ? request(app).post(`${h.agentBase(many.w)}/proposals/${many.proposal.id}/confirm`)
        .set('Authorization', many.w.admin.authHeader).send({ confirmation: 'confirm', confirmation_token: token })
      : h.decide(many.w.tenant, many.w.admin, many.proposal.id));
    let responses;
    if (token) responses = await Promise.all(Array.from({ length: 5 }, fire));
    else {
      // Tier 2/3: restart with a fresh card so all five approvals race from pending.
      const fresh = await prepare(tool, spec);
      before = await count();
      many.w = fresh.w; many.proposal = fresh.proposal; many.s = fresh.s;
      responses = await Promise.all(Array.from({ length: 5 }, fire));
    }
    const replay = await fire();
    const raced = delta(before, await count());
    note(tool, 'approvals', responses.map((r) => r.body?.data?.status ?? r.body?.error?.code));
    note(tool, 'single', single);
    note(tool, 'raced', raced);
    note(tool, 'replay', replay.body?.data?.status ?? replay.body?.error?.code);
    expect(raced).toEqual(single);
    expect(await many.s.check(h)).toBe(true);
    expect(replay.body?.data?.status).toBe('executed');
  });

  it.each(CASES.filter(([tool]) => !['mark_notification_read', 'mark_all_notifications_read', 'update_my_profile',
    'delete_contact', 'update_task', 'create_ledger_entry', 'delete_ledger_entry', 'delete_proof', 'raise_dispute',
    'add_dispute_note'].includes(tool)))('%s: a demoted admin cannot approve their old card', async (tool, spec) => {
    const { w, s, proposal } = await prepare(tool, spec);
    // There is no role-change endpoint on this branch, so change the row the way an operator would.
    // The request-level membership cache still says "admin", which is the harder case.
    await w.tenant.addMember({ role: 'admin', display_name: 'Second Admin' });
    const { error } = await h.db.from('workspace_members').update({ role: 'member' }).eq('id', w.me);
    expect(error).toBeNull();
    const res = await h.decide(w.tenant, w.admin, proposal.id);
    const confirmToken = res.body?.data?.confirmation_token;
    note(tool, 'demoted', res.body?.data?.status ?? res.body?.error?.code);
    expect(confirmToken).toBeUndefined();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await s.check(h)).toBe(false);
  });

  it.each(CASES)('%s: nobody else can approve the card', async (tool, spec) => {
    const { w, s, proposal } = await prepare(tool, spec);
    const otherAdmin = await w.tenant.addMember({ role: 'admin', display_name: 'Other Admin' });
    const stranger = await h.seedTenant();
    const attempts = [
      await h.decide(w.tenant, otherAdmin, proposal.id),
      await h.decide(w.tenant, w.ada, proposal.id),
      await h.decide(stranger, stranger.admin, proposal.id),
      await request(app).post(`${h.agentBase(w)}/proposals/${proposal.id}/approve`).set('Authorization', stranger.admin.authHeader).send({}),
    ];
    note(tool, 'others', attempts.map((r) => r.status));
    expect(attempts.every((r) => r.status === 403 || r.status === 404)).toBe(true);
    expect(await s.check(h)).toBe(false);
  });
});
