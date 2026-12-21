// src/services/notification_outbox.service.js
//
// Safety net for the notification pipeline: scans for delivery records
// stuck in 'pending' or 'failed' (external channels only) for more than
// 5 minutes and re-enqueues them, closing the gap where a queue.add
// failure would otherwise silently drop a notification.
//
// Duplicate-delivery protections (audit F-04), layered on purpose - none of
// them is sufficient alone:
//   1. One scanner at a time, fleet-wide (Redis lock around the whole scan).
//   2. A stable BullMQ jobId per delivery, shared with the original sender, so
//      the queue itself refuses a second job for the same delivery.
//   3. An explicit look at the existing job: queued/active/delayed -> leave it
//      alone; finished (completed/failed) -> the id is still occupied, so the
//      old job is removed before a fresh one with the same id is added.
//   4. A fresh re-read of the delivery row right before enqueueing, so a
//      delivery that was delivered (or exhausted) since the batch was selected
//      is not re-sent.
//   5. The 'failed' -> 'pending' reset is conditional on the status we read and
//      never touches a row that has moved on (e.g. to 'delivered').

const { supabaseAdmin } = require('../config/supabase');
const { getQueue }      = require('../queues');
const { getRedis }      = require('../config/redis');
const { acquireLock, releaseLock } = require('../utils/redisLock');
const logger             = require('../utils/logger');

// Each sweep re-enqueues with 3 BullMQ attempts, so 9 = ~3 sweeps before giving up.
// Without a cap a permanently failing delivery (e.g. a dead email address) loops forever.
const MAX_DELIVERY_ATTEMPTS = 9;

const STALE_AFTER_MS    = 5 * 60 * 1000;
const SCAN_LOCK_KEY     = 'kith:lock:notification-outbox-scan';
// Longer than a sweep of 50 deliveries ever takes, shorter than the 5-minute cron interval
// so a crashed scanner never blocks more than one tick.
const SCAN_LOCK_TTL_MS  = 4 * 60 * 1000;

// States in which a job for this delivery is still going to run (or is running).
const LIVE_JOB_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);

/** Stable queue identity of one delivery. (BullMQ custom ids may not contain ':'.) */
function deliveryJobId(deliveryId) {
  return `delivery-${deliveryId}`;
}

const JOB_OPTS = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 86400 },
  removeOnFail: { age: 7 * 86400, count: 1000 },
});

async function runNotificationOutboxScan() {
  const redis = getRedis();

  let lockToken;
  try {
    lockToken = await acquireLock(redis, SCAN_LOCK_KEY, SCAN_LOCK_TTL_MS);
  } catch (err) {
    // Fail closed: if we cannot prove we are the only scanner, skip this tick. The next one
    // is 5 minutes away and nothing is lost - the rows stay pending/failed.
    logger.error('Outbox scan could not acquire its lock; skipping this run', { error: err.message });
    return { skipped: 'lock-error' };
  }
  if (!lockToken) {
    logger.info('Outbox scan already running elsewhere; skipping this run');
    return { skipped: 'locked' };
  }

  try {
    return await scanOnce();
  } finally {
    await releaseLock(redis, SCAN_LOCK_KEY, lockToken)
      .catch((err) => logger.warn('Failed to release outbox scan lock', { error: err.message }));
  }
}

async function scanOnce() {
  const staleThreshold = new Date(Date.now() - STALE_AFTER_MS).toISOString();

  const { data: stale } = await supabaseAdmin
    .from('notification_deliveries')
    .select(`
      id, channel, status,
      notification_id,
      notifications(
        id, type, title, body, workspace_id, reference_type, reference_id,
        recipient_id,
        workspace_members!recipient_id(
          is_proxy,
          users:user_id(id, push_token, push_token_platform, push_enabled, email, email_digest_enabled)
        )
      )
    `)
    .in('status', ['pending', 'failed'])
    .neq('channel', 'in_app')
    .lt('created_at', staleThreshold)
    .lt('retry_count', MAX_DELIVERY_ATTEMPTS)
    .order('created_at', { ascending: true })
    .limit(50);

  const result = { scanned: (stale || []).length, enqueued: 0, alreadyQueued: 0, skipped: 0 };
  if (!result.scanned) return result;

  const notificationQueue = getQueue('notification-queue');

  for (const delivery of stale) {
    try {
      const notif = delivery.notifications;
      if (!notif) { result.skipped++; continue; }

      const recipient = notif.workspace_members;
      if (recipient?.is_proxy) { result.skipped++; continue; } // proxy members never get external channels

      const outcome = await requeueDelivery(notificationQueue, delivery, notif, recipient);
      result[outcome]++;
    } catch (err) {
      logger.error('Failed to re-enqueue stale delivery', { deliveryId: delivery.id, error: err.message });
    }
  }

  return result;
}

/** @returns {'enqueued'|'alreadyQueued'|'skipped'} */
async function requeueDelivery(queue, delivery, notif, recipient) {
  const jobId = deliveryJobId(delivery.id);

  // (3) A job for this delivery already exists. Anything still live owns the delivery.
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (LIVE_JOB_STATES.has(state)) return 'alreadyQueued';
    // completed / failed jobs keep their id and would make queue.add a silent no-op.
    await existing.remove();
  }

  // (4) Re-check eligibility against the row as it is NOW, not as it was at selection time.
  const { data: fresh } = await supabaseAdmin
    .from('notification_deliveries')
    .select('status, retry_count')
    .eq('id', delivery.id)
    .maybeSingle();
  if (!fresh || !['pending', 'failed'].includes(fresh.status) || fresh.retry_count >= MAX_DELIVERY_ATTEMPTS) {
    return 'skipped';
  }

  const rawUser = recipient?.users;
  const user    = Array.isArray(rawUser) ? rawUser[0] : rawUser;

  await queue.add(
    `deliver-${delivery.channel}`,
    {
      notification_id:      delivery.notification_id,
      delivery_id:          delivery.id,
      channel:              delivery.channel,
      type:                 notif.type,
      recipient_user_id:    user?.id,
      push_token:           user?.push_token,
      push_token_platform:  user?.push_token_platform,
      push_enabled:         user?.push_enabled,
      email:                user?.email,
      email_digest_enabled: user?.email_digest_enabled,
      title:                notif.title,
      body:                 notif.body,
      reference_type:       notif.reference_type,
      reference_id:         notif.reference_id,
      workspace_id:         notif.workspace_id,
    },
    { ...JOB_OPTS, jobId }
  );

  // (5) Show it as queued again - but only if the row is still in the state we read. A worker
  // that already marked it delivered/skipped must never be dragged back to 'pending'.
  if (fresh.status === 'failed') {
    await supabaseAdmin
      .from('notification_deliveries')
      .update({ status: 'pending' })
      .eq('id', delivery.id)
      .eq('status', 'failed');
  }

  logger.info('Re-enqueued stale notification delivery', { deliveryId: delivery.id, channel: delivery.channel });
  return 'enqueued';
}

module.exports = { runNotificationOutboxScan, deliveryJobId, JOB_OPTS, MAX_DELIVERY_ATTEMPTS };
