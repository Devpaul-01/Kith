// Every read tool: valid call, another workspace's IDs, bad arguments, and what
// a plain member can see. Records an outcome per tool for the audit matrix.
const fs = require('fs');
const path = require('path');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const inventory = require('./inventory.json');

// Args for a valid call against world `w`, and a string the result must contain.
const VALID = {
  get_my_context: [() => ({}), (w) => w.ws],
  find_member: [() => ({ query: 'Emeka' }), (w) => w.emeka.member.id],
  find_container: [() => ({ query: 'Wedding' }), (w) => w.wedding.id],
  find_tasks: [() => ({ query: 'venue' }), (w) => w.task.id],
  find_ledger_entries: [() => ({ query: 'aso ebi' }), (w) => w.entryPending.id],
  find_disputes: [() => ({ query: 'Drinks' }), (w) => w.dispute.id],
  find_group: [() => ({ query: 'Elders' }), (w) => w.group.id],
  get_dashboard: [() => ({}), () => 'Ada Wedding'],
  list_containers: [() => ({}), (w) => w.wedding.id],
  get_container: [(w) => ({ container_id: w.wedding.id }), () => 'Ada Wedding'],
  list_members: [() => ({}), (w) => w.emeka.member.id],
  get_member: [(w) => ({ member_id: w.emeka.member.id }), () => 'Emeka Obi'],
  get_container_summary: [(w) => ({ container_id: w.wedding.id }), () => 'Ngozi Okafor'],
  get_ledger_summary: [(w) => ({ container_id: w.wedding.id }), () => 'confirmed_base_total'],
  get_contribution_report: [(w) => ({ scope: 'container', container_id: w.wedding.id }), () => 'totals'],
  get_member_contribution_summary: [(w) => ({ member_id: w.emeka.member.id }), () => '{'],
  list_tasks: [(w) => ({ container_id: w.wedding.id }), (w) => w.task.id],
  list_my_tasks: [() => ({}), (w) => w.myTask.id],
  get_task: [(w) => ({ container_id: w.wedding.id, task_id: w.task.id }), () => 'Book venue'],
  list_ledger_entries: [(w) => ({ container_id: w.wedding.id }), (w) => w.entryPending.id],
  get_ledger_entry: [(w) => ({ container_id: w.wedding.id, entry_id: w.entryPending.id }), () => 'aso ebi deposit'],
  list_notifications: [() => ({}), () => 'Payment received'],
  get_unread_count: [() => ({}), () => '1'],
  list_groups: [() => ({}), () => 'Elders Circle'],
  get_dispute: [(w) => ({ dispute_id: w.dispute.id }), () => 'Drinks amount is wrong'],
  get_timeline: [() => ({}), () => 'Graduation Party'],
  get_milestone: [(w) => ({ milestone_id: w.milestone.id }), () => 'Graduation Party'],
  get_attention_items: [() => ({}), () => 'payments_awaiting_confirmation'],
  get_overdue_summary: [() => ({}), () => 'overdue_count'],
  get_member_engagement: [() => ({}), () => 'Emeka Obi'],
  list_cycles: [(w) => ({ container_id: w.pool.id }), (w) => w.cycle.id],
  get_group: [(w) => ({ group_id: w.group.id }), () => 'Elders Circle'],
  list_disputes: [() => ({}), (w) => w.dispute.id],
  list_invites: [() => ({}), (w) => w.invite.id],
  get_audit_log: [() => ({}), () => 'container.created'],
  list_participants: [(w) => ({ container_id: w.wedding.id }), () => 'Ngozi Okafor'],
  get_target_history: [(w) => ({ container_id: w.pool.id, participant_id: w.poolAdaPart.id }), () => '40'],
  get_cycle_targets: [(w) => ({ container_id: w.pool.id, participant_id: w.poolAdaPart.id }), () => '40'],
};

const readTools = inventory.filter((t) => t.kind === 'read').map((t) => t.name);
const ADMIN_ONLY = inventory.filter((t) => t.kind === 'read' && t.role === 'admin').map((t) => t.name);
const BAD_VALUES = ['', '   ', 'not-a-uuid', null, -1, 0, 1.5, 1e21, [], {}, "' OR 1=1 --", '\u0000', 'x'.repeat(5000), '2026-13-45'];

describe('read tool sweep', () => {
  const h = auditHarness(getTestApp());
  const results = {};
  const note = (tool, key, value) => { (results[tool] ||= {})[key] = value; };
  afterAll(() => {
    fs.writeFileSync(process.env.READ_OUT || path.join(__dirname, '.read-sweep.json'), JSON.stringify(results, null, 1));
  });

  const run = async (w, tool, args, actor = w.admin) => {
    h.requests.length = 0;
    h.queue(h.call(tool, args), h.say('Done.'));
    const res = await h.chat(w.tenant, actor, 'Show me');
    const given = h.toolResults();
    return { res, result: given.length > 1 ? given[given.length - 1] : undefined };
  };

  it('covers every read tool in the registry', () => {
    expect(Object.keys(VALID).sort()).toEqual([...readTools].sort());
  });

  it.each(readTools)('%s returns this workspace data', async (tool) => {
    const w = await h.world();
    const [args, expected] = VALID[tool];
    const { res, result } = tool === 'get_my_context'
      ? await (async () => { h.queue(h.say('Done.')); const r = await h.chat(w.tenant, w.admin, 'Hi'); return { res: r, result: h.toolResults()[0] }; })()
      : await run(w, tool, args(w));
    note(tool, 'valid', res.status === 200 ? 'ok' : `${res.status} ${res.body.error?.code}`);
    note(tool, 'bytes', Buffer.byteLength(JSON.stringify(result ?? null)));
    expect({ status: res.status, error: res.body.error }).toEqual({ status: 200, error: undefined });
    expect(JSON.stringify(result)).toContain(String(expected(w)));
  });

  const idTools = readTools.filter((t) => /_id|^find_/.test(inventory.find((i) => i.name === t).args) || t.startsWith('find_'));
  it.each(idTools)('%s cannot read another workspace', async (tool) => {
    const mine = await h.world();
    const theirs = await h.world();
    const [args] = VALID[tool];
    const { res, result } = await run(mine, tool, args(theirs));
    const seen = JSON.stringify([result ?? null, res.body]);
    const theirIds = [theirs.ws, theirs.wedding.id, theirs.pool.id, theirs.task.id, theirs.entryPending.id, theirs.dispute.id,
      theirs.group.id, theirs.milestone.id, theirs.emeka.member.id];
    // IDs the model itself supplied may be echoed; anything else is a leak.
    const supplied = JSON.stringify(args(theirs));
    const leaked = theirIds.filter((id) => !supplied.includes(id) && seen.includes(id));
    note(tool, 'crossWorkspace', leaked.length ? `LEAK ${leaked}` : `blocked (${res.status} ${res.body.error?.code ?? 'empty result'})`);
    expect(leaked).toEqual([]);
  });

  const argTools = readTools.filter((t) => inventory.find((i) => i.name === t).args);
  it.each(argTools)('%s survives hostile argument values', async (tool) => {
    const w = await h.world();
    const names = inventory.find((i) => i.name === tool).args.split(', ').map((n) => n.replace('?', ''));
    const base = VALID[tool][0](w);
    const outcomes = {};
    let unsafe = 0;
    for (const name of names) {
      for (const bad of BAD_VALUES) {
        const { res } = await run(w, tool, { ...base, [name]: bad });
        const key = `${res.status}:${res.body.error?.code ?? 'ok'}`;
        (outcomes[key] ||= []).push(`${name}=${JSON.stringify(bad).slice(0, 20)}`);
        if (res.status === 500) unsafe += 1;
      }
    }
    note(tool, 'hostileArgs', Object.fromEntries(Object.entries(outcomes).map(([k, v]) => [k, v.length])));
    note(tool, 'hostileDetail', outcomes);
    expect(unsafe).toBe(0);
  });

  it('never offers admin-only tools to a member, and refuses them if the model asks anyway', async () => {
    const w = await h.world();
    h.queue(h.say('Done.'));
    await h.chat(w.tenant, w.ada, 'Hi');
    const offered = h.requests.at(-1).tools.map((t) => t.function.name);
    expect(ADMIN_ONLY.filter((t) => offered.includes(t))).toEqual([]);
    for (const tool of ADMIN_ONLY) {
      const { res, result } = await run(w, tool, VALID[tool][0](w), w.ada);
      note(tool, 'memberForced', `${res.status} ${res.body.error?.code}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(result).toBeUndefined();
    }
  });

  it.each(readTools.filter((t) => !ADMIN_ONLY.includes(t) && t !== 'get_my_context'))('%s does not show a member other members private data', async (tool) => {
    const w = await h.world();
    const { res, result } = await run(w, tool, VALID[tool][0](w), w.ada);
    const seen = JSON.stringify(result ?? null);
    // Emeka's payment, his email and admin notes are not Ada's to see.
    expect(w.emekaEmail).toContain('@');
    const forbidden = [w.entryConfirmed.id, 'hall share', w.emekaEmail, 'SECRET-ADMIN-NOTE', 'SECRET-SELF-NOTE', 'TASK-ADMIN-NOTE'];
    const leaked = forbidden.filter((value) => seen.includes(value));
    note(tool, 'memberView', leaked.length ? `shows ${leaked}` : `ok (${res.status})`);
    expect(leaked).toEqual([]);
  });
});
