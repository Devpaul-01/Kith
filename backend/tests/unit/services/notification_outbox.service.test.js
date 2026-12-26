// tests/unit/services/notification_outbox.service.test.js
//
// Unit-level behaviour of the outbox sweep. Real queue deduplication and real
// concurrent scans are proven against Redis/BullMQ in
// tests/integration/workers/notification_outbox.concurrency.test.js - a mocked
// queue cannot prove those, so nothing here claims to.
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
jest.mock('../../../src/queues');

const { runNotificationOutboxScan, deliveryJobId, MAX_DELIVERY_ATTEMPTS } = require('../../../src/services/notification_outbox.service');
const { getQueue } = require('../../../src/queues');
const { getRedis } = require('../../../src/config/redis');
const logger = require('../../../src/utils/logger');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const LOCK_KEY = 'kith:lock:notification-outbox-scan';

function staleRow(overrides = {}) {
  return {
    id: 'delivery-1', channel: 'push', status: 'pending', notification_id: 'notif-1',
    notifications: {
      id: 'notif-1', type: 'task_assigned', title: 'Hi', body: 'Body', workspace_id: 'ws-1',
      reference_type: 'task', reference_id: 't1',
      workspace_members: { is_proxy: false, users: { id: 'user-1', push_token: 'tok', push_enabled: true } },
    },
    ...overrides,
  };
}

describe('services/notification_outbox.service — runNotificationOutboxScan', () => {
  let queue;

  beforeEach(async () => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    await getRedis().del(LOCK_KEY);
    queue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      getJob: jest.fn().mockResolvedValue(null),
    };
    getQueue.mockReturnValue(queue);
  });

  // Response order per delivery: [stale list] then, for each delivery: [fresh row re-read] [optional reset update]
  const respondStale = (rows) => mockSupabaseInstance.mockNextResponse({ data: rows, error: null });
  const respondFresh = (row) => mockSupabaseInstance.mockNextResponse({ data: row, error: null });
  const respondOk    = () => mockSupabaseInstance.mockNextResponse({ data: null, error: null });

  it('no stale deliveries -> returns early, no queue interaction', async () => {
    respondStale([]);

    const result = await runNotificationOutboxScan();

    expect(result.scanned).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.getJob).not.toHaveBeenCalled();
  });

  it('enqueues with a STABLE job id derived from the delivery id (F-04)', async () => {
    respondStale([staleRow()]);
    respondFresh({ status: 'pending', retry_count: 0 });

    const result = await runNotificationOutboxScan();

    expect(result.enqueued).toBe(1);
    expect(deliveryJobId('delivery-1')).toBe('delivery-delivery-1');
    expect(queue.add).toHaveBeenCalledWith(
      'deliver-push',
      expect.objectContaining({ delivery_id: 'delivery-1', recipient_user_id: 'user-1', push_token: 'tok', type: 'task_assigned' }),
      expect.objectContaining({ jobId: 'delivery-delivery-1', attempts: 3 })
    );
  });

  it('re-enqueues with the ARRAY-WRAPPED users shape', async () => {
    const row = staleRow();
    row.notifications.workspace_members.users = [{ id: 'user-1', push_token: 'tok', push_enabled: true }];
    respondStale([row]);
    respondFresh({ status: 'pending', retry_count: 0 });

    await runNotificationOutboxScan();

    expect(queue.add).toHaveBeenCalledWith('deliver-push', expect.objectContaining({ recipient_user_id: 'user-1', push_token: 'tok' }), expect.any(Object));
  });

  it('re-enqueues with the BARE-OBJECT users shape (email)', async () => {
    const row = staleRow({ channel: 'email' });
    row.notifications.workspace_members.users = { id: 'user-1', email: 'a@b.com', email_digest_enabled: true };
    respondStale([row]);
    respondFresh({ status: 'pending', retry_count: 0 });

    await runNotificationOutboxScan();

    expect(queue.add).toHaveBeenCalledWith('deliver-email', expect.objectContaining({ email: 'a@b.com' }), expect.any(Object));
  });

  it('proxy-member recipient is NOT re-enqueued', async () => {
    const row = staleRow();
    row.notifications.workspace_members = { is_proxy: true, users: null };
    respondStale([row]);

    await runNotificationOutboxScan();

    expect(queue.add).not.toHaveBeenCalled();
  });

  it('a delivery with no notification record (deleted) is skipped safely', async () => {
    respondStale([staleRow({ notifications: null })]);

    await expect(runNotificationOutboxScan()).resolves.toMatchObject({ scanned: 1, skipped: 1, enqueued: 0 });
    expect(queue.add).not.toHaveBeenCalled();
  });

  describe('jobs that already exist for the delivery', () => {
    it.each(['waiting', 'active', 'delayed', 'prioritized'])('a %s job is left alone: no second job, no status change', async (state) => {
      const existing = { getState: jest.fn().mockResolvedValue(state), remove: jest.fn() };
      queue.getJob.mockResolvedValue(existing);
      respondStale([staleRow({ status: 'failed' })]);

      const result = await runNotificationOutboxScan();

      expect(result.alreadyQueued).toBe(1);
      expect(queue.getJob).toHaveBeenCalledWith('delivery-delivery-1');
      expect(queue.add).not.toHaveBeenCalled();
      expect(existing.remove).not.toHaveBeenCalled();
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it.each(['completed', 'failed'])('a finished (%s) job still occupies the id, so it is removed before the fresh add', async (state) => {
      const existing = { getState: jest.fn().mockResolvedValue(state), remove: jest.fn().mockResolvedValue(undefined) };
      queue.getJob.mockResolvedValue(existing);
      respondStale([staleRow()]);
      respondFresh({ status: 'pending', retry_count: 3 });

      const result = await runNotificationOutboxScan();

      expect(existing.remove).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(existing.remove.mock.invocationCallOrder[0]).toBeLessThan(queue.add.mock.invocationCallOrder[0]);
      expect(result.enqueued).toBe(1);
    });
  });

  describe('eligibility is re-checked against the CURRENT row', () => {
    it('delivered between selection and enqueue -> not re-sent, not touched', async () => {
      respondStale([staleRow({ status: 'failed' })]);
      respondFresh({ status: 'delivered', retry_count: 1 });

      const result = await runNotificationOutboxScan();

      expect(result.skipped).toBe(1);
      expect(queue.add).not.toHaveBeenCalled();
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it('row vanished -> skipped', async () => {
      respondStale([staleRow()]);
      respondFresh(null);

      await runNotificationOutboxScan();

      expect(queue.add).not.toHaveBeenCalled();
    });

    it('retry budget exhausted since selection -> skipped', async () => {
      respondStale([staleRow()]);
      respondFresh({ status: 'failed', retry_count: MAX_DELIVERY_ATTEMPTS });

      await runNotificationOutboxScan();

      expect(queue.add).not.toHaveBeenCalled();
    });

    it('the selection itself excludes exhausted, in_app and fresh rows', async () => {
      respondStale([]);

      await runNotificationOutboxScan();

      const calls = mockSupabaseInstance.getCalls();
      expect(calls.find((c) => c.method === 'in' && c.args[0] === 'status').args[1]).toEqual(['pending', 'failed']);
      expect(calls.find((c) => c.method === 'neq' && c.args[0] === 'channel').args[1]).toBe('in_app');
      expect(calls.find((c) => c.method === 'lt' && c.args[0] === 'retry_count').args[1]).toBe(MAX_DELIVERY_ATTEMPTS);
    });
  });

  describe('status reset', () => {
    it('failed -> pending, CONDITIONAL on the row still being failed', async () => {
      respondStale([staleRow({ status: 'failed' })]);
      respondFresh({ status: 'failed', retry_count: 2 });
      respondOk();

      await runNotificationOutboxScan();

      const calls = mockSupabaseInstance.getCalls();
      const reset = calls.findIndex((c) => c.method === 'update' && c.args[0]?.status === 'pending');
      expect(reset).toBeGreaterThan(-1);
      const guard = calls.slice(reset).find((c) => c.method === 'eq' && c.args[0] === 'status');
      expect(guard.args[1]).toBe('failed');
    });

    it('already pending -> no needless write', async () => {
      respondStale([staleRow({ status: 'pending' })]);
      respondFresh({ status: 'pending', retry_count: 0 });

      await runNotificationOutboxScan();

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });
  });

  it('enqueue failure for one delivery does not stop the others', async () => {
    respondStale([staleRow({ id: 'd1' }), staleRow({ id: 'd2' })]);
    respondFresh({ status: 'pending', retry_count: 0 });
    respondFresh({ status: 'pending', retry_count: 0 });
    queue.add.mockRejectedValueOnce(new Error('queue down')).mockResolvedValueOnce({ id: 'job-2' });

    const result = await runNotificationOutboxScan();

    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(result.enqueued).toBe(1);
    expect(logger.error).toHaveBeenCalledWith('Failed to re-enqueue stale delivery', expect.objectContaining({ deliveryId: 'd1' }));
  });

  describe('single scanner at a time (scan lock)', () => {
    it('a scan that finds the lock held does nothing at all', async () => {
      await getRedis().set(LOCK_KEY, 'someone-else', 'PX', 60000);

      const result = await runNotificationOutboxScan();

      expect(result).toEqual({ skipped: 'locked' });
      expect(mockSupabaseInstance.getCalls()).toHaveLength(0);
      expect(queue.add).not.toHaveBeenCalled();
      // and it must not steal / release a lock it does not own
      expect(await getRedis().get(LOCK_KEY)).toBe('someone-else');
    });

    it('releases the lock when the scan finishes, so the next tick can run', async () => {
      respondStale([]);

      await runNotificationOutboxScan();

      expect(await getRedis().get(LOCK_KEY)).toBeNull();
    });

    it('releases the lock even when the scan throws', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [staleRow()], error: null });
      getQueue.mockImplementation(() => { throw new Error('queue unavailable'); });

      await expect(runNotificationOutboxScan()).rejects.toThrow('queue unavailable');

      expect(await getRedis().get(LOCK_KEY)).toBeNull();
    });

    it('two overlapping scans: exactly one runs', async () => {
      respondStale([]);

      const [a, b] = await Promise.all([runNotificationOutboxScan(), runNotificationOutboxScan()]);

      const skipped = [a, b].filter((r) => r.skipped === 'locked');
      expect(skipped).toHaveLength(1);
    });
  });
});
