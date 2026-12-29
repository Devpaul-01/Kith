// tests/unit/services/member.service.test.js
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
jest.mock('../../../src/services/membership-cache.service');
jest.mock('../../../src/services/engagement.service');

const memberService = require('../../../src/services/member.service');
const notification = require('../../../src/services/notification.service');
const audit = require('../../../src/services/audit.service');
const membershipCache = require('../../../src/services/membership-cache.service');
const engagement = require('../../../src/services/engagement.service');
const { NotFoundError, BusinessRuleError, ForbiddenError, ConflictError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const MEMBER_ID = 'member-1';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: 'admin-1' };

// update_member_with_history answers { status, member }.
const rpcOk = (member) => ({ data: { status: 'ok', member }, error: null });

describe('services/member.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    notification.send.mockResolvedValue();
    audit.log.mockResolvedValue();
    membershipCache.invalidateMembership.mockResolvedValue();
    engagement.computeEngagement.mockResolvedValue([]);
  });

  describe('listMembers', () => {
    it('non-admin caller has admin_notes/last_active_at/contribution_streak_months stripped', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: MEMBER_ID, display_name: 'Bob', admin_notes: 'secret', last_active_at: '2026-01-01', contribution_streak_months: 5, users: { email: 'a@b.com' } }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ role: 'member', is_active: true, is_proxy: false, deleted_at: null }], error: null });

      const result = await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: false, search: null, filterRole: undefined, filterProxy: undefined, sortQuery: {} });

      expect(result.members[0]).not.toHaveProperty('admin_notes');
      expect(result.members[0]).not.toHaveProperty('last_active_at');
      expect(result.members[0]).not.toHaveProperty('contribution_streak_months');
    });

    it('non-admin list shows OTHER members as name/role only, but their own row in full', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [
          { id: 'me', display_name: 'Me', role: 'member', date_of_birth: '1990-01-01', users: { email: 'me@x.com' } },
          { id: 'other', display_name: 'Other', role: 'member', date_of_birth: '1991-02-02', users: { email: 'o@x.com', country_of_residence: 'NG' } },
        ],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ role: 'member', is_active: true, is_proxy: false, deleted_at: null }], error: null });

      const result = await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: false, viewerMemberId: 'me', search: null, filterRole: undefined, filterProxy: undefined, sortQuery: {} });

      expect(result.members[0].email).toBe('me@x.com');
      expect(result.members[1]).toEqual({ id: 'other', display_name: 'Other', role: 'member' });
    });

    it('admin caller retains all fields', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [{ id: MEMBER_ID, display_name: 'Bob', admin_notes: 'secret', users: {} }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: true, search: null, filterRole: undefined, filterProxy: undefined, sortQuery: {} });

      expect(result.members[0]).toHaveProperty('admin_notes', 'secret');
    });

    it('filterProxy: "true" (string) matches; anything else evaluates false (current documented behavior)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: true, search: null, filterRole: undefined, filterProxy: 'true', sortQuery: {} });

      const proxyEqCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'is_proxy');
      expect(proxyEqCall.args[1]).toBe(true);
    });

    it('search term is escaped via containsPattern before the ILIKE query', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: true, search: '50%_x', filterRole: undefined, filterProxy: undefined, sortQuery: {} });

      const ilikeCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'ilike');
      expect(ilikeCall.args[1]).toBe('%50\\%\\_x%');
    });

    it('computes meta counts correctly, excluding soft-deleted rows', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { role: 'admin', is_active: true, is_proxy: false, deleted_at: null },
          { role: 'member', is_active: true, is_proxy: true, deleted_at: null },
          { role: 'admin', is_active: false, is_proxy: false, deleted_at: '2026-01-01' }, // soft-deleted, excluded
        ],
        error: null,
      });

      const result = await memberService.listMembers({ workspaceId: WORKSPACE_ID, isAdmin: true, search: null, filterRole: undefined, filterProxy: undefined, sortQuery: {} });

      expect(result.meta).toEqual({ total: 3, admins_count: 1, proxy_count: 1, active_count: 2 });
    });
  });

  describe('createMember', () => {
    it('rejects proxy_managed_by pointing to a non-admin/inactive member', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // adminCheck fails

      await expect(
        memberService.createMember({
          workspaceId: WORKSPACE_ID,
          data: { display_name: 'Grandma', is_proxy: true, proxy_managed_by: 'not-an-admin', role: 'member', relationship_category: 'blood' },
          actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('success: creates member and writes audit log', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'admin-1' }, error: null }); // adminCheck passes
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Grandma', is_proxy: true }, error: null });

      const result = await memberService.createMember({
        workspaceId: WORKSPACE_ID,
        data: { display_name: 'Grandma', is_proxy: true, proxy_managed_by: 'admin-1', role: 'member', relationship_category: 'blood' },
        actorCtx: ACTOR_CTX,
      });

      expect(result.id).toBe(MEMBER_ID);
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'member.created' }));
    });
  });

  describe('getMember', () => {
    it('non-admin caller has admin_notes stripped', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, admin_notes: 'secret', users: {} }, error: null });

      const result = await memberService.getMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, isAdmin: false });

      expect(result).not.toHaveProperty('admin_notes');
    });

    it('a non-admin looking at ANOTHER member sees only name/role/status — no email, DOB, country, timezone, bio (SEC-004)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Bob', role: 'member', date_of_birth: '1990-01-01', users: { email: 'bob@x.com', country_of_residence: 'NG', timezone: 'Africa/Lagos', bio: 'hi' } }, error: null });

      const result = await memberService.getMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, isAdmin: false, viewerMemberId: 'someone-else' });

      expect(result).toEqual({ id: MEMBER_ID, display_name: 'Bob', role: 'member' });
    });

    it('a member looking at THEMSELVES still sees their own profile fields', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Bob', admin_notes: 'secret', date_of_birth: '1990-01-01', users: { email: 'bob@x.com' } }, error: null });

      const result = await memberService.getMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, isAdmin: false, viewerMemberId: MEMBER_ID });

      expect(result.email).toBe('bob@x.com');
      expect(result.date_of_birth).toBe('1990-01-01');
      expect(result).not.toHaveProperty('admin_notes');
    });

    it('member not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(memberService.getMember({ workspaceId: WORKSPACE_ID, memberId: 'missing', isAdmin: true })).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('updateMember — field-level authorization + last-admin guard + optimistic lock', () => {
    it('non-admin attempting to set an admin-only field -> ForbiddenError naming the field, before any DB call', async () => {
      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'admin' }, isAdmin: false, actorMemberId: 'caller-1' })
      ).rejects.toThrow("Field 'role' can only be edited by admins");

      expect(mockSupabaseInstance.getCalls().length).toBe(0);
    });

    it('member not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: 'missing', data: { display_name: 'X' }, isAdmin: false, actorMemberId: 'caller-1' })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('optimistic lock: mismatched version -> ConflictError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, updated_at: '2026-01-01T00:00:00Z', users: {} }, error: null });

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { version: 'stale-version', display_name: 'X' }, isAdmin: false, actorMemberId: 'caller-1' })
      ).rejects.toBeInstanceOf(ConflictError);
    });

    it('demoting the last admin -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', updated_at: 'x', users: {} }, error: null });
      // assertNotLastActiveAdmin's query excludes the target member
      // (.neq('id', memberId)) and counts OTHER active admins — with no
      // other admin, that query returns an empty list.
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no OTHER active admins

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'member' }, isAdmin: true, actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('demoting an admin when other admins exist -> succeeds', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', updated_at: 'x', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-2' }], error: null }); // 1 other active admin
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, role: 'member' }));

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'member' }, isAdmin: true, actorMemberId: 'admin-1' })
      ).resolves.toEqual({ id: MEMBER_ID, role: 'member' });
    });

    it('deactivating the last active admin -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', is_active: true, updated_at: 'x', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no OTHER active admins

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { is_active: false }, isAdmin: true, actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('deactivating an admin when other active admins exist -> succeeds', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', is_active: true, updated_at: 'x', users: { id: 'user-1' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-2' }], error: null }); // 1 other active admin
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, is_active: false }));

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { is_active: false }, isAdmin: true, actorMemberId: 'admin-1' })
      ).resolves.toEqual({ id: MEMBER_ID, is_active: false });
    });

    it('deactivating a non-admin member -> no last-admin check run, succeeds', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', is_active: true, updated_at: 'x', users: { id: 'user-1' } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, is_active: false }));

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { is_active: false }, isAdmin: true, actorMemberId: 'admin-1' })
      ).resolves.toEqual({ id: MEMBER_ID, is_active: false });
    });

    it('proxy_managed_by must reference an active admin', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', updated_at: 'x', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // adminCheck fails

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { proxy_managed_by: 'not-admin' }, isAdmin: true, actorMemberId: 'admin-1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('empty diff -> returns current row, no update call', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, updated_at: 'x', users: {} }, error: null });

      const result = await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: {}, isAdmin: false, actorMemberId: 'caller-1' });

      expect(result.id).toBe(MEMBER_ID);
      expect(mockSupabaseInstance.getRpcCalls()).toHaveLength(0);
    });

    it('auth-relevant field change -> invalidateMembership called', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', is_active: true, updated_at: 'x', users: { id: 'user-1' } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, is_active: false }));

      await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { is_active: false }, isAdmin: true, actorMemberId: 'admin-1' });

      expect(membershipCache.invalidateMembership).toHaveBeenCalledWith(WORKSPACE_ID, 'user-1');
    });

    it('non-auth-relevant field change -> invalidateMembership NOT called', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Old', updated_at: 'x', users: { id: 'user-1' } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, display_name: 'New' }));

      await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { display_name: 'New' }, isAdmin: false, actorMemberId: 'caller-1' });

      expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
    });

    it('writes the change and its history in one RPC, sending only what changed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Old', date_of_birth: null, updated_at: 'v1', users: {} }, error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk({ id: MEMBER_ID, display_name: 'New' }));

      await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { display_name: 'New', date_of_birth: null, version: 'v1' }, isAdmin: false, actorMemberId: 'caller-1' });

      expect(mockSupabaseInstance.getRpcCalls()).toEqual([{
        fnName: 'update_member_with_history',
        params: {
          p_workspace_id: WORKSPACE_ID, p_member_id: MEMBER_ID, p_actor_member_id: 'caller-1',
          p_change_source: 'member', p_updates: { display_name: 'New' }, p_expected_updated_at: 'v1',
        },
      }]);
      expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update' || c.method === 'insert')).toHaveLength(0);
    });

    it.each([
      ['a failed history insert (transaction rolled back)', { data: null, error: { code: '23503', message: 'fk' } }, Error],
      ['a version that changed while we were writing', { data: { status: 'conflict' }, error: null }, ConflictError],
      ['a member removed while we were writing', { data: { status: 'not_found' }, error: null }, NotFoundError],
      ['the database refusing to lose the last admin', { data: null, error: { code: 'KTH01', message: 'x' } }, BusinessRuleError],
    ])('%s is reported as a failure', async (_label, response, errorType) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, display_name: 'Old', updated_at: 'x', users: { id: 'user-1' } }, error: null });
      mockSupabaseInstance.mockNextRpcResponse(response);

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { display_name: 'New' }, isAdmin: false, actorMemberId: 'caller-1' })
      ).rejects.toBeInstanceOf(errorType);
      expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
    });

    it('a proxy cannot be made an admin', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', is_proxy: true, user_id: null, updated_at: 'x', users: null }, error: null });

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'admin' }, isAdmin: true, actorMemberId: 'admin-1' })
      ).rejects.toThrow('A proxy member has no login');
      expect(mockSupabaseInstance.getRpcCalls()).toHaveLength(0);
    });

    it('the last-admin count only includes admins who can sign in', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', is_active: true, user_id: 'user-1', updated_at: 'x', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'member' }, isAdmin: true, actorMemberId: 'admin-1' })
      ).rejects.toThrow('Cannot demote the last active admin');
      expect(mockSupabaseInstance.getCalls()).toContainEqual({ method: 'not', args: ['user_id', 'is', null] });
    });
  });

  describe('deleteMember', () => {
    it('last-admin self-removal -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'admin', is_active: true, users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no OTHER active admins

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: MEMBER_ID, force: 'false', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('removing a different admin when no other active admin exists -> BusinessRuleError', async () => {
      // Previously only self-removal was guarded; an admin removing a
      // DIFFERENT admin was never checked against the last-admin
      // invariant at all. Covers that the guard now applies regardless
      // of who is acting on whom.
      mockSupabaseInstance.mockNextResponse({ data: { id: 'other-admin', role: 'admin', is_active: true, users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no OTHER active admins besides the target

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: 'other-admin', callerMemberId: MEMBER_ID, force: 'false', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('confirmed entries + force=true -> rejected', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 2 });

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: 'admin-1', force: 'true', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('no confirmed entries + force=true -> hard delete', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null }); // delete returns the row

      await memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: 'admin-1', force: 'true', workspaceName: 'X', actorCtx: ACTOR_CTX });

      const deleteCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'delete');
      expect(deleteCall).toBeDefined();
      expect(notification.send).not.toHaveBeenCalled(); // hard-deleted members get no notification
    });

    it('confirmed entries, no force -> soft delete, member_removed notification sent', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 5 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null }); // soft-delete returns the row

      await memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: 'admin-1', force: 'false', workspaceName: 'X', actorCtx: ACTOR_CTX });

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'member_removed' }));
    });

    it('notification send failure does not fail the delete (200 even when mock rejects)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', users: {} }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null }); // soft-delete returns the row
      notification.send.mockRejectedValueOnce(new Error('notif service down'));

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: 'admin-1', force: 'false', actorCtx: ACTOR_CTX })
      ).resolves.toBeUndefined();
    });

    it.each([
      ['a linked record blocks the hard delete', 'true', { data: null, error: { code: '23503', message: 'fk' } }, ConflictError],
      ['the database refuses to remove the last admin', 'false', { data: null, error: { code: 'KTH01', message: 'x' } }, BusinessRuleError],
      ['the write fails', 'false', { data: null, error: { code: '08006', message: 'down' } }, Error],
      ['no row was written', 'false', { data: null, error: null }, NotFoundError],
    ])('%s -> error, and nothing is audited or notified', async (_label, force, response, errorType) => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID, role: 'member', users: { id: 'user-2' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse(response);

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, force, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(errorType);
      expect(audit.log).not.toHaveBeenCalled();
      expect(notification.send).not.toHaveBeenCalled();
    });

    it('member not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: 'missing', callerMemberId: 'admin-1', force: 'false', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('getContributionSummary', () => {
    it('handles zero ledger entries without error (all-zero shape)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null }); // member-in-workspace lookup
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await memberService.getContributionSummary({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID });

      expect(result).toEqual({
        total_containers: 0,
        total_confirmed_count: 0,
        total_paid_base_currency: 0,
        last_contribution_date: null,
        containers: [],
      });
    });
  });

  describe('getContributionSummary — last contribution date', () => {
    it('is the workspace\'s calendar date of the confirmation, not the UTC date', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null });
      // 23:30 UTC on the 1st is already the 2nd in Lagos.
      mockSupabaseInstance.mockNextResponse({ data: [{ container_id: 'c1', base_amount: 1, status: 'confirmed', confirmed_at: '2026-07-01T23:30:00+00:00' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await memberService.getContributionSummary({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, timezone: 'Africa/Lagos' });

      expect(result.last_contribution_date).toBe('2026-07-02');
    });
  });

  describe('getContributionSummary — exact cents', () => {
    it('REGRESSION (float drift): totals and per-container status use exact cents', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null }); // member-in-workspace lookup
      mockSupabaseInstance.mockNextResponse({
        data: [
          { container_id: 'c1', base_amount: 0.7, status: 'confirmed', confirmed_at: '2026-07-01T00:00:00Z' },
          { container_id: 'c1', base_amount: 0.1, status: 'confirmed', confirmed_at: '2026-07-02T00:00:00Z' },
          { container_id: 'c2', base_amount: 0.1, status: 'resolved', confirmed_at: '2026-07-03T00:00:00Z' },
          { container_id: 'c2', base_amount: 0.2, status: 'confirmed', confirmed_at: '2026-07-04T00:00:00Z' },
        ],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { id: 'p1', container_id: 'c1', containers: { name: 'Rent' }, contributor_targets: [{ target_amount: 0.8, target_currency: 'USD', is_current: true, cycle_id: null }] },
          { id: 'p2', container_id: 'c2', containers: { name: 'Gift' }, contributor_targets: [{ target_amount: 0.3, target_currency: 'USD', is_current: true, cycle_id: null }] },
        ],
        error: null,
      });

      const result = await memberService.getContributionSummary({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID });

      expect(result.total_paid_base_currency).toBe(1.1);
      expect(result.containers.find((c) => c.container_name === 'Rent')).toEqual(expect.objectContaining({ paid_base_amount: 0.8, status: 'paid' }));
      expect(result.containers.find((c) => c.container_name === 'Gift')).toEqual(expect.objectContaining({ paid_base_amount: 0.3, status: 'paid' }));
    });
  });

  describe('by-id reads are scoped to the workspace (audit F-01, F-02)', () => {
    it.each([
      ['getProfileHistory'],
      ['getContributionSummary'],
    ])('%s: 404 for a member of another workspace, before reading anything else', async (fn) => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // lookup by id AND workspace finds nothing

      await expect(memberService[fn]({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID }))
        .rejects.toThrow('Member not found');

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.filter((c) => c.method === 'from').map((c) => c.args[0])).toEqual(['workspace_members']);
      expect(calls).toContainEqual({ method: 'eq', args: ['workspace_id', WORKSPACE_ID] });
    });
  });

  describe('getMemberEngagement — delegates to shared engagement.service (Issue M1 de-duplication)', () => {
    it('excludes proxy members from the query and delegates to computeEngagement', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm1', display_name: 'Bob', last_active_at: null }], error: null });
      engagement.computeEngagement.mockResolvedValueOnce([{ member_id: 'm1', engagement_level: 'active' }]);

      const result = await memberService.getMemberEngagement({ workspaceId: WORKSPACE_ID });

      const proxyEqCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'is_proxy');
      expect(proxyEqCall.args[1]).toBe(false);
      expect(engagement.computeEngagement).toHaveBeenCalledWith([{ id: 'm1', display_name: 'Bob', last_active_at: null }], { timezone: undefined });
      expect(result).toEqual([{ member_id: 'm1', engagement_level: 'active' }]);
    });
  });

  // ── Activities audit remediation ────────────────────────────────────────────
  describe('updateMember — privilege changes are written to the audit log (ACT-05)', () => {
    const current = (over = {}) => ({ id: MEMBER_ID, display_name: 'Pat', role: 'member', is_active: true, updated_at: 'x', user_id: 'user-1', users: { id: 'user-1' }, ...over });
    const update = (data, currentRow, updatedRow, extra = {}) => {
      mockSupabaseInstance.mockNextResponse({ data: currentRow, error: null });        // fetch current
      mockSupabaseInstance.mockNextRpcResponse(rpcOk(updatedRow));                     // update_member_with_history
      return memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data, isAdmin: true, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX, ...extra });
    };

    it('promoting a member to admin writes member.role_changed with the name and both roles', async () => {
      await update({ role: 'admin' }, current(), current({ role: 'admin' }));

      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledWith({
        ...ACTOR_CTX,
        action: 'member.role_changed',
        targetType: 'workspace_member',
        targetId: MEMBER_ID,
        metadata: { display_name: 'Pat', previous_role: 'member', new_role: 'admin' },
      });
    });

    it('demoting an admin writes member.role_changed', async () => {
      // demote path runs assertNotLastActiveAdmin first: another active admin exists
      mockSupabaseInstance.mockNextResponse({ data: current({ role: 'admin' }), error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'other-admin' }], error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk(current({ role: 'member' })));

      await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'member' }, isAdmin: true, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'member.role_changed',
        metadata: { display_name: 'Pat', previous_role: 'admin', new_role: 'member' },
      }));
    });

    it('sending the role the member already has writes nothing', async () => {
      await update({ role: 'member' }, current(), current());

      expect(audit.log).not.toHaveBeenCalled();
    });

    it('deactivating writes member.deactivated; reactivating writes member.reactivated', async () => {
      await update({ is_active: false }, current(), current({ is_active: false }));
      expect(audit.log).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'member.deactivated', metadata: { display_name: 'Pat' } }));

      audit.log.mockClear();
      mockSupabaseInstance.reset();
      await update({ is_active: true }, current({ is_active: false }), current({ is_active: true }));
      expect(audit.log).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'member.reactivated', metadata: { display_name: 'Pat' } }));
    });

    it('changing role and active status together writes both entries', async () => {
      await update({ role: 'admin', is_active: false }, current(), current({ role: 'admin', is_active: false }));

      expect(audit.log.mock.calls.map(([a]) => a.action)).toEqual(['member.role_changed', 'member.deactivated']);
    });

    it('an ordinary profile edit is NOT an activity entry (it stays in member_profile_audit only)', async () => {
      await update({ display_name: 'Patricia', admin_notes: 'x' }, current(), current({ display_name: 'Patricia' }));

      expect(audit.log).not.toHaveBeenCalled();
    });

    it('a member editing their own name writes no activity entry', async () => {
      mockSupabaseInstance.mockNextResponse({ data: current(), error: null });
      mockSupabaseInstance.mockNextRpcResponse(rpcOk(current({ display_name: 'Pat B' })));

      await memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { display_name: 'Pat B' }, isAdmin: false, actorMemberId: MEMBER_ID });

      expect(audit.log).not.toHaveBeenCalled();
    });

    it('writes nothing when the update itself fails', async () => {
      mockSupabaseInstance.mockNextResponse({ data: current(), error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: 'db down' } });

      await expect(
        memberService.updateMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, data: { role: 'admin' }, isAdmin: true, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toThrow('db down');
      expect(audit.log).not.toHaveBeenCalled();
    });
  });

  describe('deleteMember — a removal is only recorded if it happened (ACT-07, ACT-06)', () => {
    const target = (over = {}) => ({ id: MEMBER_ID, display_name: 'Chidi', role: 'member', is_active: true, users: { id: 'user-9' }, ...over });
    const run = (force) => memberService.deleteMember({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, callerMemberId: 'admin-1', force, workspaceName: 'X', actorCtx: ACTOR_CTX });

    it('force delete blocked by a foreign key (23503) -> ConflictError, no audit entry, no cache purge', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: '23503', message: 'violates foreign key constraint "audit_log_actor_member_id_fkey"' } });

      await expect(run('true')).rejects.toBeInstanceOf(ConflictError);
      expect(audit.log).not.toHaveBeenCalled();
      expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
    });

    it('the 23503 message tells the admin what to do instead and does not echo database text', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: '23503', message: 'violates foreign key constraint "audit_log_actor_member_id_fkey"' } });

      const err = await run('true').catch((e) => e);

      expect(err.message).toMatch(/cannot be permanently deleted/i);
      expect(err.message).toMatch(/remove them instead/i);
      expect(err.message).not.toMatch(/audit_log_actor_member_id_fkey/);
    });

    it('any other force-delete error is thrown, and nothing is audited', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: '57014', message: 'canceling statement due to timeout' } });

      await expect(run('true')).rejects.toThrow('canceling statement due to timeout');
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('a failed soft delete is thrown, not reported as removed; nothing is audited or notified', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'update failed' } });

      await expect(run('false')).rejects.toThrow('update failed');
      expect(audit.log).not.toHaveBeenCalled();
      expect(notification.send).not.toHaveBeenCalled();
      expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
    });

    it('a successful removal records the removed member\'s name', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null });

      await run('false');

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'member.removed', targetId: MEMBER_ID, metadata: { member_name: 'Chidi' },
      }));
    });

    it('a permanent delete is recorded as such', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null });

      await run('true');

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'member.removed', metadata: { member_name: 'Chidi', permanent: true },
      }));
    });

    it('both delete variants are scoped to the workspace', async () => {
      mockSupabaseInstance.mockNextResponse({ data: target(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: MEMBER_ID }, error: null });

      await run('true');

      const calls = mockSupabaseInstance.getCalls();
      const deleteIdx = calls.findIndex((c) => c.method === 'delete');
      expect(calls.slice(deleteIdx).some((c) => c.method === 'eq' && c.args[0] === 'workspace_id' && c.args[1] === WORKSPACE_ID)).toBe(true);
    });
  });
});
