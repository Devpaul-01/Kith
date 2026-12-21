// tests/unit/services/notification_inbox.service.test.js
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

const {
  listNotifications, getUnreadCount, markAsRead, markAllAsRead,
} = require('../../../src/services/notification_inbox.service');
const { NotFoundError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const MEMBER_ID = 'member-1';

describe('services/notification_inbox.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
  });

  describe('listNotifications', () => {
    it('applies isRead filter for a boolean true (and the legacy string "true")', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ count: 0, error: null });

      await listNotifications({ memberId: MEMBER_ID, page: 1, perPage: 20, offset: 0, isRead: 'true' });

      const isReadCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'is_read' && c.args[1] === true);
      expect(isReadCall).toBeDefined();
    });

    it('returns unread_count alongside the paginated list', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'n1' }], error: null, count: 1 });
      mockSupabaseInstance.mockNextResponse({ count: 5, error: null });

      const result = await listNotifications({ memberId: MEMBER_ID, page: 1, perPage: 20, offset: 0 });

      expect(result.unread_count).toBe(5);
      expect(result.count).toBe(1);
    });

    it('scopes to workspaceId when provided', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ count: 0, error: null });

      await listNotifications({ memberId: MEMBER_ID, page: 1, perPage: 20, offset: 0, workspaceId: 'ws-1' });

      const wsCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'workspace_id');
      expect(wsCall.args[1]).toBe('ws-1');
    });
  });

  describe('getUnreadCount', () => {
    it('returns 0 when count is null', async () => {
      mockSupabaseInstance.mockNextResponse({ count: null, error: null });

      const result = await getUnreadCount({ memberId: MEMBER_ID });

      expect(result).toBe(0);
    });

    it('throws on query error', async () => {
      mockSupabaseInstance.mockNextResponse({ count: null, error: { message: 'db error' } });

      await expect(getUnreadCount({ memberId: MEMBER_ID })).rejects.toThrow('db error');
    });
  });

  describe('markAsRead', () => {
    const USER_ID = 'user-1';

    it('caller with no active membership -> NotFoundError, and nothing is updated (removed members cannot mark anything)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // memberships

      await expect(markAsRead({ notificationId: 'n1', userId: USER_ID })).rejects.toBeInstanceOf(NotFoundError);
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it('only considers the caller\'s ACTIVE, non-deleted memberships', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm-a' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'n1', is_read: true }, error: null });

      await markAsRead({ notificationId: 'n1', userId: USER_ID });

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.find((c) => c.method === 'eq' && c.args[0] === 'user_id').args[1]).toBe(USER_ID);
      expect(calls.find((c) => c.method === 'eq' && c.args[0] === 'is_active').args[1]).toBe(true);
      expect(calls.find((c) => c.method === 'is' && c.args[0] === 'deleted_at').args[1]).toBeNull();
    });

    it('works for a notification in ANY of the caller\'s workspaces: recipient must be one of their member ids (F-01)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm-new' }, { id: 'm-old' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'n1', is_read: true }, error: null });

      const result = await markAsRead({ notificationId: 'n1', userId: USER_ID });

      expect(result.is_read).toBe(true);
      const inCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'in' && c.args[0] === 'recipient_id');
      expect(inCall.args[1]).toEqual(['m-new', 'm-old']);
    });

    it('a supplied workspaceId narrows BOTH the membership lookup and the notification (never trusted alone)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm-a' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'n1', is_read: true }, error: null });

      await markAsRead({ notificationId: 'n1', userId: USER_ID, workspaceId: 'ws-1' });

      const wsCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id');
      expect(wsCalls).toHaveLength(2);
      expect(wsCalls.every((c) => c.args[1] === 'ws-1')).toBe(true);
    });

    it('someone else\'s / another workspace\'s / nonexistent notification -> the same NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm-a' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(markAsRead({ notificationId: 'someone-elses', userId: USER_ID })).rejects.toBeInstanceOf(NotFoundError);
    });

    it('success sets is_read and read_at', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'm-a' }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'n1', is_read: true }, error: null });

      await markAsRead({ notificationId: 'n1', userId: USER_ID });

      const updateCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
      expect(updateCall.args[0].is_read).toBe(true);
      expect(updateCall.args[0]).toHaveProperty('read_at');
    });
  });

  describe('markAllAsRead', () => {
    it('without workspace_id scoping: marks all unread across every workspace', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'n1' }, { id: 'n2' }], error: null });

      const result = await markAllAsRead({ memberId: MEMBER_ID });

      expect(result).toBe(2);
      const wsCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'workspace_id');
      expect(wsCall).toBeUndefined();
    });

    it('with workspace_id: scopes the update to that workspace only', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'n1' }], error: null });

      await markAllAsRead({ memberId: MEMBER_ID, workspaceId: 'ws-1' });

      const wsCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'workspace_id');
      expect(wsCall.args[1]).toBe('ws-1');
    });

    it('returns 0 when nothing was unread', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await markAllAsRead({ memberId: MEMBER_ID });

      expect(result).toBe(0);
    });
  });
});
