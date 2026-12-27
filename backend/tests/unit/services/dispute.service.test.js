// tests/unit/services/dispute.service.test.js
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
jest.mock('../../../src/services/audit.service');

const disputeService = require('../../../src/services/dispute.service');
const notification = require('../../../src/services/notification.service');
const audit = require('../../../src/services/audit.service');
const { NotFoundError, BusinessRuleError, ForbiddenError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const CONTAINER_ID = 'container-1';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: 'member-1' };

describe('services/dispute.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    notification.send.mockResolvedValue();
    audit.log.mockResolvedValue();
  });

  describe('getDispute', () => {
    it('non-admin, not the raiser -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', raised_by: 'someone-else' }, error: null });

      await expect(
        disputeService.getDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', isAdmin: false, callerId: 'caller-1' })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('non-admin, IS the raiser -> succeeds', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', raised_by: 'caller-1', ledger_entry_id: 'e1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor: { display_name: 'Bob' } }, error: null });

      const result = await disputeService.getDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', isAdmin: false, callerId: 'caller-1' });

      expect(result.dispute.id).toBe('d1');
    });

    it('dispute not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        disputeService.getDispute({ workspaceId: WORKSPACE_ID, disputeId: 'missing', isAdmin: true, callerId: 'admin-1' })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('.maybeSingle() + explicit 404 on the referenced entry lookup instead of a raw error (entry deleted after dispute raised)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', raised_by: 'admin-1', ledger_entry_id: 'gone' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // entry no longer exists

      const result = await disputeService.getDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', isAdmin: true, callerId: 'admin-1' });

      expect(result.entry).toBeNull();
    });
  });

  describe('raiseDispute', () => {
    it('ledger entry not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        disputeService.raiseDispute({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'missing', reason: 'bad', callerId: 'caller-1', isAdmin: false, actorDisplayName: 'Bob', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('non-admin disputing someone else\'s entry -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: 'someone-else', status: 'confirmed' }, error: null });

      await expect(
        disputeService.raiseDispute({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', reason: 'bad', callerId: 'caller-1', isAdmin: false, actorDisplayName: 'Bob', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('cannot dispute a pending entry (it would let an unconfirmed payment be "resolved" into a paid one)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: 'caller-1', status: 'pending' }, error: null });

      await expect(
        disputeService.raiseDispute({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', reason: 'bad reason', callerId: 'caller-1', isAdmin: false, actorDisplayName: 'Bob', actorCtx: ACTOR_CTX })
      ).rejects.toThrow(/Only confirmed payments can be disputed/);
      expect(mockSupabaseInstance.getRpcCalls()).toHaveLength(0);
    });

    it('cannot dispute an already-disputed entry', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: 'caller-1', status: 'disputed' }, error: null });

      await expect(
        disputeService.raiseDispute({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', reason: 'bad', callerId: 'caller-1', isAdmin: false, actorDisplayName: 'Bob', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('success: calls raise_dispute_atomic with correct params and notifies admins', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: 'caller-1', status: 'confirmed', original_amount: 50, original_currency: 'USD' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'dispute-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-1' }], error: null });

      const result = await disputeService.raiseDispute({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', reason: 'looks wrong',
        callerId: 'caller-1', isAdmin: false, actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      const rpcCall = mockSupabaseInstance.getRpcCalls()[0];
      expect(rpcCall.fnName).toBe('raise_dispute_atomic');
      expect(rpcCall.params).toEqual({
        p_workspace_id: WORKSPACE_ID, p_ledger_entry_id: 'e1', p_raised_by: 'caller-1', p_reason: 'looks wrong',
      });
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ recipientIds: ['admin-1'] }));
      expect(result.entry.status).toBe('disputed');
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'dispute.raised' }));
    });
  });

  describe('addDisputeNote — no route-level role restriction, service is the sole enforcement point', () => {
    it('a third, unrelated non-admin caller cannot add a note', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', raised_by: 'original-raiser', notes: [] }, error: null });

      await expect(
        disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'unrelated-member' })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('the original raiser can add a note, through the atomic append function', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', notes: [{ note: 'x' }] }, error: null });

      const result = await disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'caller-1' });

      expect(result.notes).toHaveLength(1);
      expect(mockSupabaseInstance.getRpcCalls()[0]).toMatchObject({
        fnName: 'add_dispute_note_atomic',
        params: { p_workspace_id: WORKSPACE_ID, p_dispute_id: 'd1', p_author_id: 'caller-1', p_note: 'x' },
      });
    });

    it('never writes the notes array from the application (that lost concurrent notes)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'admin-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', notes: [{ note: 'first' }, { note: 'second' }] }, error: null });

      await disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'second', isAdmin: true, callerId: 'admin-1' });

      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update')).toBeUndefined();
    });

    it.each([
      ['DISPUTE_NOT_OPEN', BusinessRuleError, /resolved/],
      ['NOTE_LIMIT_REACHED', BusinessRuleError, /at most 200 notes/],
      ['NOT_A_PARTICIPANT', ForbiddenError, /Access denied/],
      ['DISPUTE_NOT_FOUND', NotFoundError, /not found/],
    ])('maps the database error %s to a clear API error', async (code, type, message) => {
      mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: code } });
      const attempt = disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'caller-1' });
      await expect(attempt).rejects.toBeInstanceOf(type);
      mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: code } });
      await expect(disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'caller-1' }))
        .rejects.toThrow(message);
    });

    describe('before migration 009 is applied (function missing, PGRST202)', () => {
      const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      const add = () => disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'caller-1' });

      it('still saves the note, only onto an open dispute', async () => {
        mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
        mockSupabaseInstance.mockNextRpcResponse(missing);
        mockSupabaseInstance.mockNextResponse({ data: { status: 'open', notes: [{ note: 'earlier' }] }, error: null });
        mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', notes: [{ note: 'earlier' }, { note: 'x' }] }, error: null });

        await expect(add()).resolves.toMatchObject({ notes: [{ note: 'earlier' }, { note: 'x' }] });

        const update = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
        expect(update.args[0].notes.map((n) => n.note)).toEqual(['earlier', 'x']);
        expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'eq' && c.args[0] === 'status' && c.args[1] === 'open')).toBe(true);
      });

      it('still refuses a resolved dispute', async () => {
        mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
        mockSupabaseInstance.mockNextRpcResponse(missing);
        mockSupabaseInstance.mockNextResponse({ data: { status: 'resolved', notes: [] }, error: null });
        await expect(add()).rejects.toThrow(/resolved/);
        expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update')).toBeUndefined();
      });
    });

    it('an unexpected database error is not disguised as a business error', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: 'connection reset' } });
      await expect(disputeService.addDisputeNote({ workspaceId: WORKSPACE_ID, disputeId: 'd1', note: 'x', isAdmin: false, callerId: 'caller-1' }))
        .rejects.toThrow('connection reset');
    });
  });

  describe('note presentation', () => {
    const AUTHOR = '11111111-1111-4111-8111-111111111111';
    const GONE = '22222222-2222-4222-8222-222222222222';

    it('names authors, derives stable ids for legacy notes and never invents a name', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', raised_by: AUTHOR, ledger_entry_id: 'e1', notes: [
        { author_id: AUTHOR, note: 'legacy', added_at: '2025-01-01T00:00:00.000Z' },
        { id: 'n-2', author_id: GONE, note: 'new', added_at: '2026-01-01T00:00:00.000Z' },
      ] }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: AUTHOR, display_name: 'Ada' }], error: null });

      const { dispute } = await disputeService.getDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', isAdmin: true, callerId: 'x' });

      expect(dispute.notes).toEqual([
        { id: 'd1:0', author_id: AUTHOR, member_name: 'Ada', note: 'legacy', added_at: '2025-01-01T00:00:00.000Z', created_at: '2025-01-01T00:00:00.000Z' },
        { id: 'n-2', author_id: GONE, member_name: 'Former member', note: 'new', added_at: '2026-01-01T00:00:00.000Z', created_at: '2026-01-01T00:00:00.000Z' },
      ]);
    });
  });

  describe('listDisputes', () => {
    it('replaces note bodies with a count', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'd1', notes: [{}, {}], ledger_entries: { original_amount: 5 }, raised_by_member: { display_name: 'A' } }], error: null, count: 1 });
      const { disputes } = await disputeService.listDisputes({ workspaceId: WORKSPACE_ID, perPage: 20, offset: 0 });
      expect(disputes[0]).toMatchObject({ note_count: 2, original_amount: 5, raised_by_name: 'A' });
      expect(disputes[0].notes).toBeUndefined();
    });

    it('a page past the end (PostgREST 416) is an empty page with the real total, not a 500', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: 'PGRST103', message: 'range not satisfiable' }, count: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 3 });
      await expect(disputeService.listDisputes({ workspaceId: WORKSPACE_ID, perPage: 20, offset: 200 }))
        .resolves.toEqual({ disputes: [], count: 3 });
    });

    it('any other query error still surfaces', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: '42P01', message: 'relation missing' } });
      await expect(disputeService.listDisputes({ workspaceId: WORKSPACE_ID, perPage: 20, offset: 0 })).rejects.toThrow('relation missing');
    });
  });

  describe('resolveDispute', () => {
    it('dispute not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'missing', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('already-resolved dispute -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', status: 'resolved' }, error: null });

      await expect(
        disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('success: calls resolve_dispute_with_outcome_atomic and notifies the original raiser', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: 'd1', status: 'open', raised_by: 'caller-1', ledger_entries: { container_id: CONTAINER_ID, containers: { name: 'Party' } } },
        error: null,
      });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', status: 'resolved' }, error: null });

      const result = await disputeService.resolveDispute({
        workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX,
      });

      expect(result.status).toBe('resolved');
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'dispute_resolved', recipientIds: ['caller-1'], variables: { container: 'Party', outcome: 'the payment stands' },
      }));
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'dispute.resolved' }));
    });

    it('records the outcome and reversal id in the audit entry, and keeps the reversal id out of the payload', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', status: 'open', raised_by: 'caller-1', ledger_entry_id: 'e1', ledger_entries: { container_id: CONTAINER_ID, containers: { name: 'Party' } } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', status: 'resolved', reversal_entry_id: 'rev-1' }, error: null });

      const result = await disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'nothing came in', outcome: 'payment_invalid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      expect(result).not.toHaveProperty('reversal_entry_id');
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'dispute.resolved',
        metadata: expect.objectContaining({ outcome: 'Payment ruled invalid', ledger_entry_id: 'e1', container_id: CONTAINER_ID, reversal_entry_id: 'rev-1' }),
      }));
    });

    it.each([
      ['DISPUTE_NOT_OPEN', BusinessRuleError],
      ['RESOLVER_NOT_ADMIN', ForbiddenError],
    ])('database error %s: no notification, no audit entry', async (code, type) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', status: 'open', raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: code } });
      await expect(disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'm', actorCtx: ACTOR_CTX }))
        .rejects.toBeInstanceOf(type);
      expect(notification.send).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('a failed notification does not turn a committed resolution into an error', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', status: 'open', raised_by: 'caller-1' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', status: 'resolved' }, error: null });
      notification.send.mockRejectedValueOnce(new Error('provider down'));

      await expect(disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'm', actorCtx: ACTOR_CTX }))
        .resolves.toMatchObject({ status: 'resolved' });
      expect(audit.log).toHaveBeenCalled();
    });

    it('passes the outcome to the atomic function (payment_invalid writes a reversal in the DB)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'd1', status: 'open', raised_by: 'caller-1', ledger_entries: null }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1', status: 'resolved', outcome: 'payment_invalid' }, error: null });

      await disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'nothing came in', outcome: 'payment_invalid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      const rpc = mockSupabaseInstance.getRpcCalls()[0];
      expect(rpc.fnName).toBe('resolve_dispute_with_outcome_atomic');
      expect(rpc.params.p_outcome).toBe('payment_invalid');
    });

    it('falls back to "a container" when the container name cannot be resolved', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: 'd1', status: 'open', raised_by: 'caller-1', ledger_entries: null },
        error: null,
      });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'd1' }, error: null });

      await disputeService.resolveDispute({ workspaceId: WORKSPACE_ID, disputeId: 'd1', resolutionNote: 'fixed', outcome: 'payment_valid', resolvedByMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ variables: { container: 'a container', outcome: 'the payment stands' } }));
    });
  });
});
