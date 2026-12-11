// Recurring pool + carry-forward probe. Contributions are submitted exactly as
// the shipped UI submits them (no cycle_id), then the real nightly lifecycle
// job function is executed once to close past cycles.
const { scenario, api, db, save } = require('./lib');
const results = [];
(async () => {
  const pg = await db();
  const q = async (sql, p) => (await pg.query(sql, p)).rows;
  const s = await scenario('rec', { members: 1 });
  const A = s.admin, M = s.members[0];
  const start = new Date(); start.setUTCMonth(start.getUTCMonth() - 2); start.setUTCDate(1);
  const startStr = start.toISOString().slice(0, 10);
  const ct = await api('POST', `/v1/workspaces/${s.workspaceId}/containers`, { token: A.token, body: { name: 'Monthly Rent Pool', container_type: 'recurring', enable_money: true, recurrence_cadence: 'monthly', recurrence_start: startStr, carry_forward_unpaid: true, budget_currency: 'NGN' } });
  const cid = ct.data.id || ct.data.container?.id;
  const base = `/v1/workspaces/${s.workspaceId}/containers/${cid}`;
  const add = await api('POST', `${base}/participants`, { token: A.token, body: { participants: [{ workspace_member_id: M.memberId, money_enabled: true, target: { amount: 10000, currency: 'NGN' } }] } });
  // generate cycles synchronously with the real service
  require('/home/claude/Kith/backend/node_modules/dotenv').config({ path: '/home/claude/Kith/backend/.env' });
  const gen = require('/home/claude/Kith/backend/src/services/cycle_generation.service.js');
  await gen.generateCycles({ container_id: cid, generate_months_ahead: 3 });
  const cyclesBefore = await q('select id, cycle_number, cycle_start, cycle_end, status from container_cycles where container_id=$1 order by cycle_number', [cid]);
  // Member pays the full 10,000 for the first month through the UI-shaped payload (no cycle_id), admin confirms.
  const pay = await api('POST', `${base}/ledger`, { token: M.token, body: { entry_type: 'contribution', contributor_id: M.memberId, original_amount: 10000, original_currency: 'NGN', base_amount: 10000, payment_method: 'bank_transfer', note: 'Rent for month 1', is_crypto: false } });
  const payId = pay.data.entry?.id || pay.data.id;
  const conf = await api('POST', `${base}/ledger/${payId}/confirm`, { token: A.token, body: {} });
  const lifecycle = require('/home/claude/Kith/backend/src/services/cycle_lifecycle.service.js');
  await lifecycle.runCycleLifecycle();
  await new Promise((r) => setTimeout(r, 3000));
  const cyclesAfter = await q('select id, cycle_number, cycle_start, cycle_end, status from container_cycles where container_id=$1 order by cycle_number', [cid]);
  const carry = await q('select from_cycle_id, to_cycle_id, amount from cycle_carry_forwards where container_id=$1', [cid]).catch((e) => [{ error: e.message }]);
  const targets = await q(`select ct.cycle_id, cc.cycle_number, ct.target_amount, ct.is_current from contributor_targets ct left join container_cycles cc on cc.id=ct.cycle_id where ct.container_participant_id in (select id from container_participants where container_id=$1) order by cc.cycle_number nulls first`, [cid]);
  const entryRow = (await q('select cycle_id, status, base_amount from ledger_entries where id=$1', [payId]))[0];
  const partId = (await q('select id from container_participants where container_id=$1', [cid]))[0].id;
  const cycTargets = await api('GET', `${base}/participants/${partId}/cycle-targets`, { token: A.token });
  results.push({ id: 'R1', title: 'Paid-in-full member in a recurring pool', details: { recurrence_start: startStr, add_participants: add.status, cycles_before: cyclesBefore, payment: pay.status, confirm: conf.status, entry_after: entryRow, cycles_after_lifecycle: cyclesAfter, carry_forwards: carry, targets, cycle_targets_api: cycTargets.data } });
  console.log(JSON.stringify(results[0].details, null, 1).slice(0, 4000));
  save('03-recurring-probe', { scenario: { workspaceId: s.workspaceId, containerId: cid }, results });
  await pg.end(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
