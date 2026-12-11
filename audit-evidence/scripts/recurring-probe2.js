// Carry-forward when per-cycle targets DO exist (participants present before
// cycle generation, reached through "convert to recurring"). Member pays each
// month in full through the UI-shaped payload (no cycle_id).
const { scenario, api, db, save } = require('./lib');
require('/home/claude/Kith/backend/node_modules/dotenv').config({ path: '/home/claude/Kith/backend/.env' });
(async () => {
  const pg = await db();
  const q = async (sql, p) => (await pg.query(sql, p)).rows;
  const s = await scenario('rec2', { members: 1, target: 10000 });
  const A = s.admin, M = s.members[0];
  const start = new Date(); start.setUTCMonth(start.getUTCMonth() - 2); start.setUTCDate(1);
  const conv = await api('POST', `${s.base}/convert-to-recurring`, { token: A.token, body: { recurrence_cadence: 'monthly', recurrence_start: start.toISOString().slice(0, 10), carry_forward_unpaid: true } });
  const cid = conv.data.new_container.id;
  const base = `/v1/workspaces/${s.workspaceId}/containers/${cid}`;
  const gen = require('/home/claude/Kith/backend/src/services/cycle_generation.service.js');
  await gen.generateCycles({ container_id: cid, generate_months_ahead: 3 });
  for (const m of [1, 2]) {
    const pay = await api('POST', `${base}/ledger?force=true`, { token: M.token, body: { entry_type: 'contribution', contributor_id: M.memberId, original_amount: 10000, original_currency: 'NGN', base_amount: 10000, payment_method: 'bank_transfer', note: `Rent month ${m}`, is_crypto: false }, headers: {} });
    const id = pay.data?.entry?.id || pay.data?.id;
    await api('POST', `${base}/ledger/${id}/confirm`, { token: A.token, body: {} });
  }
  const lifecycle = require('/home/claude/Kith/backend/src/services/cycle_lifecycle.service.js');
  await lifecycle.runCycleLifecycle();
  await new Promise((r) => setTimeout(r, 2000));
  const details = {
    convert_status: conv.status, convert_response: conv.json, container_id: cid,
    member_paid_confirmed_total: (await q(`select sum(base_amount)::float s, count(*)::int n, bool_and(cycle_id is null) all_without_cycle from ledger_entries where container_id=$1 and contributor_id=$2 and status='confirmed'`, [cid, M.memberId]))[0],
    cycles: await q(`select cycle_number, to_char(cycle_start,'YYYY-MM-DD') s, to_char(cycle_end,'YYYY-MM-DD') e, status from container_cycles where container_id=$1 order by cycle_number`, [cid]),
    targets_per_cycle: await q(`select cc.cycle_number, ct.target_amount::float, ct.is_current from contributor_targets ct join container_cycles cc on cc.id=ct.cycle_id where ct.container_id=$1 and ct.workspace_member_id=$2 order by cc.cycle_number, ct.is_current`, [cid, M.memberId]),
    carry_forwards: await q(`select * from cycle_carry_forwards where container_id=$1`, [cid]),
    notifications: await q(`select type, title, body from notifications where recipient_id=$1 and type like 'carry%'`, [M.memberId]).catch((e) => e.message),
  };
  const partId = (await q('select id from container_participants where container_id=$1 and workspace_member_id=$2', [cid, M.memberId]))[0]?.id;
  details.cycle_targets_api = partId ? (await api('GET', `${base}/participants/${partId}/cycle-targets`, { token: A.token })).data?.cycle_targets?.map((c) => ({ n: c.cycle.cycle_number, target: c.target, paid: c.confirmed_paid_base, status: c.status })) : null;
  console.log(JSON.stringify(details, null, 1).slice(0, 5000));
  save('04-recurring-carry-forward', { results: [{ id: 'R2', details }] });
  await pg.end(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
