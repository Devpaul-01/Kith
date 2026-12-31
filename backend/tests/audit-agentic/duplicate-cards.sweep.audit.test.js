// Two cards for the same change, both made before either is approved (the user
// asked twice, or two tabs). Records what approving the second one does.
// Also checks, after the first approval, that cached dashboard and overdue data
// match a fresh read.
const fs = require('fs');
const path = require('path');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { CASES } = require('./cases');
const dashboard = require('../../src/services/dashboard.service');
const cache = require('../../src/services/dashboard-cache.service');

const TABLES = ['containers', 'container_tasks', 'ledger_entries', 'disputes', 'groups', 'group_members', 'invite_links',
  'milestones', 'notifications', 'workspace_members', 'container_participants', 'contributor_targets', 'pool_cycle_overrides',
  'user_contacts', 'container_cycles'];

describe('duplicate card sweep', () => {
  const h = auditHarness(getTestApp());
  const results = [];
  afterAll(() => {
    fs.writeFileSync(process.env.DUP_OUT || path.join(__dirname, '.duplicates.json'), JSON.stringify(results, null, 1));
  });

  const count = async () => Object.fromEntries(await Promise.all(TABLES.map(async (table) => {
    const { count: total, error } = await h.db.from(table).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`${table}: ${error.message}`);
    return [table, total];
  })));
  const delta = (before, after) => Object.fromEntries(TABLES.filter((t) => after[t] !== before[t]).map((t) => [t, after[t] - before[t]]));

  const snapshot = async (w) => {
    const dash = await dashboard.getDashboardData({ workspaceId: w.ws, isAdmin: true, memberId: w.me });
    const overdue = await dashboard.getOverdueSummaryData({ workspaceId: w.ws });
    // recent_activity carries audit rows written by this very approval; compare the figures.
    const { recent_activity, unread_activity_count, ...figures } = dash;
    return JSON.stringify([figures, overdue]);
  };

  it.each(CASES)('%s', async (tool, spec) => {
    const w = await h.world();
    const s = spec(w);
    if (s.before) await s.before(h);
    await snapshot(w); // warm the caches
    const make = async () => h.proposalOf(await h.proposeWrite(w, { tool, ...s }));
    const first = await make();
    const second = await make();
    const row = { tool, secondCard: Boolean(second) };
    results.push(row);
    expect(first).toBeDefined();

    const start = await count();
    const a = await h.execute(w, first);
    row.first = a.body?.data?.status ?? a.body?.error?.code;
    row.firstDelta = delta(start, await count());

    await new Promise((resolve) => setTimeout(resolve, 100));
    const cached = await snapshot(w);
    await cache.invalidateDashboard(w.ws);
    row.cacheStale = cached !== await snapshot(w);

    if (!second) return;
    const mid = await count();
    const b = await h.execute(w, second);
    row.second = b.body?.data?.status ?? b.body?.error?.code;
    row.secondMessage = b.body?.error?.message;
    row.secondDelta = delta(mid, await count());
  });
});
