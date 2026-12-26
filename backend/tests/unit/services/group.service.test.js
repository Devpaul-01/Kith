// tests/unit/services/group.service.test.js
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

const groupService = require('../../../src/services/group.service');
const audit = require('../../../src/services/audit.service');
const { NotFoundError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const GROUP_ID = 'group-1';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: 'admin-1' };

describe('services/group.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    audit.log.mockResolvedValue();
  });

  describe('createGroup', () => {
    const create = (memberIds) => groupService.createGroup({
      workspaceId: WORKSPACE_ID, name: 'Cousins', description: null, memberIds, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
    });

    it('sends the group and its members to one atomic database function', async () => {
      mockSupabaseInstance.mockNextRpcResponse({ data: { group: { id: GROUP_ID, name: 'Cousins' }, added_count: 1 }, error: null });

      await create(['valid-1', 'invalid-1']);

      expect(mockSupabaseInstance.getRpcCalls()).toHaveLength(1);
      expect(mockSupabaseInstance.getRpcCalls()[0]).toMatchObject({
        fnName: 'create_group_with_members',
        params: { p_workspace_id: WORKSPACE_ID, p_created_by: 'admin-1', p_member_ids: ['valid-1', 'invalid-1'] },
      });
    });

    // Previously asserted the opposite (logged, not thrown). That behaviour was
    // audit finding GRP-04: an admin was told a group was saved when it was empty.
    it('member-add failure fails group creation', async () => {
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: 'insert failed' } });

      await expect(create(['m1'])).rejects.toThrow('insert failed');
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('audit log records the number of members actually saved', async () => {
      mockSupabaseInstance.mockNextRpcResponse({ data: { group: { id: GROUP_ID, name: 'Cousins' }, added_count: 1 }, error: null });

      await create(['valid-1', 'invalid-1', 'invalid-2']);

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ metadata: { name: 'Cousins', initial_member_count: 1 } }));
    });
  });

  describe('getGroup', () => {
    it('group not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(groupService.getGroup({ workspaceId: WORKSPACE_ID, groupId: 'missing' })).rejects.toBeInstanceOf(NotFoundError);
    });

    it('shapes members with added_at/added_by flattened from group_members', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: {
          id: GROUP_ID, name: 'Cousins', description: null, workspace_id: WORKSPACE_ID, created_by: 'admin-1', created_at: 'x', updated_at: 'x',
          group_members: [{ id: 'gm1', added_at: '2026-01-01', added_by: 'admin-1', workspace_members: { id: 'm1', display_name: 'Bob' } }],
        },
        error: null,
      });

      const result = await groupService.getGroup({ workspaceId: WORKSPACE_ID, groupId: GROUP_ID });

      expect(result.members).toEqual([{ id: 'm1', display_name: 'Bob', added_at: '2026-01-01', added_by: 'admin-1' }]);
    });
  });

  describe('updateGroup', () => {
    it('empty diff -> returns current row without an update call', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: GROUP_ID, name: 'X' }, error: null });

      const result = await groupService.updateGroup({ workspaceId: WORKSPACE_ID, groupId: GROUP_ID, data: {}, actorCtx: ACTOR_CTX });

      expect(result).toEqual({ id: GROUP_ID, name: 'X' });
      expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update').length).toBe(0);
    });

    it('group not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        groupService.updateGroup({ workspaceId: WORKSPACE_ID, groupId: 'missing', data: { name: 'X' }, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('addGroupMembers', () => {
    const add = (memberIds, groupId = GROUP_ID) => groupService.addGroupMembers({
      workspaceId: WORKSPACE_ID, groupId, memberIds, actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
    });
    const respond = (added, invalid) =>
      mockSupabaseInstance.mockNextRpcResponse({ data: { added_count: added, invalid_count: invalid }, error: null });

    it('group not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextRpcResponse({ data: { status: 'not_found' }, error: null });

      await expect(add(['m1'], 'missing')).rejects.toBeInstanceOf(NotFoundError);
    });

    it('re-adding an already-present member is counted in already_in_group', async () => {
      respond(0, 0);

      expect(await add(['m1'])).toEqual({ added_count: 0, already_in_group: 1, invalid_count: 0 });
    });

    it('already_in_group covers both invalid AND already-present members combined', async () => {
      respond(0, 1);

      expect(await add(['valid-1', 'invalid-1'])).toEqual({ added_count: 0, already_in_group: 2, invalid_count: 1 });
    });

    it('audit log only fires when added > 0', async () => {
      respond(0, 0);

      await add(['m1']);

      expect(audit.log).not.toHaveBeenCalled();
    });
  });

  describe('removeGroupMember', () => {
    const remove = (memberId) => groupService.removeGroupMember({
      workspaceId: WORKSPACE_ID, groupId: GROUP_ID, memberId, actorCtx: ACTOR_CTX,
    });

    it('removing a non-member: count 0 -> no audit log call', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: GROUP_ID }, error: null }); // ownership check
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });

      await remove('not-in-group');

      expect(audit.log).not.toHaveBeenCalled();
    });

    it('removing an actual member: count 1 -> audit log called', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: GROUP_ID }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 });

      await remove('m1');

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'group.member_removed' }));
    });
  });

  describe('deleteGroup', () => {
    it('group not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        groupService.deleteGroup({ workspaceId: WORKSPACE_ID, groupId: 'missing', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('success: audit logged', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: GROUP_ID }, error: null });

      await groupService.deleteGroup({ workspaceId: WORKSPACE_ID, groupId: GROUP_ID, actorCtx: ACTOR_CTX });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'group.deleted' }));
    });
  });
});
