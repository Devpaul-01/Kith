// BUG-008 regression: after the fixes
//  (1) a payment recorded WITHOUT cycle_id is linked to the open cycle,
//  (2) a participant who gets a target after cycles exist has a target in every cycle,
//  (3) a member who paid in full is NOT carried forward / marked overdue,
//  (4) the carry-forward notification names the pool, not its UUID.
const { scenario, api, db, save } = require('./lib');
require('/home/claude/Kith/backend/node_modules/dotenv').config({ path: '/home/claude/Kith/backend/.env' });
(async () => {
  const pg = await db();
  const q = async (sql, p) => (await pg.query(sql, p)).rows;
  const s = await scenario('rec4', { members: 2, target: 10000 });
  const A = s.admin, M = s.members[0], M2 = s.members[1];
  const start = new Date(); start.setUTCDate(1);
  const conv = await api('POST', `${s.base}/convert-to-recurring`, { token: A.token, body: { recurrence_cadence: 'monthly', recurrence_start: start.toISOString().slice(0, 10), carry_forward_unpaid: true } });
  const cid = conv.data.new_container.id;
  const base = `/v1/workspaces/${s.workspaceId}/containers/${cid}`;
  const gen = require('/home/claude/Kith/backend/src/services/cycle_generation.service.js');
  await gen.generateCycles({ container_id: cid, generate_months_ahead: 3 });

  // Targets are not copied by "convert"; set them now that cycles already exist.
  for (const m of [M, M2]) {
    const pid = (await q('select id from container_participants where container_id=$1 and workspace_member_id=$2', [cid, m.memberId]))[0].id;
    await api('POST', `${base}/participants/${pid}/set-target`, { token: A.token, body: { amount: 10000 } });
  }
  const targetsPerMember = await q(`select workspace_member_id m, count(*)::int n from contributor_targets where container_id=$1 and cycle_id is not null and is_current group by 1`, [cid]);

  // Member 1 pays in full through the UI-shaped payload (no cycle_id); member 2 does not pay.
  const pay = await api('POST', `${base}/ledger?force=true`, { token: M.token, body: { entry_type: 'contribution', original_amount: 10000, payment_method: 'bank_transfer', is_crypto: false } });
  await api('POST', `${base}/ledger/${pay.data.entry?.id || pay.data.id}/confirm`, { token: A.token, body: {} });
  const paid = (await q(`select cycle_id is not null as linked from ledger_entries where container_id=$1 and contributor_id=$2`, [cid, M.memberId]))[0];

  // Advance the lifecycle clock past the end of cycle 1.
  const RealDate = Date; const offset = new RealDate(Date.now() + 36 * 86400000) - RealDate.now();
  global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); } static now() { return RealDate.now() + offset; } };
  await require('/home/claude/Kith/backend/src/services/cycle_lifecycle.service.js').runCycleLifecycle();
  global.Date = RealDate;
  await new Promise((r) => setTimeout(r, 2000));

  const cf = await q(`select (select cycle_number from container_cycles where id=to_cycle_id) to_n, cf.amount::float amount, wm.display_name from cycle_carry_forwards cf join contributor_targets t on t.id=cf.resulting_target_id join workspace_members wm on wm.id=t.workspace_member_id where cf.container_id=$1`, [cid]);
  const notes = await q(`select recipient_id, body from notifications where type='carry_forward_applied' and recipient_id = any($1)`, [[M.memberId, M2.memberId]]);
  const poolName = (await q('select name from containers where id=$1', [cid]))[0].name;
  const paidName = (await q('select display_name from workspace_members where id=$1', [M.memberId]))[0].display_name;
  const ok = {
    payment_linked_to_cycle: paid.linked === true,
    both_members_have_targets_in_every_cycle: targetsPerMember.length === 2 && targetsPerMember.every((r) => r.n >= 2),
    paid_member_not_carried_forward: !cf.some((r) => r.display_name === paidName),
    unpaid_member_carried_forward_10000: cf.some((r) => r.amount === 10000),
    notification_names_the_pool: notes.length > 0 && notes.every((n) => n.body.includes(poolName) && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(n.body)),
  };
  const details = { ok, paid, targetsPerMember, carry_forwards: cf, notifications: notes.map((n) => n.body), pool: poolName };
  console.log(JSON.stringify(details, null, 1));
  save('06-recurring-after-fix', { results: [{ id: 'R4', title: 'Recurring pool after BUG-008 fixes', outcome: Object.values(ok).every(Boolean) ? 'as-expected' : 'DEFECT', details }] });
  await pg.end(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
