// tests/integration/workers/notification_outbox.concurrency.test.js
//
// F-04 against REAL infrastructure: a real BullMQ queue on real Redis, real Redis
// locks and real Postgres rows. Only FCM is mocked (nothing may ever really send).
// A mocked queue cannot prove deduplication, so none of these tests mock it.

const { Worker } = require('bullmq');
const { runNotificationOutboxScan, deliveryJobId } = require('../../../src/services/notification_outbox.service');
const { deliverNotification } = require('../../../src/services/notification_delivery.service');
const notificationService = require('../../../src/services/notification.service');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { getRedis } = require('../../../src/config/redis');
const { getQueue } = require('../../../src/queues');
const { __mockMessagingSend } = require('../../mocks/firebase.mock');
const { seedWorkspaceWithAdmin, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildNotification, buildNotificationDelivery } = require('../../fixtures/factories');

const SCAN_LOCK_KEY = 'kith:lock:notification-outbox-scan';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('F-04 — outbox + queue + worker against real Redis/BullMQ', () => {
  const seededWorkspaceIds = [];
  const trackedJobIds = new Set();
  const workers = [];
  const queue = getQueue('notification-queue');

  beforeEach(async () => {
    __mockMessagingSend.mockClear();
    await getRedis().del(SCAN_LOCK_KEY);
  });

  afterEach(async () => {
    while (workers.length) await workers.pop().close(true).catch(() => {});
  });

  afterAll(async () => {
    for (const id of trackedJobIds) {
      const job = await queue.getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    for (const id of seededWorkspaceIds) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
  });

  async function seedStale({ status = 'pending', channel = 'push', ageMinutes = 10, retryCount = 0 } = {}) {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin);
    seededWorkspaceIds.push(workspace.id);
    await supabaseAdmin.from('users').update({ push_token: 'tok-1', push_enabled: true, push_token_platform: 'android' }).eq('id', user.id);

    const notif = buildNotification({ recipient_id: member.id, workspace_id: workspace.id, title: 'T', body: 'B' });
    await supabaseAdmin.from('notifications').insert(notif);
    const delivery = buildNotificationDelivery({
      notification_id: notif.id, channel, status, retry_count: retryCount,
      created_at: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
    });
    await supabaseAdmin.from('notification_deliveries').insert(delivery);
    trackedJobIds.add(deliveryJobId(delivery.id));
    return { workspace, user, member, notif, delivery, jobId: deliveryJobId(delivery.id) };
  }

  const deliveryRow = async (id) =>
    (await supabaseAdmin.from('notification_deliveries').select('status, retry_count').eq('id', id).single()).data;

  /** Number of jobs in the queue (any state) that are for this delivery. */
  async function jobsFor(deliveryId) {
    const jobs = await queue.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed', 'prioritized'], 0, -1);
    return jobs.filter((j) => j.data?.delivery_id === deliveryId);
  }

  it('two consecutive scans leave exactly ONE job for the delivery', async () => {
    const { delivery, jobId } = await seedStale();

    const first  = await runNotificationOutboxScan();
    const second = await runNotificationOutboxScan();

    expect(first.enqueued).toBeGreaterThanOrEqual(1);
    expect(await jobsFor(delivery.id)).toHaveLength(1);
    expect((await queue.getJob(jobId)).id).toBe(jobId);
    expect(second.alreadyQueued).toBeGreaterThanOrEqual(1);
  });

  it('many CONCURRENT scans: one job, and all but one scanner back off', async () => {
    const { delivery } = await seedStale();

    const results = await Promise.all(Array.from({ length: 6 }, () => runNotificationOutboxScan()));

    expect(results.filter((r) => r.skipped === 'locked').length).toBe(5);
    expect(await jobsFor(delivery.id)).toHaveLength(1);
  });

  it('the QUEUE ALONE refuses duplicates: two adds with the delivery job id -> one job (no lock involved)', async () => {
    const { delivery, jobId } = await seedStale();
    const data = { delivery_id: delivery.id, channel: 'push' };

    await Promise.all([queue.add('deliver-push', data, { jobId }), queue.add('deliver-push', data, { jobId })]);
    await queue.add('deliver-push', data, { jobId });

    expect(await jobsFor(delivery.id)).toHaveLength(1);
  });

  it('sender and outbox share one identity: a freshly sent delivery that goes stale is not queued twice', async () => {
    const { workspace, member } = await seedStale();
    await notificationService.send({
      type: 'task_assigned', workspaceId: workspace.id, recipientIds: [member.id],
      referenceType: 'task', referenceId: member.id, variables: { actor: 'A', task: 'Dishes' },
    });
    const { data: notifs } = await supabaseAdmin.from('notifications').select('id').eq('recipient_id', member.id).eq('type', 'task_assigned');
    const { data: deliveries } = await supabaseAdmin.from('notification_deliveries').select('id, channel').eq('notification_id', notifs[0].id);
    const push = deliveries.find((d) => d.channel === 'push');
    if (!push) return; // user prefs gave no push channel; nothing to dedupe
    trackedJobIds.add(deliveryJobId(push.id));
    await supabaseAdmin.from('notification_deliveries').update({ created_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq('id', push.id);

    await runNotificationOutboxScan();

    expect(await jobsFor(push.id)).toHaveLength(1);
  });

  it('a delivery whose job is ACTIVE (being processed) is not re-enqueued', async () => {
    const { delivery } = await seedStale();
    let release;
    const gate = new Promise((r) => { release = r; });
    let started;
    const startedP = new Promise((r) => { started = r; });
    workers.push(new Worker('notification-queue', async (job) => {
      if (job.data?.delivery_id === delivery.id) { started(); await gate; }
    }, { connection: getRedis().duplicate() }));

    await queue.add('deliver-push', { delivery_id: delivery.id, channel: 'push' }, { jobId: deliveryJobId(delivery.id) });
    await startedP;
    expect(await (await queue.getJob(deliveryJobId(delivery.id))).getState()).toBe('active');

    const result = await runNotificationOutboxScan();

    expect(result.alreadyQueued).toBeGreaterThanOrEqual(1);
    expect(await jobsFor(delivery.id)).toHaveLength(1);
    release();
    await sleep(100);
  });

  it('a delivery that COMPLETES between selection and enqueue is not re-sent and keeps its status', async () => {
    const { delivery } = await seedStale({ status: 'failed' });
    const realGetJob = queue.getJob.bind(queue);
    const spy = jest.spyOn(queue, 'getJob').mockImplementation(async (id) => {
      if (id === deliveryJobId(delivery.id)) {
        // the worker finishes right after the outbox selected the row
        await supabaseAdmin.from('notification_deliveries').update({ status: 'delivered', delivered_at: new Date().toISOString() }).eq('id', delivery.id);
      }
      return realGetJob(id);
    });

    const result = await runNotificationOutboxScan();
    spy.mockRestore();

    expect(result.skipped).toBeGreaterThanOrEqual(1);
    expect(await jobsFor(delivery.id)).toHaveLength(0);
    expect((await deliveryRow(delivery.id)).status).toBe('delivered');
  });

  it('a delivery that was already delivered is never selected', async () => {
    const { delivery } = await seedStale({ status: 'delivered' });

    await runNotificationOutboxScan();

    expect(await jobsFor(delivery.id)).toHaveLength(0);
    expect((await deliveryRow(delivery.id)).status).toBe('delivered');
  });

  it('a delivery past its retry budget is left alone', async () => {
    const { delivery } = await seedStale({ status: 'failed', retryCount: 9 });

    await runNotificationOutboxScan();

    expect(await jobsFor(delivery.id)).toHaveLength(0);
  });

  it('a job that FAILED permanently still occupies its id: the outbox clears it and queues a fresh one', async () => {
    const { delivery, jobId } = await seedStale({ status: 'failed' });
    const failing = new Worker('notification-queue', async (job) => {
      if (job.data?.delivery_id === delivery.id) throw new Error('boom');
    }, { connection: getRedis().duplicate() });
    workers.push(failing);
    const failed = new Promise((resolve) => failing.on('failed', (job) => job?.id === jobId && resolve()));
    await queue.add('deliver-push', { delivery_id: delivery.id, channel: 'push' }, { jobId, attempts: 1 });
    await failed;
    await failing.close(true); // stop consuming so the new job stays observable
    workers.length = 0;
    expect(await (await queue.getJob(jobId)).getState()).toBe('failed');

    // sanity: plain queue.add with that id would be a silent no-op - exactly the trap
    await queue.add('deliver-push', { delivery_id: delivery.id, channel: 'push' }, { jobId });
    expect(await (await queue.getJob(jobId)).getState()).toBe('failed');

    const result = await runNotificationOutboxScan();

    expect(result.enqueued).toBeGreaterThanOrEqual(1);
    expect(await (await queue.getJob(jobId)).getState()).toBe('waiting');
    expect(await jobsFor(delivery.id)).toHaveLength(1);
    expect((await deliveryRow(delivery.id)).status).toBe('pending'); // reset from failed
  });

  it('a crashed scanner does not block forever: its lock expires', async () => {
    await getRedis().set(SCAN_LOCK_KEY, 'dead-scanner', 'PX', 300);
    expect(await runNotificationOutboxScan()).toEqual({ skipped: 'locked' });

    await sleep(400);

    const result = await runNotificationOutboxScan();
    expect(result).toHaveProperty('scanned'); // a real scan ran, not a lock-skip
    expect(result.skipped).not.toBe('locked');
  });

  describe('worker side: no duplicate external delivery', () => {
    const jobDataFor = (t, extra = {}) => ({
      notification_id: t.notif.id, delivery_id: t.delivery.id, channel: 'push',
      recipient_user_id: t.user.id, push_token: 'tok-1', push_token_platform: 'android', push_enabled: true,
      title: 'T', body: 'B', type: 'task_assigned', workspace_id: t.workspace.id, ...extra,
    });

    it('the same delivery handed to two workers at once is sent exactly once', async () => {
      const t = await seedStale();
      __mockMessagingSend.mockImplementation(() => sleep(150).then(() => ({ successCount: 1 })));

      await Promise.all([deliverNotification(jobDataFor(t)), deliverNotification(jobDataFor(t))]);

      expect(__mockMessagingSend).toHaveBeenCalledTimes(1);
      expect((await deliveryRow(t.delivery.id)).status).toBe('delivered');
      __mockMessagingSend.mockImplementation(() => Promise.resolve({ successCount: 1 }));
    });

    it('re-delivering an already delivered notification (retry / outbox / stalled re-run) sends nothing', async () => {
      const t = await seedStale();
      await deliverNotification(jobDataFor(t));
      await deliverNotification(jobDataFor(t));
      await deliverNotification(jobDataFor(t));

      expect(__mockMessagingSend).toHaveBeenCalledTimes(1);
    });

    it('send failure -> failed + re-thrown for BullMQ; a retry then succeeds and is sent once', async () => {
      const t = await seedStale();
      __mockMessagingSend.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 'messaging/unavailable' }));

      await expect(deliverNotification(jobDataFor(t))).rejects.toThrow('unavailable');
      expect((await deliveryRow(t.delivery.id)).status).toBe('failed');
      expect((await deliveryRow(t.delivery.id)).retry_count).toBe(1);

      await deliverNotification(jobDataFor(t)); // BullMQ retry
      await deliverNotification(jobDataFor(t)); // a stray duplicate

      expect(__mockMessagingSend).toHaveBeenCalledTimes(2); // 1 failed attempt + 1 success, never 3
      expect((await deliveryRow(t.delivery.id)).status).toBe('delivered');
    });

    it('a late failure can never overwrite a delivered status', async () => {
      const t = await seedStale();
      __mockMessagingSend.mockImplementationOnce(async () => {
        // another worker marks it delivered while this one is still talking to FCM
        await supabaseAdmin.from('notification_deliveries').update({ status: 'delivered' }).eq('id', t.delivery.id);
        throw Object.assign(new Error('timeout'), { code: 'messaging/internal-error' });
      });

      await expect(deliverNotification(jobDataFor(t))).rejects.toThrow('timeout');

      expect((await deliveryRow(t.delivery.id)).status).toBe('delivered');
    });

    it('releases the delivery lock afterwards, so a legitimate retry is not blocked', async () => {
      const t = await seedStale();
      await deliverNotification(jobDataFor(t));

      expect(await getRedis().get(`kith:lock:notification-delivery:${t.delivery.id}`)).toBeNull();
    });
  });
});
