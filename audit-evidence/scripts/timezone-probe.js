// RISK-004 regression: workspace timezone through the live API.
require('/home/claude/Kith/backend/node_modules/dotenv').config({ path: '/home/claude/Kith/backend/.env' });
const { scenario, api, db } = require('./lib');
(async () => {
  const pg = await db();
  const s = await scenario('tz', { members: 1, target: 10000 });
  const A = s.admin, W = s.workspaceId;
  const out = {};
  const get = await api('GET', `/v1/workspaces/${W}`, { token: A.token });
  out.defaultTimezone = (get.data.workspace || get.data).timezone;
  const bad = await api('PATCH', `/v1/workspaces/${W}`, { token: A.token, body: { timezone: 'Mars/Olympus' } });
  out.invalidStatus = bad.status;
  const good = await api('PATCH', `/v1/workspaces/${W}`, { token: A.token, body: { timezone: 'Pacific/Kiritimati' } });
  out.updateStatus = good.status;
  out.dbTimezone = (await pg.query('select timezone from workspaces where id=$1', [W])).rows[0].timezone;
  // Cycle generation uses the zone: Kiritimati (UTC+14) is already "tomorrow" relative to UTC.
  const start = new Date().toISOString().slice(0, 10);
  const conv = await api('POST', `${s.base}/convert-to-recurring`, { token: A.token, body: { recurrence_cadence: 'monthly', recurrence_start: start, carry_forward_unpaid: true } });
  out.convertStatus = conv.status;
  const cid = conv.data.new_container.id;
  await require('/home/claude/Kith/backend/src/services/cycle_generation.service.js').generateCycles({ container_id: cid, generate_months_ahead: 2 });
  out.cycles = (await pg.query('select cycle_number, cycle_start::text, cycle_end::text, status from container_cycles where container_id=$1 order by cycle_number', [cid])).rows;
  const dash = await api('GET', `/v1/workspaces/${W}/dashboard`, { token: A.token });
  out.dashboardStatus = dash.status;
  console.log(JSON.stringify(out, null, 2));
  require('fs').writeFileSync(__dirname + '/../after-fixes/timezone-probe.json', JSON.stringify(out, null, 2));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
