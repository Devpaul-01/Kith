// Carry-forward correctness where per-cycle targets exist. Uses the pool from
// recurring-probe2 (argv[2]=workspaceId, argv[3]=containerId, argv[4]=admin email, argv[5]=member email).
// Steps: admin sets a 10,000 standing target -> cycle generation extended so new
// cycles carry targets -> member pays 10,000 three times via UI-shaped payload ->
// the real lifecycle job runs with the clock moved forward to 2027-07-02.
const { api, db, save } = require('./lib');
require('/home/claude/Kith/backend/node_modules/dotenv').config({ path: '/home/claude/Kith/backend/.env' });
(async () => {
  const [ws, cid, adminEmail, memberEmail] = process.argv.slice(2);
  const pg = await db(); const q = async (s, p) => (await pg.query(s, p)).rows;
  const login = async (email) => (await api('POST', '/v1/auth/login', { body: { email, password: 'AuditPass123' }, headers: { 'x-forwarded-for': `10.55.${Math.floor(Math.random()*200)}.${Math.floor(Math.random()*200)}` } })).data.access_token;
  const A = await login(adminEmail), M = await login(memberEmail);
  const base = `/v1/workspaces/${ws}/containers/${cid}`;
  const mem = (await q(`select wm.id, cp.id pid from workspace_members wm join users u on u.id=wm.user_id join container_participants cp on cp.workspace_member_id=wm.id and cp.container_id=$2 where u.email=$1`, [memberEmail, cid]))[0];
  const st = await api('POST', `${base}/participants/${mem.pid}/set-target`, { token: A, body: { amount: 10000, currency: 'NGN' } });
  const gen = require('/home/claude/Kith/backend/src/services/cycle_generation.service.js');
  await gen.generateCycles({ container_id: cid, generate_months_ahead: 7 });
  for (let i = 0; i < 3; i++) {
    const p = await api('POST', `${base}/ledger?force=true`, { token: M, body: { entry_type: 'contribution', contributor_id: mem.id, original_amount: 10000, original_currency: 'NGN', base_amount: 10000, payment_method: 'bank_transfer', note: `monthly ${i}`, is_crypto: false } });
    await api('POST', `${base}/ledger/${p.data.entry?.id || p.data.id}/confirm`, { token: A, body: {} });
  }
  // move the clock forward for the lifecycle job only
  const RealDate = Date; const offset = new RealDate('2027-07-02T08:00:00Z') - RealDate.now();
  global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); } static now() { return RealDate.now() + offset; } };
  const lifecycle = require('/home/claude/Kith/backend/src/services/cycle_lifecycle.service.js');
  await lifecycle.runCycleLifecycle();
  global.Date = RealDate;
  await new Promise((r) => setTimeout(r, 2000));
  const details = {
    set_target_status: st.status,
    confirmed_paid: (await q(`select sum(base_amount)::float total, count(*)::int n, bool_and(cycle_id is null) none_linked_to_cycle from ledger_entries where container_id=$1 and contributor_id=$2 and status='confirmed'`, [cid, mem.id]))[0],
    cycles: await q(`select cycle_number n, to_char(cycle_start,'YYYY-MM-DD') s, status, (select string_agg(target_amount::text||case when is_current then '' else '(old)' end, ',') from contributor_targets t where t.cycle_id=c.id and t.workspace_member_id=$2) targets from container_cycles c where container_id=$1 order by cycle_number`, [cid, mem.id]),
    carry_forwards: await q(`select (select cycle_number from container_cycles where id=from_cycle_id) from_n, (select cycle_number from container_cycles where id=to_cycle_id) to_n, amount::float from cycle_carry_forwards where container_id=$1 order by 1`, [cid]),
    member_notifications: await q(`select type, body from notifications where recipient_id=$1 and type='carry_forward_applied'`, [mem.id]),
  };
  details.cycle_targets_api = (await api('GET', `${base}/participants/${mem.pid}/cycle-targets`, { token: A })).data?.cycle_targets?.map((c) => ({ n: c.cycle.cycle_number, target: c.target?.target_amount ?? c.target, paid: c.confirmed_paid_base, status: c.status }));
  console.log(JSON.stringify(details, null, 1));
  save('05-carry-forward-with-targets', { results: [{ id: 'R3', details }] });
  await pg.end(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
