// tests/unit/services/cycle_generation.service.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return {
    supabaseAdmin: instance.client,
    supabase: instance.client,
    supabaseAuth: instance.client,
    __mockInstance: instance,
  };
});
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const { generateCycles, ensureCycleTargets } = require('../../../src/services/cycle_generation.service');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const CONTAINER_ID = 'container-1';

describe('services/cycle_generation.service — generateCycles', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-15T00:00:00Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('container not found -> early return, no further queries', async () => {
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });

    await generateCycles({ container_id: CONTAINER_ID });

    expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'from').length).toBe(1);
  });

  it('first-ever generation starts from recurrence_start with cycle_number 1', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 3 });

    const upsertCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID);
    expect(upsertCalls[0].args[0].cycle_number).toBe(1);
    expect(upsertCalls[0].args[0].cycle_start).toBe('2026-01-01');
  });

  it('subsequent generation starts the day after lastCycle.cycle_end, with incremented cycle_number', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-02-28', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: { cycle_number: 1, cycle_end: '2026-01-31' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-2' }, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 3 });

    const upsertCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID);
    expect(upsertCall.args[0].cycle_number).toBe(2);
    expect(upsertCall.args[0].cycle_start).toBe('2026-02-01');
  });

  const cycleUpserts = () => mockSupabaseInstance.getCalls()
    .filter((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID && c.args[0]?.cycle_number)
    .map((c) => c.args[0]);

  async function generate(container, lastCycle = null, months = 6) {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, created_by: 'admin-1', ...container }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: lastCycle, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: months });
    return cycleUpserts();
  }

  // EP-23: Jan 31 + 1 month used to overflow to Mar 3, and the drift never recovered.
  it('EP-23: a monthly pool started on the 31st keeps month-end boundaries without drifting', async () => {
    jest.setSystemTime(new Date('2026-01-31T00:00:00Z'));
    const cycles = await generate({ recurrence_cadence: 'monthly', recurrence_start: '2026-01-31' }, null, 4);

    expect(cycles.slice(0, 4).map((c) => [c.cycle_start, c.cycle_end])).toEqual([
      ['2026-01-31', '2026-02-27'],
      ['2026-02-28', '2026-03-30'],
      ['2026-03-31', '2026-04-29'],
      ['2026-04-30', '2026-05-30'],
    ]);
    // consecutive cycles never overlap and never leave a gap
    cycles.slice(1).forEach((c, i) => {
      const prevEnd = new Date(`${cycles[i].cycle_end}T00:00:00Z`).getTime();
      expect(new Date(`${c.cycle_start}T00:00:00Z`).getTime() - prevEnd).toBe(86400000);
    });
  });

  it('EP-23: quarterly and yearly cadences anchor on the start day too (Feb 29)', async () => {
    jest.setSystemTime(new Date('2028-02-29T00:00:00Z'));
    const q = await generate({ recurrence_cadence: 'quarterly', recurrence_start: '2027-11-30' }, null, 9);
    expect(q.map((c) => c.cycle_start).slice(0, 3)).toEqual(['2027-11-30', '2028-02-29', '2028-05-30']);

    mockSupabaseInstance.reset();
    const y = await generate({ recurrence_cadence: 'yearly', recurrence_start: '2028-02-29' }, null, 36);
    expect(y.map((c) => c.cycle_start).slice(0, 2)).toEqual(['2028-02-29', '2029-02-28']);
  });

  // EP-22: a far-past start must not make one run write thousands of cycles.
  it('EP-22: one run is capped, and continues from the last stored cycle next time', async () => {
    jest.setSystemTime(new Date('2026-01-15T00:00:00Z'));
    const cycles = await generate({ recurrence_cadence: 'weekly', recurrence_start: '1990-01-01' }, null, 3);
    expect(cycles).toHaveLength(520);
    expect(cycles[0].cycle_number).toBe(1);
    expect(cycles[519].cycle_number).toBe(520);
  });

  it('recurrence_end earlier than the default cutoff stops generation there', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 12 });

    const upsertCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID);
    expect(upsertCalls).toHaveLength(1);
  });

  it('monthly cadence starting on the 31st resolves to a valid calendar cycle_end (month-length rollover)', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-31', recurrence_end: '2026-02-28', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });

    const upsertCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID);
    expect(upsertCall.args[0].cycle_end).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(upsertCall.args[0].cycle_end).toString()).not.toBe('Invalid Date');
  });

  it('pause_pool override marks the cycle "skipped" and creates NO contributor_targets for it', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: { timezone: 'UTC' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [{ override_type: 'pause_pool', cycle_start: '2026-01-01', member_id: null, new_target: null, new_currency: null }], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', is_current: true, cycle_id: null }] }], error: null });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });

    const cycleUpsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID);
    expect(cycleUpsert.args[0].status).toBe('skipped');

    const targetUpserts = mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert' && c.args[0]?.workspace_member_id);
    expect(targetUpserts).toHaveLength(0);
  });

  it('skip_member override excludes only that participant from target creation', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: { timezone: 'UTC' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [{ override_type: 'skip_member', cycle_start: '2026-01-01', member_id: 'm1', new_target: null, new_currency: null }], error: null });
    mockSupabaseInstance.mockNextResponse({
      data: [
        { id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', is_current: true, cycle_id: null }] },
        { id: 'p2', workspace_member_id: 'm2', contributor_targets: [{ target_amount: 50, target_currency: 'USD', is_current: true, cycle_id: null }] },
      ],
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });

    const targetUpserts = mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert' && c.args[0]?.workspace_member_id);
    expect(targetUpserts).toHaveLength(1);
    expect(targetUpserts[0].args[0].workspace_member_id).toBe('m2');
  });

  it('adjust_target override uses the overridden amount/currency instead of the base target', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: { timezone: 'UTC' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [{ override_type: 'adjust_target', cycle_start: '2026-01-01', member_id: 'm1', new_target: 200, new_currency: 'EUR' }], error: null });
    mockSupabaseInstance.mockNextResponse({
      data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', is_current: true, cycle_id: null }] }],
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });

    const targetUpsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert' && c.args[0]?.workspace_member_id === 'm1');
    expect(targetUpsert.args[0].target_amount).toBe(200);
    expect(targetUpsert.args[0].target_currency).toBe('EUR');
  });

  it('idempotent re-run: a duplicate cycle upsert resolves to no row, so no targets are created for it', async () => {
    mockSupabaseInstance.mockNextResponse({
      data: { id: CONTAINER_ID, recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', recurrence_end: '2026-01-31', created_by: 'admin-1' },
      error: null,
    });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [] }], error: null });
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });

    await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });

    const targetUpserts = mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert' && c.args[0]?.workspace_member_id);
    expect(targetUpserts).toHaveLength(0);
  });
});


describe('services/cycle_generation.service — ensureCycleTargets (BUG-008: late participants)', () => {
  beforeEach(() => { mockSupabaseInstance.reset(); jest.clearAllMocks(); });

  const upserts = () => mockSupabaseInstance.getCalls().filter((c) => c.method === 'upsert').map((c) => c.args[0]);

  it('gives a participant added later a target in every open/upcoming cycle that lacks one', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, created_by: 'admin-1' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [
      { id: 'cy1', cycle_start: '2026-01-01', cycle_end: '2026-01-31' },
      { id: 'cy2', cycle_start: '2026-02-01', cycle_end: '2026-02-28' },
    ], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [
      // has the base target and already has cy1; missing cy2
      { id: 'p1', workspace_member_id: 'm1', contributor_targets: [
        { is_current: true, cycle_id: null, target_amount: 100, target_currency: 'USD' },
        { is_current: true, cycle_id: 'cy1', target_amount: 100, target_currency: 'USD' } ] },
      // no base target at all -> nothing to copy
      { id: 'p2', workspace_member_id: 'm2', contributor_targets: [] },
    ], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // overrides

    await ensureCycleTargets(CONTAINER_ID);

    expect(upserts()).toHaveLength(1);
    expect(upserts()[0]).toEqual(expect.objectContaining({ container_participant_id: 'p1', cycle_id: 'cy2', target_amount: 100, due_date: '2026-02-28' }));
  });

  it('only works on an active, non-deleted container and writes nothing for an inactive one (EP-10)', async () => {
    mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // archived / completed / deleted -> filtered out

    await ensureCycleTargets(CONTAINER_ID);

    const calls = mockSupabaseInstance.getCalls();
    expect(calls.some((c) => c.method === 'eq' && c.args[0] === 'status' && c.args[1] === 'active')).toBe(true);
    expect(calls.some((c) => c.method === 'is' && c.args[0] === 'deleted_at' && c.args[1] === null)).toBe(true);
    expect(upserts()).toHaveLength(0);
  });

  it('does nothing when the pool has no open or upcoming cycles', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, created_by: 'admin-1' }, error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });

    await ensureCycleTargets(CONTAINER_ID);

    expect(upserts()).toHaveLength(0);
  });

  // EP-05/06: with several overrides for one (cycle, member) the LATEST wins, in
  // agreement with resync_cycle_target() in migrations/001_schema.sql.
  describe('override precedence (latest wins)', () => {
    const run = async (overrides) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, created_by: 'admin-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cy1', cycle_start: '2026-01-01', cycle_end: '2026-01-31' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [
        { id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ is_current: true, cycle_id: null, target_amount: 100, target_currency: 'USD' }] },
      ], error: null });
      mockSupabaseInstance.mockNextResponse({ data: overrides, error: null });
      await ensureCycleTargets(CONTAINER_ID);
      return upserts();
    };
    const ov = (type, created_at, extra = {}) => ({ cycle_start: '2026-01-01', member_id: 'm1', override_type: type, created_at, ...extra });

    it('adjust after skip un-skips and uses the adjusted amount', async () => {
      const out = await run([ov('adjust_target', '2026-01-02T00:00:00Z', { new_target: 40 }), ov('skip_member', '2026-01-01T00:00:00Z')]);
      expect(out).toHaveLength(1);
      expect(out[0]).toEqual(expect.objectContaining({ cycle_id: 'cy1', target_amount: 40 }));
    });

    it('skip after adjust skips', async () => {
      const out = await run([ov('skip_member', '2026-01-02T00:00:00Z'), ov('adjust_target', '2026-01-01T00:00:00Z', { new_target: 40 })]);
      expect(out).toHaveLength(0);
    });

    it('a later adjustment replaces an earlier one', async () => {
      const out = await run([ov('adjust_target', '2026-01-01T00:00:00Z', { new_target: 40 }), ov('adjust_target', '2026-01-03T00:00:00Z', { new_target: 60 })]);
      expect(out[0].target_amount).toBe(60);
    });
  });

  describe('workspace timezone (RISK-004)', () => {
    beforeEach(() => { mockSupabaseInstance.reset(); jest.clearAllMocks(); jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });
    function arrange(timezone) {
      mockSupabaseInstance.mockNextResponse({
        data: { id: CONTAINER_ID, workspace_id: 'ws-1', recurrence_cadence: 'monthly', recurrence_start: '2026-02-01', recurrence_end: '2026-02-28', created_by: 'admin-1' },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { timezone }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
    }
    const firstCycleStatus = () => mockSupabaseInstance.getCalls()
      .find((c) => c.method === 'upsert' && c.args[0]?.container_id === CONTAINER_ID).args[0].status;

    it('a cycle starting on the 1st is already OPEN at local midnight in Lagos (31 Jan 23:30 UTC = 1 Feb 00:30 in Lagos)', async () => {
      jest.setSystemTime(new Date('2026-01-31T23:30:00Z'));
      arrange('Africa/Lagos');
      await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });
      expect(firstCycleStatus()).toBe('open');
    });

    it('the same instant in Los Angeles is still 31 Jan, so the cycle is NOT open yet', async () => {
      jest.setSystemTime(new Date('2026-01-31T23:30:00Z'));
      arrange('America/Los_Angeles');
      await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });
      expect(firstCycleStatus()).toBe('upcoming');
    });

    it('an unknown timezone falls back to UTC instead of failing', async () => {
      jest.setSystemTime(new Date('2026-01-31T23:30:00Z'));
      arrange('Not/AZone');
      await generateCycles({ container_id: CONTAINER_ID, generate_months_ahead: 1 });
      expect(firstCycleStatus()).toBe('upcoming');
    });
  });
});
