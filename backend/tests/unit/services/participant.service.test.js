// tests/unit/services/participant.service.test.js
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
jest.mock('../../../src/services/audit.service');

const participantService = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const { NotFoundError, BusinessRuleError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const CONTAINER_ID = 'container-1';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: 'admin-1' };

describe('services/participant.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    audit.log.mockResolvedValue();
  });

  describe('addParticipants — target auto-creation matrix (4 combinations)', () => {
    it('container not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        participantService.addParticipants({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, participants: [{ workspace_member_id: 'm1' }], actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('cannot add participants to a non-active container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: true, enable_tasks: false, status: 'completed' }, error: null });

      await expect(
        participantService.addParticipants({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, participants: [{ workspace_member_id: 'm1' }], actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('enable_money=true + target.amount>0 -> creates a contributor_target row', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: true, enable_tasks: false, status: 'active' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm1' }], error: null }); // valid members
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1' }], error: null }); // upsert
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // contributor_targets insert

      await participantService.addParticipants({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        participants: [{ workspace_member_id: 'm1', target: { amount: 100, currency: 'USD' } }],
        actorMemberId: 'admin-1', actorCtx: ACTOR_CTX, baseCurrency: 'USD',
      });

      const targetInsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'from' && c.args[0] === 'contributor_targets');
      expect(targetInsert).toBeDefined();
    });

    it('enable_money=false -> does NOT create a target even if target.amount>0 is provided', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: false, enable_tasks: false, status: 'active' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1' }], error: null });

      await participantService.addParticipants({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        participants: [{ workspace_member_id: 'm1', target: { amount: 100, currency: 'USD' } }],
        actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      const targetInsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'from' && c.args[0] === 'contributor_targets');
      expect(targetInsert).toBeUndefined();
    });

    it('enable_money=true but no target provided -> no target created', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: true, enable_tasks: false, status: 'active' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1' }], error: null });

      await participantService.addParticipants({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        participants: [{ workspace_member_id: 'm1' }],
        actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      const targetInsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'from' && c.args[0] === 'contributor_targets');
      expect(targetInsert).toBeUndefined();
    });

    it('enable_money=true + target.amount=0 -> no target created (not > 0)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: true, enable_tasks: false, status: 'active' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm1' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'm1' }], error: null });

      await participantService.addParticipants({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        participants: [{ workspace_member_id: 'm1', target: { amount: 0, currency: 'USD' } }],
        actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      const targetInsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'from' && c.args[0] === 'contributor_targets');
      expect(targetInsert).toBeUndefined();
    });

    it('invalid member IDs are silently skipped, valid ones added', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: false, enable_tasks: false, status: 'active' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'valid-1' }], error: null }); // only valid-1 is a real member

      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1', workspace_member_id: 'valid-1' }], error: null });

      const result = await participantService.addParticipants({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        participants: [{ workspace_member_id: 'valid-1' }, { workspace_member_id: 'invalid-1' }],
        actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      expect(result.skipped_invalid_member).toBe(1);
      expect(result.added).toHaveLength(1);
    });
  });

  describe('updateParticipant — money_enabled guard mirrors container-level guard', () => {
    it('rejects disabling money tracking when confirmed entries exist', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 });

      await expect(
        participantService.updateParticipant({ containerId: CONTAINER_ID, participantId: 'p1', data: { money_enabled: false } })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('allows disabling money tracking with no confirmed entries', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1', money_enabled: false }, error: null });

      await expect(
        participantService.updateParticipant({ containerId: CONTAINER_ID, participantId: 'p1', data: { money_enabled: false } })
      ).resolves.toEqual({ id: 'p1', money_enabled: false });
    });

    it('participant not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        participantService.updateParticipant({ containerId: CONTAINER_ID, participantId: 'missing', data: { role: 'x' } })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('removeParticipant — money guard (EP-12a)', () => {
    it('returns NotFoundError for a participant that is not in this container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        participantService.removeParticipant({ containerId: CONTAINER_ID, participantId: 'foreign' })
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'delete')).toBe(false);
    });

    it('blocks removal while pending, proof_uploaded or disputed money exists, not only confirmed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1', workspace_member_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 });

      await expect(
        participantService.removeParticipant({ containerId: CONTAINER_ID, participantId: 'p1' })
      ).rejects.toThrow(/pending or disputed/);

      const inCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'in' && c.args[0] === 'status');
      expect(inCall.args[1]).toEqual(expect.arrayContaining(['confirmed', 'resolved', 'pending', 'proof_uploaded', 'disputed']));
      expect(inCall.args[1]).not.toContain('reversed');
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'delete')).toBe(false);
    });

    it('removes a participant whose only entries are reversed (rejected), scoped to the container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1', workspace_member_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await participantService.removeParticipant({ containerId: CONTAINER_ID, participantId: 'p1' });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'delete')).toBe(true);
    });

    it('rejects removing a participant with confirmed ledger entries', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1', workspace_member_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 });

      await expect(
        participantService.removeParticipant({ containerId: CONTAINER_ID, participantId: 'p1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });
  });

  describe('setTarget — atomic RPC boundary', () => {
    it('rejects when container does not have money tracking enabled', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1', containers: { enable_money: false } }, error: null });

      await expect(
        participantService.setTarget({ workspaceId: WORKSPACE_ID, baseCurrency: 'USD', containerId: CONTAINER_ID, participantId: 'p1', amount: 50, currency: 'USD', actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('rejects a target in a currency other than the workspace currency (no conversion)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1', containers: { enable_money: true } }, error: null });

      await expect(
        participantService.setTarget({ workspaceId: WORKSPACE_ID, baseCurrency: 'NGN', containerId: CONTAINER_ID, participantId: 'p1', amount: 50, currency: 'USD', actorMemberId: 'admin-1' })
      ).rejects.toThrow(/records all amounts in NGN/);
      expect(mockSupabaseInstance.getRpcCalls()).toHaveLength(0);
    });

    it('uses the workspace currency when the client sends none', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1', containers: { enable_money: true } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { new_target: {}, previous_target: null }, error: null });

      await participantService.setTarget({ workspaceId: WORKSPACE_ID, baseCurrency: 'NGN', containerId: CONTAINER_ID, participantId: 'p1', amount: 50, actorMemberId: 'admin-1' });
      expect(mockSupabaseInstance.getRpcCalls()[0].params.p_target_currency).toBe('NGN');
    });

    it('calls set_contributor_target_atomic with correct params and returns new/previous target', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { workspace_member_id: 'm1', containers: { enable_money: true } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { new_target: { amount: 100 }, previous_target: { amount: 50 } }, error: null });

      const result = await participantService.setTarget({ workspaceId: WORKSPACE_ID, baseCurrency: 'USD', containerId: CONTAINER_ID, participantId: 'p1', amount: 100, currency: 'USD', due_date: '2026-01-01', actorMemberId: 'admin-1' });

      const rpcCall = mockSupabaseInstance.getRpcCalls()[0];
      expect(rpcCall.fnName).toBe('set_contributor_target_atomic');
      expect(rpcCall.params).toEqual({
        p_container_participant_id: 'p1', p_container_id: CONTAINER_ID, p_workspace_member_id: 'm1',
        p_target_amount: 100, p_target_currency: 'USD', p_due_date: '2026-01-01', p_set_by: 'admin-1',
      });
      expect(result).toEqual({ target: { amount: 100 }, previous_target: { amount: 50 } });
    });
  });

  describe('getCycleTargets — all 4 cycle-target status states', () => {
    const participantRow = { workspace_member_id: 'm1', workspace_members: { display_name: 'Bob' } };

    it('skipped: no target for the cycle', async () => {
      mockSupabaseInstance.mockNextResponse({ data: participantRow, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c1', cycle_number: 1, status: 'open' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no cycle targets
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no ledger

      const result = await participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'p1' });
      expect(result.cycle_targets[0].status).toBe('skipped');
    });

    it('REGRESSION (float drift): cycle paid in installments (0.70 + 0.10 vs 0.80) is \'paid\', not \'partial\'', async () => {
      mockSupabaseInstance.mockNextResponse({ data: participantRow, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c1', cycle_number: 1, status: 'open' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 't1', cycle_id: 'c1', target_amount: 0.8 }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ cycle_id: 'c1', base_amount: 0.7 }, { cycle_id: 'c1', base_amount: 0.1 }], error: null });

      const result = await participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'p1' });

      expect(result.cycle_targets[0].status).toBe('paid');
      expect(result.cycle_targets[0].confirmed_paid_base).toBe(0.8);
    });

    it('paid: confirmed >= target', async () => {
      mockSupabaseInstance.mockNextResponse({ data: participantRow, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c1', cycle_number: 1, status: 'open' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 't1', cycle_id: 'c1', target_amount: 100 }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ cycle_id: 'c1', base_amount: 100 }], error: null });

      const result = await participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'p1' });
      expect(result.cycle_targets[0].status).toBe('paid');
    });

    it('partial: 0 < confirmed < target', async () => {
      mockSupabaseInstance.mockNextResponse({ data: participantRow, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c1', cycle_number: 1, status: 'open' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 't1', cycle_id: 'c1', target_amount: 100 }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ cycle_id: 'c1', base_amount: 30 }], error: null });

      const result = await participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'p1' });
      expect(result.cycle_targets[0].status).toBe('partial');
    });

    it('overdue: confirmed=0, cycle is closed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: participantRow, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c1', cycle_number: 1, status: 'closed' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 't1', cycle_id: 'c1', target_amount: 100 }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'p1' });
      expect(result.cycle_targets[0].status).toBe('overdue');
    });

    it('participant not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        participantService.getCycleTargets({ containerId: CONTAINER_ID, participantId: 'missing' })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  // EP-13: addParticipants read the container WITHOUT recurrence_cadence, so the check that
  // decides whether to back-fill per-cycle targets was always false for pools.
  describe('addParticipants — recurring pools get per-cycle targets (EP-13)', () => {
    it('selects recurrence_cadence on the container query', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { enable_money: true, enable_tasks: false, status: 'active', recurrence_cadence: 'monthly' }, error: null });
      await participantService.addParticipants({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, participants: [], actorMemberId: 'admin-1', actorCtx: ACTOR_CTX }).catch(() => {});

      const select = mockSupabaseInstance.getCalls().find((c) => c.method === 'select' && typeof c.args[0] === 'string' && c.args[0].includes('enable_money'));
      expect(select.args[0]).toContain('recurrence_cadence');
    });
  });

  describe('overrideCycle', () => {
    it('cycle not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'missing', data: { override_type: 'pause_pool' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('cannot override a closed cycle', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'closed', cycle_start: '2026-01-01' }, error: null });

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'pause_pool' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('skip_member override requires member_id', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'open', cycle_start: '2026-01-01' }, error: null });

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'skip_member' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toThrow('member_id required for skip_member override');
    });

    it('adjust_target override requires new_target', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'open', cycle_start: '2026-01-01' }, error: null });

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'adjust_target', member_id: 'm1' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toThrow('new_target required for adjust_target override');
    });

    it('pause_pool is applied through the atomic RPC (which skips the cycle in the same transaction)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'open', cycle_start: '2026-01-01' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { override: { id: 'override-1' } }, error: null });

      const out = await participantService.overrideCycle({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1',
        data: { override_type: 'pause_pool' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      const rpc = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_override_atomic');
      expect(rpc.params).toMatchObject({ p_container_id: CONTAINER_ID, p_cycle_id: 'c1', p_override_type: 'pause_pool', p_member_id: null });
      expect(out).toEqual({ id: 'override-1' });
    });

    // EP-05 / EP-06 regression: the override must change the real cycle target, which only
    // happens inside the RPC. Writing just a pool_cycle_overrides row (the old behaviour)
    // is exactly the bug.
    it.each([
      ['skip_member',   { member_id: 'm1' },                  null],
      ['adjust_target', { member_id: 'm1', new_target: 25 },  25],
    ])('%s calls apply_cycle_override_atomic and never inserts the override row itself', async (type, extra, target) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'upcoming', cycle_start: '2026-01-01' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1' }, error: null }); // member is a participant
      mockSupabaseInstance.mockNextRpcResponse({ data: { override: { id: 'override-1' } }, error: null });

      await participantService.overrideCycle({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1',
        data: { override_type: type, ...extra }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      const rpc = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_override_atomic');
      expect(rpc.params).toMatchObject({ p_override_type: type, p_member_id: 'm1', p_new_target: target });
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'insert')).toBeUndefined();
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update')).toBeUndefined();
    });

    it.each([
      ['KT404', 'Participant not found in this container', 404],
      ['KT409', 'This member already has payments recorded for this cycle.', 409],
      ['KT422', 'new_target must be greater than zero', 422],
    ])('maps database error %s to a client error', async (code, message, statusCode) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c1', status: 'upcoming', cycle_start: '2026-01-01' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { code, message } });

      await expect(
        participantService.overrideCycle({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1',
          data: { override_type: 'skip_member', member_id: 'm1' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
        })
      ).rejects.toMatchObject({ statusCode, message });
    });
  });

  // ── Tenancy regressions (audit EP-01, EP-02, EP-03) ───────────────────────
  describe('addParticipantsFromGroup — workspace scoping (EP-01)', () => {
    const activeContainer = { id: CONTAINER_ID, workspace_id: WORKSPACE_ID, status: 'active', enable_money: true };

    it('rejects a group that belongs to another workspace with NotFoundError and imports nobody', async () => {
      mockSupabaseInstance.mockNextResponse({ data: activeContainer, error: null }); // container
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });            // group lookup scoped to workspace -> no row

      await expect(
        participantService.addParticipantsFromGroup({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, groupId: 'foreign-group', actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(NotFoundError);

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'upsert')).toBe(false);
      // the group lookup MUST be filtered by the caller's workspace
      expect(calls.some((c) => c.method === 'eq' && c.args[0] === 'workspace_id' && c.args[1] === WORKSPACE_ID)).toBe(true);
    });

    it('refuses to import into a completed or archived container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { ...activeContainer, status: 'archived' }, error: null });

      await expect(
        participantService.addParticipantsFromGroup({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, groupId: 'g1', actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('only imports members that are live members of this workspace (defence in depth)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: activeContainer, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'g1' }, error: null });                 // group is ours
      mockSupabaseInstance.mockNextResponse({ data: [{ workspace_member_id: 'mine' }, { workspace_member_id: 'foreign-member' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'mine' }], error: null });             // workspace membership check
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'p1' }], error: null });               // upsert

      const result = await participantService.addParticipantsFromGroup({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, groupId: 'g1', actorMemberId: 'admin-1' });

      const upsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert');
      expect(upsert.args[0].map((r) => r.workspace_member_id)).toEqual(['mine']);
      expect(result).toEqual({ added: 1, skipped: 0 });
    });
  });

  describe('getTargetHistory — container scoping (EP-02)', () => {
    it('returns NotFoundError for a participant that is not in this container and reads no history', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // participant lookup scoped by container -> no row

      await expect(
        participantService.getTargetHistory({ containerId: CONTAINER_ID, participantId: 'participant-of-other-workspace' })
      ).rejects.toBeInstanceOf(NotFoundError);

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'eq' && c.args[0] === 'container_id' && c.args[1] === CONTAINER_ID)).toBe(true);
      expect(calls.filter((c) => c.method === 'select' && String(c.args[0]).includes('set_by_member')).length).toBe(0);
    });

    it('returns the history for a participant of this container, scoped by container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 't1', target_amount: 100, set_by_member: { display_name: 'Ada' } }], error: null });

      const history = await participantService.getTargetHistory({ containerId: CONTAINER_ID, participantId: 'p1' });

      expect(history).toEqual([{ id: 't1', target_amount: 100, set_by_name: 'Ada', set_by_member: undefined }]);
    });
  });

  describe('overrideCycle — member scoping (EP-03)', () => {
    const openCycle = { id: 'c1', status: 'open', cycle_start: '2026-01-01' };

    it('rejects a skip_member override for a member who is not a participant of this container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: openCycle, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // no participant row for that member in this container

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'skip_member', member_id: 'foreign-member' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'insert')).toBe(false);
    });

    it('adjust_target now requires member_id (an override with no member could never apply)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: openCycle, error: null });

      await expect(
        participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'adjust_target', new_target: 50 }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toThrow('member_id required for adjust_target override');
    });

    it('pause_pool ignores any member_id sent with it', async () => {
      mockSupabaseInstance.mockNextResponse({ data: openCycle, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { override: { id: 'o1' } }, error: null });

      await participantService.overrideCycle({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, cycleId: 'c1', data: { override_type: 'pause_pool', member_id: 'foreign-member' }, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      const rpc = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'apply_cycle_override_atomic');
      expect(rpc.params.p_member_id).toBeNull();
    });
  });
});
