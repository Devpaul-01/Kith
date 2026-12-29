// tests/unit/services/container.service.test.js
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
jest.mock('../../../src/services/storage.service');
jest.mock('../../../src/queues');
jest.mock('../../../src/services/cycle_totals.service', () => ({ withCycleTotals: jest.fn(async (rows) => rows) }));

const containerService = require('../../../src/services/container.service');
const notification = require('../../../src/services/notification.service');
const audit = require('../../../src/services/audit.service');
const { getQueue } = require('../../../src/queues');
const storage = require('../../../src/services/storage.service');
const { NotFoundError, BusinessRuleError } = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const CONTAINER_ID = 'container-1';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: 'member-1' };

describe('services/container.service', () => {
  let queueAddMock;

  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    notification.send.mockResolvedValue();
    audit.log.mockResolvedValue();
    // storage.service is auto-mocked above; the URL-trust logic is the thing under test here, so use the real one
    storage.resolveStoredFile.mockImplementation(jest.requireActual('../../../src/services/storage.service').resolveStoredFile);
    storage.verifyUploadedFile.mockResolvedValue(true);
    queueAddMock = jest.fn().mockResolvedValue({ id: 'job-1' });
    getQueue.mockReturnValue({ add: queueAddMock });
  });

  describe('createContainer', () => {
    it('recurring container -> enqueues cycle generation', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'Rent', container_type: 'recurring' }, error: null });

      await containerService.createContainer({
        workspaceId: WORKSPACE_ID,
        data: { name: 'Rent', container_type: 'recurring' },
        actorMemberId: 'member-1',
        actorCtx: ACTOR_CTX,
      });

      expect(queueAddMock).toHaveBeenCalledWith(
        'generate-cycles',
        { container_id: CONTAINER_ID, generate_months_ahead: 3 },
        { attempts: 3 }
      );
    });

    it('event container -> does NOT enqueue cycle generation', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'Party', container_type: 'event' }, error: null });

      await containerService.createContainer({
        workspaceId: WORKSPACE_ID,
        data: { name: 'Party', container_type: 'event' },
        actorMemberId: 'member-1',
        actorCtx: ACTOR_CTX,
      });

      expect(queueAddMock).not.toHaveBeenCalled();
    });

    it('queue-add failure does NOT fail container creation (caught, logged)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'Rent', container_type: 'recurring' }, error: null });
      queueAddMock.mockRejectedValueOnce(new Error('queue down'));

      await expect(
        containerService.createContainer({
          workspaceId: WORKSPACE_ID,
          data: { name: 'Rent', container_type: 'recurring' },
          actorMemberId: 'member-1',
          actorCtx: ACTOR_CTX,
        })
      ).resolves.toBeDefined();
    });

    it('writes an audit log entry with name and container_type metadata', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'Party', container_type: 'event' }, error: null });

      await containerService.createContainer({
        workspaceId: WORKSPACE_ID, data: { name: 'Party', container_type: 'event' },
        actorMemberId: 'member-1', actorCtx: ACTOR_CTX,
      });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'container.created',
        metadata: { name: 'Party', container_type: 'event' },
      }));
    });
  });

  describe('listContainers — includeDeleted', () => {
    it('defaults to only non-deleted containers (.is deleted_at null)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await containerService.listContainers({ workspaceId: WORKSPACE_ID, sortQuery: {} });

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'is' && c.args[0] === 'deleted_at' && c.args[1] === null)).toBe(true);
      expect(calls.some((c) => c.method === 'not')).toBe(false);
    });

    it('includeDeleted: true queries only soft-deleted containers (.not deleted_at null)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await containerService.listContainers({ workspaceId: WORKSPACE_ID, sortQuery: {}, includeDeleted: true });

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'not' && c.args[0] === 'deleted_at' && c.args[1] === 'is' && c.args[2] === null)).toBe(true);
      expect(calls.some((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toBe(false);
    });

    it('includeDeleted: false behaves identically to omitting the flag', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: CONTAINER_ID, name: 'Party', status: 'active' }], error: null });

      const result = await containerService.listContainers({ workspaceId: WORKSPACE_ID, sortQuery: {}, includeDeleted: false });

      expect(result.containers).toHaveLength(1);
      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'is' && c.args[0] === 'deleted_at' && c.args[1] === null)).toBe(true);
    });
  });

  describe('updateContainer — fail-closed count-query guard (Issue C6)', () => {
    it('rejects disabling money tracking when confirmed ledger entries exist (count > 0)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, enable_money: true }, error: null }); // fetch current
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 3 }); // count query: entries exist

      await expect(
        containerService.updateContainer({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          data: { enable_money: false }, actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('FAILS LOUD (throws) when the count-query itself errors, rather than silently proceeding', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, enable_money: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'count query failed' }, count: undefined });

      await expect(
        containerService.updateContainer({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          data: { enable_money: false }, actorCtx: ACTOR_CTX,
        })
      ).rejects.toThrow('count query failed');
    });

    it('allows disabling money tracking when no ledger entries exist (count 0)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, enable_money: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, enable_money: false }, error: null }); // update

      await expect(
        containerService.updateContainer({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          data: { enable_money: false }, actorCtx: ACTOR_CTX,
        })
      ).resolves.toEqual({ id: CONTAINER_ID, enable_money: false });
    });

    it('the guard does NOT fire when enable_money is not being changed to false', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, enable_money: true, name: 'Old' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'New' }, error: null }); // update

      await containerService.updateContainer({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { name: 'New' }, actorCtx: ACTOR_CTX,
      });

      const countCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'from' && c.args[0] === 'ledger_entries');
      expect(countCalls.length).toBe(0);
    });

    it('container not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        containerService.updateContainer({ workspaceId: WORKSPACE_ID, containerId: 'missing', data: { name: 'X' }, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('empty diff -> returns current row, no update call', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, name: 'X' }, error: null });

      const result = await containerService.updateContainer({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorCtx: ACTOR_CTX,
      });

      expect(result).toEqual({ id: CONTAINER_ID, name: 'X' });
      const updateCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'update');
      expect(updateCalls.length).toBe(0);
    });
  });

  // E2E-09
  describe('listCycles — the open cycle is always on the first page', () => {
    it('pins open cycles above newer upcoming ones on page 1 and excludes them from the paged query', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'u31', cycle_number: 31, status: 'upcoming' }, { id: 'u30', cycle_number: 30, status: 'upcoming' }], error: null, count: 30 });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'o1', cycle_number: 1, status: 'open' }], error: null });

      const { cycles, count } = await containerService.listCycles({ containerId: CONTAINER_ID, statusFilter: undefined, perPage: 20, offset: 0 });

      expect(cycles.map((c) => c.id)).toEqual(['o1', 'u31', 'u30']);
      expect(count).toBe(30);
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'neq' && c.args[0] === 'status' && c.args[1] === 'open')).toBe(true);
    });

    it('later pages do not repeat the open cycle', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'c5', cycle_number: 5, status: 'closed' }], error: null, count: 30 });
      const { cycles } = await containerService.listCycles({ containerId: CONTAINER_ID, statusFilter: undefined, perPage: 20, offset: 20 });
      expect(cycles.map((c) => c.id)).toEqual(['c5']);
    });

    it('an explicit status filter is left exactly as asked', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'o1', cycle_number: 1, status: 'open' }], error: null, count: 1 });
      await containerService.listCycles({ containerId: CONTAINER_ID, statusFilter: 'open', perPage: 20, offset: 0 });
      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'neq')).toBe(false);
      expect(calls.some((c) => c.method === 'eq' && c.args[0] === 'status' && c.args[1] === 'open')).toBe(true);
    });
  });

  describe('updateContainer — read-only archive and date range (EP-26, EP-21f)', () => {
    it('refuses to edit an archived container and writes nothing', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'archived', enable_money: true }, error: null });

      await expect(
        containerService.updateContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: { name: 'Rewritten history' }, actorCtx: ACTOR_CTX, baseCurrency: 'USD' })
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it('rejects a recurrence_end before the stored recurrence_start', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'active', recurrence_start: '2026-03-01' }, error: null });

      await expect(
        containerService.updateContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: { recurrence_end: '2026-02-01' }, actorCtx: ACTOR_CTX, baseCurrency: 'USD' })
      ).rejects.toMatchObject({ statusCode: 400 });
    });
  });

  describe('completeContainer', () => {
    it('rejects completing a non-active container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'completed', name: 'X' }, error: null });

      await expect(
        containerService.completeContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    // EP-14: two concurrent requests both pass the status check; only one conditional
    // UPDATE matches an active row. The loser must not create a milestone or notify.
    it('loses a completion race with ConflictError and emits no milestone or notification', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // conditional update matched no row

      await expect(
        containerService.completeContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toMatchObject({ statusCode: 409 });

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.some((c) => c.method === 'from' && c.args[0] === 'milestones')).toBe(false);
      expect(notification.send).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('the completion UPDATE is conditional on status = active and not deleted', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'completed' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await containerService.completeContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX });

      const calls = mockSupabaseInstance.getCalls();
      const updateIdx = calls.findIndex((c) => c.method === 'update' && c.args[0]?.status === 'completed');
      const after = calls.slice(updateIdx);
      expect(after.some((c) => c.method === 'eq' && c.args[0] === 'status' && c.args[1] === 'active')).toBe(true);
      expect(after.some((c) => c.method === 'is' && c.args[0] === 'deleted_at' && c.args[1] === null)).toBe(true);
    });

    // EP-17: the Timeline lists completed containers itself, so completion must not also
    // write a "<name> completed" milestone (it showed every event twice).
    it('does not create a duplicate "completed" milestone', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'completed' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // participants

      await expect(
        containerService.completeContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).resolves.toEqual({ id: CONTAINER_ID, status: 'completed' });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'from' && c.args[0] === 'milestones')).toBe(false);
    });

    it('notifies all participants on completion', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, status: 'completed' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ workspace_member_id: 'p1' }, { workspace_member_id: 'p2' }], error: null });

      await containerService.completeContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX });

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'container_completed',
        recipientIds: ['p1', 'p2'],
      }));
    });
  });

  describe('file references are never stored as given (EP-24 / EP-25)', () => {
    const WS = 'ws-1';
    const CT = 'container-1';
    const base = 'https://test.supabase.local/storage/v1/object/public/kith-files-test';

    it('completeContainer rejects a javascript: outcome file URL and writes nothing', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, status: 'active', name: 'Party' }, error: null });

      await expect(
        containerService.completeContainer({
          workspaceId: WS, containerId: CT, actorMemberId: 'm1', actorCtx: ACTOR_CTX,
          data: { outcome_files: [{ url: 'javascript:alert(document.domain)', name: 'receipts.pdf', size: 10, mime_type: 'application/pdf' }] },
        })
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
      expect(notification.send).not.toHaveBeenCalled();
    });

    it('completeContainer rejects an outcome file path from another workspace', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, status: 'active', name: 'Party' }, error: null });

      await expect(
        containerService.completeContainer({
          workspaceId: WS, containerId: CT, actorMemberId: 'm1', actorCtx: ACTOR_CTX,
          data: { outcome_files: [{ path: 'workspaces/other-ws/outcome/container-1/a.pdf', name: 'a.pdf', size: 1, mime_type: 'application/pdf' }] },
        })
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('completeContainer stores a server-built URL and the verified path', async () => {
      const path = `workspaces/${WS}/outcome/${CT}/1700000000000-abc.pdf`;
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, status: 'completed' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await containerService.completeContainer({
        workspaceId: WS, containerId: CT, actorMemberId: 'm1', actorCtx: ACTOR_CTX,
        data: { outcome_files: [{ path, url: 'https://tracker.example/x', name: 'receipts.pdf', size: 10, mime_type: 'application/pdf' }] },
      });

      const update = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'completed');
      expect(update.args[0].outcome_files).toEqual([{ path, url: `${base}/${path}`, name: 'receipts.pdf', size: 10, mime_type: 'application/pdf' }]);
      expect(storage.verifyUploadedFile).toHaveBeenCalledWith(path, 'application/pdf');
    });

    it('updateContainer rejects a cover photo on an external host with a path into another workspace', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, enable_money: false }, error: null });

      await expect(
        containerService.updateContainer({
          workspaceId: WS, containerId: CT, actorCtx: ACTOR_CTX,
          data: { cover_photos: [{ url: 'https://tracker.example/pixel.gif', path: '../../other-workspace/file' }] },
        })
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it('updateContainer stores a server-built cover photo URL', async () => {
      const path = `workspaces/${WS}/covers/${CT}/1700000000000-abc.png`;
      mockSupabaseInstance.mockNextResponse({ data: { id: CT, enable_money: false }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: CT }, error: null });

      await containerService.updateContainer({
        workspaceId: WS, containerId: CT, actorCtx: ACTOR_CTX,
        data: { cover_photos: [{ url: `${base}/${path}`, path, uploaded_at: '2026-01-01T00:00:00.000Z' }] },
      });

      const update = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
      expect(update.args[0].cover_photos).toEqual([{ path, url: `${base}/${path}`, uploaded_at: '2026-01-01T00:00:00.000Z' }]);
    });
  });

  describe('convertToRecurring — atomic RPC boundary', () => {
    it('maps "already converted" from the database to a 409 (EP-15)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'event', status: 'active', name: 'E' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { message: 'Failed to convert container to recurring: This event has already been converted to a recurring pool' } });

      await expect(
        containerService.convertToRecurring({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: { recurrence_cadence: 'monthly', recurrence_start: '2026-01-01' }, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('maps a unique violation on converted_from_id to a 409 (EP-15)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'event', status: 'active', name: 'E' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { code: '23505', message: 'duplicate key value' } });

      await expect(
        containerService.convertToRecurring({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: { recurrence_cadence: 'monthly', recurrence_start: '2026-01-01' }, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('rejects converting a non-event container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'recurring', status: 'active' }, error: null });

      await expect(
        containerService.convertToRecurring({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('rejects converting an archived container (not active/completed)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'event', status: 'archived' }, error: null });

      await expect(
        containerService.convertToRecurring({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: {}, actorMemberId: 'm1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('calls convert_event_to_recurring_atomic with correctly mapped parameters', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'event', status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'new-container-1' }, error: null });

      await containerService.convertToRecurring({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { recurrence_cadence: 'monthly', recurrence_start: '2026-01-01', carry_forward_unpaid: true },
        actorMemberId: 'm1', actorCtx: ACTOR_CTX,
      });

      const rpcCall = mockSupabaseInstance.getRpcCalls()[0];
      expect(rpcCall.fnName).toBe('convert_event_to_recurring_atomic');
      expect(rpcCall.params).toEqual(expect.objectContaining({
        p_source_container_id: CONTAINER_ID,
        p_workspace_id: WORKSPACE_ID,
        p_new_name: 'Party',
        p_recurrence_cadence: 'monthly',
        p_recurrence_start: '2026-01-01',
        p_carry_forward_unpaid: true,
        p_created_by: 'm1',
      }));
    });

    it('enqueues cycle generation for the new container on success', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID, container_type: 'event', status: 'active', name: 'Party' }, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { id: 'new-container-1' }, error: null });

      await containerService.convertToRecurring({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { recurrence_cadence: 'monthly', recurrence_start: '2026-01-01' },
        actorMemberId: 'm1', actorCtx: ACTOR_CTX,
      });

      expect(queueAddMock).toHaveBeenCalledWith(
        'generate-cycles',
        { container_id: 'new-container-1', generate_months_ahead: 3 },
        { attempts: 3 }
      );
    });
  });

  describe('deleteContainer', () => {
    it('rejects deleting a container with confirmed ledger entries', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 2 });

      await expect(
        containerService.deleteContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('succeeds (soft delete) when no confirmed entries exist', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 0 });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // soft-delete update

      await expect(
        containerService.deleteContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorCtx: ACTOR_CTX })
      ).resolves.toBeUndefined();
    });
  });

  describe('restoreContainer', () => {
    it('throws NotFoundError when no soft-deleted row matches', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        containerService.restoreContainer({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('getPublicContainer — contributor status (public_show_names)', () => {
    function seedPublic(ledger) {
      mockSupabaseInstance.mockNextResponse({
        data: { id: CONTAINER_ID, name: 'Party', budget_target: 1000, budget_currency: 'USD', public_show_names: true, workspaces: { name: 'Smiths' } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: ledger, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { workspace_member_id: 'm-full', workspace_members: { display_name: 'Ada' }, contributor_targets: [{ target_amount: 0.8, is_current: true }] },
          { workspace_member_id: 'm-part', workspace_members: { display_name: 'Bola' }, contributor_targets: [{ target_amount: 100, is_current: true }] },
          { workspace_member_id: 'm-none', workspace_members: { display_name: 'Chi' }, contributor_targets: [{ target_amount: 50, is_current: true }] },
        ],
        error: null,
      });
    }

    it('REGRESSION: contributors are matched to their own payments (the ledger query never selected contributor_id, so everyone read as pending)', async () => {
      seedPublic([
        { contributor_id: 'm-full', base_amount: 0.7 },
        { contributor_id: 'm-full', base_amount: 0.1 },
        { contributor_id: 'm-part', base_amount: 40 },
      ]);

      const result = await containerService.getPublicContainer({ publicToken: 'tok' });

      expect(result.contributors).toEqual([
        { display_name: 'Ada', status: 'paid' },
        { display_name: 'Bola', status: 'pending' },
        { display_name: 'Chi', status: 'pending' },
      ]);
    });

    it('asks the database for contributor_id alongside base_amount', async () => {
      seedPublic([]);
      await containerService.getPublicContainer({ publicToken: 'tok' });

      const ledgerSelect = mockSupabaseInstance.getCalls().find((c) => c.method === 'select' && /base_amount/.test(String(c.args[0])));
      expect(ledgerSelect.args[0]).toMatch(/contributor_id/);
    });

    it('does not expose contributor ids or amounts in the public response', async () => {
      seedPublic([{ contributor_id: 'm-full', base_amount: 0.8 }]);
      const result = await containerService.getPublicContainer({ publicToken: 'tok' });

      for (const c of result.contributors) expect(Object.keys(c).sort()).toEqual(['display_name', 'status']);
    });
  });

  describe('getPublicContainer — exact totals', () => {
    it('REGRESSION (float drift): total_confirmed_base sums in cents', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: CONTAINER_ID, name: 'Party', budget_target: 4500.6, budget_currency: 'USD', public_show_names: false, workspaces: { name: 'Smiths' } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ base_amount: 1500.1 }, { base_amount: 2300.2 }, { base_amount: 700.3 }], error: null });

      const result = await containerService.getPublicContainer({ publicToken: 'tok' });

      expect(result.total_confirmed_base).toBe(4500.6);
      expect(result.progress_pct).toBe(100);
    });
  });

  // EP-08 / EP-08b: a pool's expected amount is what is due across the cycles that have
  // started; all-time payments were being compared with ONE cycle's target.
  describe('getSummary — recurring pools (EP-08, EP-08b)', () => {
    const pool = { id: CONTAINER_ID, name: 'Dues', status: 'active', budget_target: null, budget_currency: 'USD', enable_money: true, recurrence_cadence: 'monthly' };
    const FUTURE = '2999-01-01';
    const tgt = (cycle_id, amount, due = FUTURE) => ({ target_amount: amount, target_currency: 'USD', due_date: due, is_current: true, cycle_id });

    function scenario({ targets, ledger, cycles, carries = [] }) {
      mockSupabaseInstance.mockNextResponse({ data: pool, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{
        id: 'p1', role: null, money_enabled: true, workspace_member_id: 'member-1', added_by: null,
        workspace_members: { display_name: 'Bob', is_proxy: false }, contributor_targets: targets,
      }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: ledger, error: null });
      mockSupabaseInstance.mockNextResponse({ data: cycles, error: null });
      mockSupabaseInstance.mockNextResponse({ data: carries, error: null });
    }
    const run = () => containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
    const paid = (cycle_id, amount) => ({ contributor_id: 'member-1', base_amount: amount, status: 'confirmed', entry_type: 'contribution', cycle_id });

    it('one cycle paid out of three due is partial, not paid (EP-08)', async () => {
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100), tgt('cy2', 100), tgt('cy3', 100)],
        cycles: [{ id: 'cy1', status: 'closed' }, { id: 'cy2', status: 'closed' }, { id: 'cy3', status: 'open' }],
        carries: [
          { container_participant_id: 'p1', from_cycle_id: 'cy1', amount: 0, released_amount: 0 },
        ],
        ledger: [paid('cy1', 100)],
      });
      const r = await run();
      expect(r.total_expected_base).toBe(300);
      expect(r.participants[0].status).toBe('partial');
      expect(r.participants[0].outstanding_base).toBe(200);
      expect(r.progress_pct).toBe(33);
    });

    it('three cycles each paid exactly is 100%, never 300% (EP-08b)', async () => {
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100), tgt('cy2', 100), tgt('cy3', 100)],
        cycles: [{ id: 'cy1', status: 'closed' }, { id: 'cy2', status: 'closed' }, { id: 'cy3', status: 'open' }],
        ledger: [paid('cy1', 100), paid('cy2', 100), paid('cy3', 100)],
      });
      const r = await run();
      expect(r.total_expected_base).toBe(300);
      expect(r.participants[0].status).toBe('paid');
      expect(r.progress_pct).toBe(100);
    });

    it('upcoming cycles are not yet due and payments recorded on them do not count', async () => {
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100), tgt('cy2', 100)],
        cycles: [{ id: 'cy1', status: 'open' }],
        ledger: [paid('cy2', 100)],
      });
      const r = await run();
      expect(r.total_expected_base).toBe(100);
      expect(r.participants[0].status).toBe('pending');
    });

    it('debt carried forward is counted once: it lives in the next cycle target', async () => {
      // cycle 1 closed unpaid (100 carried), cycle 2 target is 200
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100), tgt('cy2', 200)],
        cycles: [{ id: 'cy1', status: 'closed' }, { id: 'cy2', status: 'open' }],
        carries: [{ container_participant_id: 'p1', from_cycle_id: 'cy1', amount: 100, released_amount: 0 }],
        ledger: [],
      });
      const r = await run();
      expect(r.total_expected_base).toBe(200);
      expect(r.participants[0].outstanding_base).toBe(200);
    });

    it('an overpaying member cannot hide another cycle of arrears or push progress over 100%', async () => {
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100)],
        cycles: [{ id: 'cy1', status: 'open' }],
        ledger: [paid('cy1', 300)],
      });
      const r = await run();
      expect(r.progress_pct).toBe(100);
    });

    it('overdue when an open cycle is past its due date and nothing is paid', async () => {
      scenario({
        targets: [tgt(null, 100), tgt('cy1', 100, '2000-01-01')],
        cycles: [{ id: 'cy1', status: 'open' }],
        ledger: [],
      });
      expect((await run()).participants[0].status).toBe('overdue');
    });
  });

  describe('getSummary — participant status derivation (all 5 states)', () => {
    const containerRow = { id: CONTAINER_ID, name: 'Party', status: 'active', budget_target: 1000, budget_currency: 'USD', enable_money: true };

    function mockParticipantScenario(currentTarget, ledgerEntries) {
      mockSupabaseInstance.mockNextResponse({ data: containerRow, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [{
          id: 'p1', role: null, money_enabled: true, workspace_member_id: 'member-1', added_by: null,
          workspace_members: { display_name: 'Bob', is_proxy: false },
          contributor_targets: currentTarget ? [{ ...currentTarget, is_current: true, cycle_id: null }] : [],
        }],
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: ledgerEntries, error: null });
    }

    describe('overdue follows the workspace date, not the UTC instant', () => {
      afterEach(() => jest.useRealTimers());

      // 2026-07-21T12:00Z is the 21st in Lagos and already the 22nd in Kiritimati (UTC+14).
      it.each([
        ['on the due date itself', '2026-07-21', 'Africa/Lagos', 'pending'],
        ['the day after', '2026-07-20', 'Africa/Lagos', 'overdue'],
        ['once the local date has moved on', '2026-07-21', 'Pacific/Kiritimati', 'overdue'],
      ])('%s', async (_label, due_date, timezone, expected) => {
        jest.useFakeTimers().setSystemTime(new Date('2026-07-21T12:00:00Z'));
        mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date }, []);
        const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1', timezone });
        expect(result.participants[0].status).toBe(expected);
      });
    });

    it('expenses are spend, not money paid in: collected/spent/balance are kept apart (BUG-004)', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 100, status: 'confirmed', entry_type: 'contribution' },
        { contributor_id: 'admin-1',  base_amount: 30,  status: 'confirmed', entry_type: 'expense' },
        { contributor_id: 'member-1', base_amount: 20,  status: 'pending',   entry_type: 'contribution' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: false, callerId: 'member-2' });
      expect(result.total_confirmed_base).toBe(100);
      expect(result.total_spent_base).toBe(30);
      expect(result.balance_base).toBe(70);
      expect(result.total_pending_base).toBe(20);
    });

    it('no_target: participant has no current target', async () => {
      mockParticipantScenario(null, []);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('no_target');
    });

    it('paid: confirmed >= target', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 100, status: 'confirmed' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('paid');
    });

    it('partial: 0 < confirmed < target', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 50, status: 'confirmed' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('partial');
    });

    it('overdue: confirmed=0, due_date in the past', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: '2020-01-01' }, []);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('overdue');
    });

    it('pending: confirmed=0, due_date in the future (or none)', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: '2099-01-01' }, []);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('pending');
    });

    it('REGRESSION (float drift): paid in installments (0.70 + 0.10 vs 0.80) is \'paid\', not \'partial\'', async () => {
      mockParticipantScenario({ target_amount: 0.8, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 0.7, status: 'confirmed' },
        { contributor_id: 'member-1', base_amount: 0.1, status: 'confirmed' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].status).toBe('paid');
      expect(result.participants[0].confirmed_paid_base).toBe(0.8);
      expect(result.participants[0].outstanding_base).toBe(0);
    });

    it('amounts are exact 2dp values (no 0.30000000000000004 / 4500.599999999999 in responses)', async () => {
      mockParticipantScenario({ target_amount: 4500.6, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 1500.1, status: 'confirmed' },
        { contributor_id: 'member-1', base_amount: 2300.2, status: 'confirmed' },
        { contributor_id: 'member-1', base_amount: 0.1, status: 'pending' },
        { contributor_id: 'member-1', base_amount: 0.2, status: 'proof_uploaded' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.participants[0].confirmed_paid_base).toBe(3800.3);
      expect(result.participants[0].pending_paid_base).toBe(0.3);
      expect(result.participants[0].outstanding_base).toBe(700.3);
      expect(result.total_confirmed_base).toBe(3800.3);
      expect(result.total_pending_base).toBe(0.3);
      expect(result.total_expected_base).toBe(4500.6);
    });

    it('progress_pct is null (not NaN) when totalExpected is 0', async () => {
      mockParticipantScenario(null, []);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      expect(result.progress_pct).toBeNull();
    });

    it('group totals are the same for a non-admin viewer as for an admin (not limited to their own row)', async () => {
      const entries = [{ contributor_id: 'member-1', base_amount: 40, status: 'confirmed' }];
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, entries);
      const admin = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: 'admin-1' });
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, entries);
      const peer = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: false, callerId: 'someone-else' });

      expect(peer.total_expected_base).toBe(100);
      expect(peer.total_expected_base).toBe(admin.total_expected_base);
      expect(peer.total_confirmed_base).toBe(admin.total_confirmed_base);
      expect(peer.progress_pct).toBe(admin.progress_pct);
    });

    it('non-admin, non-self caller sees only the reduced shape (no financial fields)', async () => {
      mockParticipantScenario({ target_amount: 100, target_currency: 'USD', due_date: null }, [
        { contributor_id: 'member-1', base_amount: 100, status: 'confirmed' },
      ]);
      const result = await containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: false, callerId: 'someone-else' });

      const p = result.participants[0];
      expect(Object.keys(p).sort()).toEqual(['display_name', 'is_proxy', 'member_id', 'role', 'status'].sort());
      expect(p).not.toHaveProperty('confirmed_paid_base');
    });

    it('container not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        containerService.getSummary({ workspaceId: WORKSPACE_ID, containerId: 'missing', isAdmin: true, callerId: 'admin-1' })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  // EP-18, E2E-04b, EP-20
  describe('public page — contributors, currency, availability', () => {
    const base = { id: CONTAINER_ID, name: 'Party', status: 'active', budget_target: 1000, budget_currency: 'NGN', public_show_names: true, workspaces: { name: 'Smiths', base_currency: 'USD' } };

    it('EP-18: the contributors embed names the workspace_member_id relationship', async () => {
      mockSupabaseInstance.mockNextResponse({ data: base, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await containerService.getPublicContainer({ publicToken: 'tok' });

      const select = mockSupabaseInstance.getCalls().find((c) => c.method === 'select' && String(c.args[0]).includes('contributor_targets'));
      expect(select.args[0]).toContain('workspace_members!container_participants_workspace_member_id_fkey(display_name)');
    });

    it('EP-18: a failing contributors query is an error, not a silently empty list', async () => {
      mockSupabaseInstance.mockNextResponse({ data: base, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { code: 'PGRST201', message: 'Could not embed because more than one relationship was found' } });

      await expect(containerService.getPublicContainer({ publicToken: 'tok' })).rejects.toThrow(/more than one relationship/);
    });

    it('E2E-04b: returns the event currency, falling back to the workspace base currency', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { ...base, public_show_names: false }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      expect((await containerService.getPublicContainer({ publicToken: 'tok' })).budget_currency).toBe('NGN');

      mockSupabaseInstance.reset();
      mockSupabaseInstance.mockNextResponse({ data: { ...base, budget_currency: null, public_show_names: false }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      expect((await containerService.getPublicContainer({ publicToken: 'tok' })).budget_currency).toBe('USD');
    });

    it('EP-20: an archived event is no longer public', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { ...base, status: 'archived' }, error: null });
      await expect(containerService.getPublicContainer({ publicToken: 'tok' })).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('revokePublicLink (EP-20)', () => {
    it('nulls the token, scoped to the workspace and live containers, and audits it', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_ID }, error: null });

      const out = await containerService.revokePublicLink({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorCtx: ACTOR_CTX });

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.find((c) => c.method === 'update').args[0]).toMatchObject({ public_token: null });
      expect(calls.some((c) => c.method === 'eq' && c.args[0] === 'workspace_id' && c.args[1] === WORKSPACE_ID)).toBe(true);
      expect(calls.some((c) => c.method === 'is' && c.args[0] === 'deleted_at' && c.args[1] === null)).toBe(true);
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'container.public_link_revoked', targetId: CONTAINER_ID }));
      expect(out).toEqual({ public_token: null });
    });

    it('404s for a container outside the workspace', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      await expect(containerService.revokePublicLink({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorCtx: ACTOR_CTX })).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('getPublicContainer', () => {
    it('throws NotFoundError for an unknown public token', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        containerService.getPublicContainer({ publicToken: 'unknown' })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('omits the contributors key entirely when public_show_names is false', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: CONTAINER_ID, name: 'Party', public_show_names: false, workspaces: { name: 'The Smiths' } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // ledger

      const result = await containerService.getPublicContainer({ publicToken: 'tok' });

      expect(result).not.toHaveProperty('contributors');
    });

    it('includes contributors with paid/pending status when public_show_names is true', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: CONTAINER_ID, name: 'Party', public_show_names: true, budget_target: 100, workspaces: { name: 'The Smiths' } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: [{ contributor_id: 'p1', base_amount: 50 }], error: null }); // ledger
      mockSupabaseInstance.mockNextResponse({
        data: [{ workspace_member_id: 'p1', workspace_members: { display_name: 'Bob' }, contributor_targets: [{ target_amount: 50, is_current: true }] }],
        error: null,
      });

      const result = await containerService.getPublicContainer({ publicToken: 'tok' });

      expect(result.contributors).toEqual([{ display_name: 'Bob', status: 'paid' }]);
    });
  });
});
