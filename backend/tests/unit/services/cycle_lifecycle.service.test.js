// tests/unit/services/cycle_lifecycle.service.test.js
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
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../../src/services/notification.service');
jest.mock('../../../src/queues');

const { runCycleLifecycle } = require('../../../src/services/cycle_lifecycle.service');
const notification = require('../../../src/services/notification.service');
const { getQueue } = require('../../../src/queues');
const logger = require('../../../src/utils/logger');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

describe('services/cycle_lifecycle.service — runCycleLifecycle', () => {
  let queueAddMock;

  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-21T00:00:00Z'));
    notification.send.mockResolvedValue();
    queueAddMock = jest.fn().mockResolvedValue({ id: 'job-1' });
    getQueue.mockReturnValue({ add: queueAddMock });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // EP-10: the job used to select cycles by cycle status only, so archived, completed and
  // deleted pools kept opening cycles and announcing "unpaid balance" debt.
  describe('inactive pools are never processed (EP-10)', () => {
    it('both the open and the close selection are restricted to active, non-deleted containers', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await runCycleLifecycle();

      const calls = mockSupabaseInstance.getCalls();
      const selects = calls.filter((c) => c.method === 'select' && String(c.args[0]).includes('container_cycles_container_id_fkey'));
      expect(selects).toHaveLength(2);
      // inner join, so a cycle of an excluded container is dropped rather than returned with a null embed
      selects.forEach((c) => expect(String(c.args[0])).toContain('!inner'));
      expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'containers.status' && c.args[1] === 'active')).toHaveLength(2);
      expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'containers.deleted_at' && c.args[1] === null)).toHaveLength(2);
    });
  });

  it('no due cycles -> opened:0, closed:0', async () => {
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });
    mockSupabaseInstance.mockNextResponse({ data: [], error: null });

    await runCycleLifecycle();

    expect(logger.info).toHaveBeenCalledWith('Cycle lifecycle complete', { opened: 0, closed: 0 });
  });

  describe('openDueCycles — per-participant target fix', () => {
    it('sends EACH participant their OWN target amount, not participant #1\'s shared amount', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', cycle_start: '2026-07-01', containers: { workspaces: { timezone: 'UTC' } } }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', container_id: 'c1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { workspace_id: 'ws-1', name: 'Rent Pool' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1' }] },
          { workspace_member_id: 'm2', contributor_targets: [{ target_amount: 250, target_currency: 'USD', cycle_id: 'cycle-1' }] },
        ],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // closeDueCycles

      await runCycleLifecycle();

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        recipientIds: ['m1'], variables: expect.objectContaining({ amount: '100 USD' }),
      }));
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        recipientIds: ['m2'], variables: expect.objectContaining({ amount: '250 USD' }),
      }));
    });

    it('participant with no matching target for this cycle gets amount:"TBD"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', cycle_start: '2026-07-01', containers: { workspaces: { timezone: 'UTC' } } }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', container_id: 'c1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { workspace_id: 'ws-1', name: 'Rent Pool' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ workspace_member_id: 'm1', contributor_targets: [] }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await runCycleLifecycle();

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        variables: expect.objectContaining({ amount: 'TBD' }),
      }));
    });

    it('missing container -> skipped, no notification attempted', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', container_id: 'missing-container' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await runCycleLifecycle();

      expect(notification.send).not.toHaveBeenCalled();
    });

    it('a notification failure for one participant does not stop the loop for others', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', cycle_start: '2026-07-01', containers: { workspaces: { timezone: 'UTC' } } }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-1', container_id: 'c1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { workspace_id: 'ws-1', name: 'Rent Pool' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { workspace_member_id: 'm1', contributor_targets: [] },
          { workspace_member_id: 'm2', contributor_targets: [] },
        ],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      notification.send.mockRejectedValueOnce(new Error('notif failed')).mockResolvedValueOnce();

      await expect(runCycleLifecycle()).resolves.toBeUndefined();
      expect(notification.send).toHaveBeenCalledTimes(2);
    });
  });

  describe('closeDueCycles — carry-forward-as-debt logic', () => {
    it('carry_forward_unpaid:true, outstanding balance, next cycle exists -> calls apply_cycle_carry_forward_atomic and notifies the participant', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // openDueCycles: toOpen
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      }); // closeDueCycles: toClose
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null }); // claim (conditional update)
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      }); // carryForwardUnpaid: participants
      mockSupabaseInstance.mockNextResponse({ data: [{ contributor_id: 'm1', base_amount: 40, status: 'confirmed', cycle_id: 'cycle-1' }], error: null }); // ledger
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null }); // nextCycle
      mockSupabaseInstance.mockNextRpcResponse({ data: { applied: true, carried_amount: 60, new_target: { id: 't2', target_amount: 160 } }, error: null }); // apply_cycle_carry_forward_atomic

      await runCycleLifecycle();

      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic');
      expect(rpcCall.params).toEqual({
        p_container_participant_id: 'p1', p_container_id: 'c1', p_workspace_member_id: 'm1',
        p_from_cycle_id: 'cycle-1', p_to_cycle_id: 'next-cycle-1',
        p_amount: 60, p_currency: 'USD', p_due_date: '2026-08-31', p_set_by: 'admin-1',
      });

      // No ledger_entries insert of any kind — carry-forward is a target bump, not a payment.
      const ledgerInsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'insert' && c.args[0]?.entry_type === 'carry_forward');
      expect(ledgerInsert).toBeUndefined();

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'carry_forward_applied', recipientIds: ['m1'],
        variables: expect.objectContaining({ amount: '60.00 USD', container: expect.not.stringMatching(/^c1$/) }),
      }));
    });

    it('REGRESSION: a resolved (disputed-then-resolved) entry counts as paid — no double-charge carry-forward', async () => {
      // A contribution that was confirmed, disputed, and resolved in the
      // contributor's favor is still money they paid. Filtering only on
      // status === 'confirmed' here used to make this function treat
      // that amount as still outstanding and tack it on again as a NEW
      // debt on the next cycle's target — an actual double-charge.
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // openDueCycles: toOpen
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      }); // closeDueCycles: toClose
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null }); // claim (conditional update)
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      }); // carryForwardUnpaid: participants
      // Fully paid via a resolved dispute, not a plain confirmed entry.
      mockSupabaseInstance.mockNextResponse({ data: [{ contributor_id: 'm1', base_amount: 100, status: 'resolved', cycle_id: 'cycle-1' }], error: null }); // ledger
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null }); // nextCycle

      await runCycleLifecycle();

      // outstanding = 100 (target) - 100 (resolved, paid) = 0 -> no RPC call at all
      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic');
      expect(rpcCall).toBeUndefined();
      expect(notification.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'carry_forward_applied' }));
    });

    it('RPC reports already applied (prior run) -> no notification sent', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ contributor_id: 'm1', base_amount: 40, status: 'confirmed', cycle_id: 'cycle-1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { applied: false, reason: 'already_applied' }, error: null });

      await runCycleLifecycle();

      expect(notification.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'carry_forward_applied' }));
    });

    it('no next cycle exists -> RPC never called, no error', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // ledger
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // nextCycle: none found

      await expect(runCycleLifecycle()).resolves.toBeUndefined();

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toBeUndefined();
    });

    it('carry_forward_unpaid:false -> no carry-forward logic runs regardless of outstanding balance', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: false, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

      await runCycleLifecycle();

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toBeUndefined();
    });

    // Seeds the standard "one participant, one cycle with a next cycle" sequence.
    function seedCarryForward({ target, entries }) {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // openDueCycles: toOpen
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null }); // claim
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: target, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({
        data: entries.map((base_amount) => ({ contributor_id: 'm1', base_amount, status: 'confirmed', cycle_id: 'cycle-1' })),
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null });
    }

    it('REGRESSION (float drift): installments that sum exactly to the target are NOT carried forward', async () => {
      // 0.70 + 0.10 === 0.7999999999999999 in doubles, so 0.80 - paid was
      // +1.1e-16 > 0 and a phantom "unpaid balance" was sent to the RPC
      // (which the DB then rejects via CHECK (amount > 0)).
      seedCarryForward({ target: 0.8, entries: [0.7, 0.1] });

      await runCycleLifecycle();

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toBeUndefined();
      expect(notification.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'carry_forward_applied' }));
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('REGRESSION (float drift): larger multi-installment amounts that meet the target are not carried forward', async () => {
      seedCarryForward({ target: 4500.6, entries: [1500.1, 2300.2, 700.3] }); // sums to 4500.599999999999 as doubles

      await runCycleLifecycle();

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toBeUndefined();
    });

    it('a genuine one-cent shortfall IS carried forward as exactly 0.01', async () => {
      seedCarryForward({ target: 100, entries: [99.99] });
      mockSupabaseInstance.mockNextRpcResponse({ data: { applied: true }, error: null });

      await runCycleLifecycle();

      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic');
      expect(rpcCall.params.p_amount).toBe(0.01);
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'carry_forward_applied', variables: expect.objectContaining({ amount: '0.01 USD' }),
      }));
    });

    it('carried amount is an exact 2dp value, not a drifted float', async () => {
      seedCarryForward({ target: 1000, entries: [0.1, 0.2, 300.3] }); // 300.6 paid -> 699.4 outstanding
      mockSupabaseInstance.mockNextRpcResponse({ data: { applied: true }, error: null });

      await runCycleLifecycle();

      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic');
      expect(rpcCall.params.p_amount).toBe(699.4);
    });

    it('fully-paid participant -> RPC never called', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ contributor_id: 'm1', base_amount: 100, status: 'confirmed', cycle_id: 'cycle-1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null });

      await runCycleLifecycle();

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toBeUndefined();
    });

    it('one participant failing the carry-forward RPC does not stop others or reopen the cycle', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: true, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { id: 'p1', workspace_member_id: 'm1', contributor_targets: [{ target_amount: 100, target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] },
          { id: 'p2', workspace_member_id: 'm2', contributor_targets: [{ target_amount: 50,  target_currency: 'USD', cycle_id: 'cycle-1', is_current: true }] },
        ],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // ledger: nobody paid anything
      mockSupabaseInstance.mockNextResponse({ data: { id: 'next-cycle-1', cycle_end: '2026-08-31' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: 'cross-currency carry-forward is not supported' } });
      mockSupabaseInstance.mockNextRpcResponse({ data: { applied: true, carried_amount: 50, new_target: { id: 't3', target_amount: 50 } }, error: null });

      await expect(runCycleLifecycle()).resolves.toBeUndefined();

      expect(mockSupabaseInstance.getRpcCalls().filter((c) => c.fnName === 'apply_cycle_carry_forward_atomic')).toHaveLength(2);
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ recipientIds: ['m2'] }));
      expect(notification.send).not.toHaveBeenCalledWith(expect.objectContaining({ recipientIds: ['m1'] }));
      // The cycle was NOT reopened for retry over one participant's failure
      // (that compensation path resets both status AND closed_at together).
      const reopen = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'open' && c.args[0]?.closed_at === null);
      expect(reopen).toBeUndefined();
    });

    it('REGRESSION: several overdue cycles are closed oldest-first, whatever order the query returns them', async () => {
      const mk = (id, end) => ({ id, container_id: `c-${id}`, cycle_end: end, containers: { workspace_id: 'w1', name: 'Pool', carry_forward_unpaid: false, created_by: 'a' } });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // nothing to open
      mockSupabaseInstance.mockNextResponse({ data: [mk('nov', '2026-06-30'), mk('sep', '2026-04-30'), mk('oct', '2026-05-31')], error: null });
      for (let i = 0; i < 3; i++) mockSupabaseInstance.mockNextResponse({ data: { id: 'claimed' }, error: null });

      await runCycleLifecycle();

      expect(queueAddMock.mock.calls.map((c) => c[1].container_id)).toEqual(['c-sep', 'c-oct', 'c-nov']);
    });

    it('re-enqueues generate-cycles for each closed cycle', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: 'cycle-1', container_id: 'c1', cycle_end: '2026-07-01', containers: { workspace_id: 'ws-1', carry_forward_unpaid: false, created_by: 'admin-1' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-1' }, error: null });

      await runCycleLifecycle();

      expect(queueAddMock).toHaveBeenCalledWith('generate-cycles', { container_id: 'c1', generate_months_ahead: 3 });
    });
  });

  describe('workspace timezone (RISK-004)', () => {
    it('does NOT open a cycle at UTC midnight when the workspace is still on the previous day (Los Angeles)', async () => {
      jest.setSystemTime(new Date('2026-08-01T01:00:00Z')); // 31 Jul 18:00 in Los Angeles, 1 Aug 02:00 in Lagos
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-la', cycle_start: '2026-08-01', containers: { workspaces: { timezone: 'America/Los_Angeles' } } }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // nothing to close

      await runCycleLifecycle();

      expect(logger.info).toHaveBeenCalledWith('Cycle lifecycle complete', { opened: 0, closed: 0 });
      expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update')).toHaveLength(0);
    });

    it('opens the same cycle for a Lagos workspace at the same instant', async () => {
      jest.setSystemTime(new Date('2026-08-01T01:00:00Z'));
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-lg', cycle_start: '2026-08-01', containers: { workspaces: { timezone: 'Africa/Lagos' } } }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'cycle-lg', container_id: 'c1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { workspace_id: 'ws-1', name: 'Rent' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await runCycleLifecycle();

      expect(logger.info).toHaveBeenCalledWith('Cycle lifecycle complete', { opened: 1, closed: 0 });
    });

    it('does not close a cycle on its last day: 31 Jul 23:30 UTC is already 1 Aug in Lagos but still 31 Jul in Los Angeles', async () => {
      jest.setSystemTime(new Date('2026-07-31T23:30:00Z'));
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // nothing to open
      mockSupabaseInstance.mockNextResponse({ data: [
        { id: 'cy-la', container_id: 'c-la', cycle_end: '2026-07-31', containers: { workspace_id: 'w1', name: 'LA', carry_forward_unpaid: false, created_by: 'a', workspaces: { timezone: 'America/Los_Angeles' } } },
      ], error: null });

      await runCycleLifecycle();

      expect(logger.info).toHaveBeenCalledWith('Cycle lifecycle complete', { opened: 0, closed: 0 });
    });
  });
});
