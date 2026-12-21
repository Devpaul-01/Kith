jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/container.service', () => ({ getContainer: jest.fn() }));
jest.mock('../../../src/services/member.service', () => ({ getMember: jest.fn() }));
jest.mock('../../../src/services/search.service', () => ({ findMembers: jest.fn(), findContainers: jest.fn() }));
jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));

const db = require('../../../src/config/supabase').__mockInstance;
const containerService = require('../../../src/services/container.service');
const memberService = require('../../../src/services/member.service');
const { getContributionReport, resolvePeriod } = require('../../../src/agent/services/summary-tools.service');
const { getAvailableTools, executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { MAX_ROWS } = require('../../../src/services/contribution-report.service');

const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const CONTAINER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';
const NOW = new Date(Date.UTC(2026, 11, 20, 23, 30)); // 20 December 2026
const context = (role = 'member') => ({
  userId: '11111111-1111-4111-8111-111111111111',
  member: { id: MEMBER_ID, role, isActive: true, workspaceId: WORKSPACE_ID },
  workspace: { id: WORKSPACE_ID, baseCurrency: 'NGN' },
});
const entry = (status, base, original = base, currency = 'NGN', id = Math.random().toString(16).slice(2)) =>
  ({ id, status, base_amount: base, original_amount: original, original_currency: currency });
const calls = () => db.getCalls().map((call) => `${call.method}:${call.args.map((arg) => (Array.isArray(arg) ? arg.join(',') : String(arg))).join(':')}`);
const run = (args, role = 'member') => getContributionReport({ context: context(role), args, now: NOW });

beforeEach(() => {
  db.reset();
  containerService.getContainer.mockReset().mockResolvedValue({});
  memberService.getMember.mockReset().mockResolvedValue({});
});

describe('resolvePeriod', () => {
  it.each([
    ['this_month', '2026-12-01', '2026-12-31'],
    ['last_month', '2026-11-01', '2026-11-30'],
    ['this_year', '2026-01-01', '2026-12-31'],
  ])('%s covers whole UTC days', (period, from, to) => {
    expect(resolvePeriod({ period }, NOW)).toEqual({ label: period, from, to });
  });

  it('crosses a year boundary for last month and knows February', () => {
    expect(resolvePeriod({ period: 'last_month' }, new Date(Date.UTC(2027, 0, 5)))).toEqual({ label: 'last_month', from: '2026-12-01', to: '2026-12-31' });
    expect(resolvePeriod({ period: 'last_month' }, new Date(Date.UTC(2028, 2, 1)))).toEqual({ label: 'last_month', from: '2028-02-01', to: '2028-02-29' });
  });

  it('uses the given days, and is all time when nothing is given', () => {
    expect(resolvePeriod({ from: '2026-03-01', to: '2026-03-31' })).toEqual({ label: 'custom', from: '2026-03-01', to: '2026-03-31' });
    expect(resolvePeriod({ from: '2026-03-01' })).toEqual({ label: 'custom', from: '2026-03-01', to: null });
    expect(resolvePeriod({})).toEqual({ label: 'all_time', from: null, to: null });
  });
});

describe('get_contribution_report', () => {
  it('is an offered tier-1 read', () => {
    expect(getAvailableTools(context()).find((tool) => tool.name === 'get_contribution_report')).toMatchObject({ tier: 1, minRole: 'member' });
  });

  it('adds money exactly, in integer cents, split by status, and never mixes currencies', async () => {
    db.mockResponses({ data: [
      entry('confirmed', '0.10'), entry('confirmed', '0.20'), entry('resolved', '1000000.05'),
      entry('pending', '5000.00'), entry('proof_uploaded', '250.50'), entry('disputed', '75.25'),
      entry('reversed', '999.00'), entry('confirmed', '1500.00', '1.00', 'USD'),
    ], error: null });
    const result = await run({ scope: 'workspace', period: 'all_time' }, 'admin');
    expect(result.totals).toEqual({
      confirmed: { count: 4, base_total: '1001500.35' },
      pending: { count: 2, base_total: '5250.50' },
      disputed: { count: 1, base_total: '75.25' },
    });
    expect(result.by_original_currency).toEqual([
      { currency: 'NGN', confirmed_total: '1000000.35', pending_total: '5250.50', disputed_total: '75.25' },
      { currency: 'USD', confirmed_total: '1.00', pending_total: '0.00', disputed_total: '0.00' },
    ]);
  });

  it('echoes the period, entry kinds and base currency back to the model', async () => {
    db.mockResponses({ data: [], error: null });
    const result = await run({ scope: 'workspace', period: 'this_month' }, 'admin');
    expect(result).toMatchObject({
      scope: 'workspace', visibility: 'all_members', base_currency: 'NGN', entry_types: ['contribution', 'correction'],
      period: { label: 'this_month', from: '2026-12-01', to: '2026-12-31', timezone: 'UTC' },
    });
    expect(result.totals.confirmed).toEqual({ count: 0, base_total: '0.00' });
  });

  it('bounds the query by workspace, entry kinds and UTC days, with the end day included', async () => {
    db.mockResponses({ data: [], error: null });
    await run({ scope: 'workspace', from: '2026-12-01', to: '2026-12-31' }, 'admin');
    expect(calls()).toEqual(expect.arrayContaining([
      'from:ledger_entries', `eq:workspace_id:${WORKSPACE_ID}`, 'in:entry_type:contribution,correction',
      'gte:recorded_at:2026-12-01T00:00:00.000Z', 'lt:recorded_at:2027-01-01T00:00:00.000Z',
    ]));
    expect(calls().some((call) => call.startsWith('eq:contributor_id'))).toBe(false);
  });

  it('forces a member to their own entries whatever scope they ask for', async () => {
    db.mockResponses({ data: [], error: null });
    const result = await run({ scope: 'workspace' }, 'member');
    expect(calls()).toContain(`eq:contributor_id:${MEMBER_ID}`);
    expect(result.visibility).toBe('own_entries_only');
  });

  it('refuses a member asking for someone else, and queries nothing', async () => {
    await expect(run({ scope: 'member', member_id: OTHER_ID })).rejects.toMatchObject({ statusCode: 403 });
    expect(db.getCalls()).toHaveLength(0);
  });

  it('defaults a member report to the caller and lets an admin read another member after verifying them', async () => {
    db.mockResponses({ data: [], error: null }, { data: [], error: null });
    expect((await run({ scope: 'member' })).member_id).toBe(MEMBER_ID);
    expect(memberService.getMember).not.toHaveBeenCalled();
    const admin = await run({ scope: 'member', member_id: OTHER_ID }, 'admin');
    expect(admin.member_id).toBe(OTHER_ID);
    expect(memberService.getMember).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, memberId: OTHER_ID, isAdmin: true });
    expect(calls()).toContain(`eq:contributor_id:${OTHER_ID}`);
  });

  it('requires a live container in this workspace before reading a container report', async () => {
    const { NotFoundError } = require('../../../src/utils/errors');
    containerService.getContainer.mockRejectedValue(new NotFoundError('Container not found'));
    await expect(run({ scope: 'container', container_id: CONTAINER_ID }, 'admin')).rejects.toMatchObject({ statusCode: 404 });
    expect(db.getCalls()).toHaveLength(0);
    containerService.getContainer.mockResolvedValue({});
    db.mockResponses({ data: [], error: null });
    await run({ scope: 'container', container_id: CONTAINER_ID }, 'admin');
    expect(containerService.getContainer).toHaveBeenLastCalledWith({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, callerMemberId: MEMBER_ID });
    expect(calls()).toContain(`eq:container_id:${CONTAINER_ID}`);
  });

  it('reads every page, so a long period is never silently cut at one page', async () => {
    const page = (size) => Array.from({ length: size }, (_, index) => entry('confirmed', '1.00', '1.00', 'NGN', `id-${index}`));
    db.mockResponses({ data: page(1000), error: null }, { data: page(1000), error: null }, { data: page(37), error: null });
    const result = await run({ scope: 'workspace' }, 'admin');
    expect(result.totals.confirmed).toEqual({ count: 2037, base_total: '2037.00' });
    expect(calls().filter((call) => call.startsWith('range:'))).toEqual(['range:0:999', 'range:1000:1999', 'range:2000:2999']);
  });

  it('refuses rather than under-count when a period holds more entries than it can total', async () => {
    const page = Array.from({ length: 1000 }, (_, index) => entry('confirmed', '1.00', '1.00', 'NGN', `id-${index}`));
    db.mockResponses(...Array.from({ length: MAX_ROWS / 1000 + 1 }, () => ({ data: page, error: null })));
    await expect(run({ scope: 'workspace' }, 'admin')).rejects.toMatchObject({ code: 'CONTRIBUTION_REPORT_TOO_LARGE', statusCode: 422 });
  });

  it.each([
    [{ data: null, error: { message: 'db' } }],
    [{ data: {}, error: null }],
    [{ data: [entry('confirmed', 'ten')], error: null }],
    [{ data: [entry('confirmed', '1.234')], error: null }],
  ])('fails closed on a bad database response %j', async (response) => {
    db.mockResponses(response);
    await expect(run({ scope: 'workspace' }, 'admin')).rejects.toMatchObject({ code: 'CONTRIBUTION_REPORT_UNAVAILABLE', statusCode: 503 });
  });

  it.each([
    [{}], [{ scope: 'galaxy' }], [{ scope: 'container' }], [{ scope: 'workspace', container_id: CONTAINER_ID }],
    [{ scope: 'workspace', member_id: OTHER_ID }], [{ scope: 'workspace', period: 'this_month', from: '2026-12-01' }],
    [{ scope: 'workspace', from: '2026-12-31', to: '2026-12-01' }], [{ scope: 'workspace', from: '2026-02-30' }],
    [{ scope: 'workspace', period: 'yesterday' }], [{ scope: 'workspace', workspace_id: OTHER_ID }],
  ])('rejects invalid or unrecognized arguments %j without querying', async (args) => {
    await expect(executeReadTool({ name: 'get_contribution_report', args, context: context('admin') })).rejects.toMatchObject({ statusCode: 400 });
    expect(db.getCalls()).toHaveLength(0);
  });
});
