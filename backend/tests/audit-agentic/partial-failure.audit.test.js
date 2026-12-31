// One row of a multi-row write fails at the database. The reply to the approval
// must not claim more than what was written. Faults are injected with a
// temporary trigger on the local throwaway database and removed after each test.
const { execFileSync } = require('child_process');
const request = require('supertest');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');

const app = getTestApp();
const sql = (statement) => execFileSync('psql', [process.env.TEST_DATABASE_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
const failRow = (table, event, condition) => sql(
  `create or replace function audit_fail() returns trigger language plpgsql as $$ begin raise exception 'injected fault'; end $$;`
  + `drop trigger if exists audit_fail on ${table};`
  + `create trigger audit_fail before ${event} on ${table} for each row when (${condition}) execute function audit_fail();`);

describe('a row fails in the middle of a multi-row write', () => {
  const h = auditHarness(app);
  const tables = ['notifications', 'group_members', 'container_tasks', 'container_participants', 'ledger_entries', 'milestones'];
  afterEach(() => tables.forEach((table) => sql(`drop trigger if exists audit_fail on ${table}`)));

  const card = async (w, spec) => {
    const res = await h.proposeWrite(w, spec);
    const proposal = h.proposalOf(res);
    expect(proposal).toBeDefined();
    return proposal;
  };
  const reply = (res) => ({ http: res.status, status: res.body?.data?.status, result: res.body?.data?.result, code: res.body?.error?.code });
  const later = async (w, proposal) => reply(await request(app).post(`${h.agentBase(w)}/proposals/${proposal.id}/check`)
    .set('Authorization', w.admin.authHeader).send({}));
  const out = (name, value) => process.stdout.write(`OUT ${name}: ${JSON.stringify(value)}\n`);

  it('announcement: one of the recipients cannot be written', async () => {
    const w = await h.world();
    const proposal = await card(w, { tool: 'announce_to_workspace', target: false, args: { title: 'Family meeting', body: 'Sunday at 4' } });
    failRow('notifications', 'insert', `new.recipient_id = '${w.emeka.member.id}'`);
    const done = reply(await h.execute(w, proposal));
    const sent = (await h.rows('notifications', { workspace_id: w.ws, title: 'Family meeting' })).map((n) => n.recipient_id);
    out('announce', { card: proposal.summary, done, written: sent.length, planned: proposal.after.recipient_count });
    // Either say it failed, or say how many were reached.
    expect(done.status === 'executed' && sent.length < proposal.after.recipient_count
      && done.result?.sent_count === undefined).toBe(false);
  });

  it('reminders: one of two members cannot be written', async () => {
    const w = await h.world();
    const part = w.poolEmekaPart;
    await h.db.from('contributor_targets').insert({ container_participant_id: part.id, container_id: w.pool.id,
      workspace_member_id: w.emeka.member.id, cycle_id: w.cycle.id, set_by: w.me, target_amount: 40, target_currency: 'USD', is_current: true });
    const proposal = await card(w, { tool: 'remind_members', query: 'Monthly Dues' });
    failRow('notifications', 'insert', `new.recipient_id = '${w.emeka.member.id}'`);
    const done = reply(await h.execute(w, proposal));
    const sent = await h.rows('notifications', { workspace_id: w.ws, type: 'manual_reminder' });
    out('reminders', { card: proposal.summary, done, written: sent.length, planned: proposal.after.reminding });
    expect(proposal.after.reminding).toBe(2);
    expect(done.status === 'executed' && sent.length < 2).toBe(false);
  });

  it('new group: a chosen member cannot be added', async () => {
    const w = await h.world();
    const proposal = await card(w, { tool: 'create_group', memberQuery: 'Emeka Obi, Tunde Bello', args: { name: 'Youth Wing' } });
    failRow('group_members', 'insert', `new.workspace_member_id = '${w.tunde.member.id}'`);
    const done = reply(await h.execute(w, proposal));
    const [group] = await h.rows('groups', { workspace_id: w.ws, name: 'Youth Wing' });
    const members = group ? (await h.rows('group_members', { group_id: group.id })).length : 0;
    out('create_group', { card: proposal.summary, done, groupCreated: Boolean(group), members, planned: 2, later: await later(w, proposal) });
    expect(done.status === 'executed' && members < 2).toBe(false);
  });

  it('bulk tasks: the second task cannot be written', async () => {
    const w = await h.world();
    const proposal = await card(w, { tool: 'bulk_create_tasks', query: 'Ada Wedding', args: { tasks: [{ title: 'Bulk one' }, { title: 'Bulk two' }] } });
    failRow('container_tasks', 'insert', `new.title = 'Bulk two'`);
    const done = reply(await h.execute(w, proposal));
    const written = (await h.rows('container_tasks', { container_id: w.wedding.id })).filter((t) => t.title.startsWith('Bulk')).length;
    const check = await later(w, proposal);
    out('bulk_create_tasks', { done, written, check });
    expect(done.status === 'executed' && written < 2).toBe(false);
    expect(written === 0 || written === 2).toBe(true);
  });

  it('confirm pending payments: one of two cannot be confirmed', async () => {
    const w = await h.world();
    const second = await h.insert('ledger_entries', { ...w.entryPending, id: undefined, original_amount: 60, base_amount: 60, note: 'second pending' });
    const proposal = await card(w, { tool: 'confirm_pending_payments', query: 'Ada Wedding' });
    failRow('ledger_entries', 'update', `old.id = '${second.id}'`);
    const done = reply(await h.execute(w, proposal));
    let count = 0;
    for (const { id } of proposal.before.view.entries) if ((await h.row('ledger_entries', id)).status === 'confirmed') count += 1;
    out('confirm_pending', { card: proposal.summary, done, confirmed: count, planned: proposal.after.confirming });
    expect(count).toBeLessThan(proposal.after.confirming);
    expect(done.result).toMatchObject({ confirmed_count: count, requested_count: proposal.after.confirming });
  });

  it('add from group: the write itself fails', async () => {
    const w = await h.world();
    await h.db.from('group_members').insert({ group_id: w.group.id, workspace_member_id: w.tunde.member.id });
    const proposal = await card(w, { tool: 'add_participants_from_group', query: 'Monthly Dues', memberQuery: 'Elders Circle' });
    failRow('container_participants', 'insert', `new.workspace_member_id = '${w.tunde.member.id}'`);
    const done = reply(await h.execute(w, proposal));
    const written = (await h.rows('container_participants', { container_id: w.pool.id, workspace_member_id: w.tunde.member.id })).length;
    sql('drop trigger audit_fail on container_participants');
    const check = await later(w, proposal);
    const retry = reply(await h.decide(w.tenant, w.admin, proposal.id));
    out('add_from_group', { done, written, check, retry });
    expect(done.status).not.toBe('executed');
    expect(written).toBe(0);
  });

  it('complete a container: an unsaved milestone is disclosed in the reply', async () => {
    const w = await h.world();
    const proposal = await card(w, { tool: 'complete_container', query: 'Ada Wedding', args: { outcome_details: 'Lovely day' } });
    failRow('milestones', 'insert', `new.title is not null`);
    const done = reply(await h.execute(w, proposal));
    const status = (await h.row('containers', w.wedding.id)).status;
    const milestones = (await h.rows('milestones', { workspace_id: w.ws })).length;
    out('complete_container', { after: proposal.after, done, containerStatus: status, milestones, check: await later(w, proposal) });
    expect(milestones).toBe(1); // only the one that was already there
    expect(done.result.milestone.outcome).toBe('unconfirmed');
  });
});
