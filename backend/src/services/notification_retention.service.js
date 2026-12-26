// src/services/notification_retention.service.js
//
// Notification retention (audit F-07).
//
// There is no product or compliance retention requirement in this repository, so no period
// is baked in. The job is OFF unless NOTIFICATION_RETENTION_DAYS is set to an integer >= 30
// (the floor stops a typo like "3" from wiping a user's recent inbox). Operators choose the
// period; see audit/feature-audits/notifications/NOTIFICATIONS_REMEDIATION_REPORT.md.
//
// Safety rules:
//   - only notifications OLDER than the cutoff are considered;
//   - a notification that still has a delivery the outbox could retry (pending, or failed with
//     attempts left) is never deleted - it is needed for correct retry processing;
//   - deleting a notification cascades to its notification_deliveries rows (FK ON DELETE CASCADE),
//     so there is no orphaning and no separate delete ordering to get wrong;
//   - work is done in bounded batches, oldest first, so a first run on a large table cannot hold
//     long locks or run unbounded.

const { supabaseAdmin } = require('../config/supabase');
const { MAX_DELIVERY_ATTEMPTS } = require('./notification_outbox.service');
const logger = require('../utils/logger');

const MIN_RETENTION_DAYS = 30;
// Ids travel in the request URL (`.in(...)`), so the batch is kept small: 500 uuids is ~18 KB
// of query string, more than hosted API gateways can be relied on to accept.
const BATCH_SIZE = 100;
const MAX_BATCHES_PER_RUN = 100;

/** @returns {number|null} retention in days, or null when retention is disabled/misconfigured */
function getRetentionDays(env = process.env) {
  const raw = env.NOTIFICATION_RETENTION_DAYS;
  if (raw === undefined || raw === '') return null;
  const days = /^\d{1,5}$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS) {
    logger.warn('NOTIFICATION_RETENTION_DAYS ignored: must be an integer >= ' + MIN_RETENTION_DAYS, { value: raw });
    return null;
  }
  return days;
}

async function runNotificationRetention({ retentionDays = getRetentionDays(), now = Date.now() } = {}) {
  if (!retentionDays) return { skipped: 'disabled', deleted: 0 };

  const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  let deleted = 0;
  let retained = 0;

  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
    const { data: candidates, error } = await supabaseAdmin
      .from('notifications')
      .select('id')
      .lt('created_at', cutoff)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      // Rows already kept stay at the front of the ordering (deleted ones vanish), so
      // skipping past them reaches the expired rows behind a block of protected ones.
      .range(retained, retained + BATCH_SIZE - 1);
    if (error) throw new Error(error.message);
    if (!candidates?.length) break;

    const ids = candidates.map((n) => n.id);

    // Deliveries the outbox may still act on keep their notification alive. Mirrors the
    // outbox's own selection: external channels, pending/failed, attempts left.
    const { data: live, error: liveErr } = await supabaseAdmin
      .from('notification_deliveries')
      .select('notification_id')
      .in('notification_id', ids)
      .in('status', ['pending', 'failed'])
      .neq('channel', 'in_app')
      .lt('retry_count', MAX_DELIVERY_ATTEMPTS);
    if (liveErr) throw new Error(liveErr.message);

    const protectedIds = new Set((live || []).map((d) => d.notification_id));
    const deletable = ids.filter((id) => !protectedIds.has(id));
    retained += protectedIds.size;

    if (deletable.length) {
      const { error: delErr } = await supabaseAdmin.from('notifications').delete().in('id', deletable);
      if (delErr) throw new Error(delErr.message);
      deleted += deletable.length;
    }

    if (candidates.length < BATCH_SIZE) break;
  }

  logger.info('Notification retention run complete', { retentionDays, deleted, retained });
  return { deleted, retained, cutoff };
}

module.exports = { runNotificationRetention, getRetentionDays, MIN_RETENTION_DAYS };
