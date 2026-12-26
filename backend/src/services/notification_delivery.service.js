// src/services/notification_delivery.service.js
//
// Distinct from services/notification.service.js (which decides *what*
// to send and enqueues the delivery job) and from
// services/notification_inbox.service.js (which lets a recipient read
// their own inbox) — this module actually delivers one job's payload via
// push or email, including idempotency, retry bookkeeping, and
// token-rotation checks.

const { supabaseAdmin } = require('../config/supabase');
const { getMessaging }  = require('../config/firebase');
const { getResend }     = require('../config/resend');
const { getRedis }       = require('../config/redis');
const { acquireLock, releaseLock } = require('../utils/redisLock');
const logger            = require('../utils/logger');

// title/body ultimately originate from user-controlled strings (container
// names, task titles, admin announcement text — see
// notification.service.js's renderTemplate) and must be escaped before
// interpolation into HTML email bodies.
function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// FCM says the registration token itself is dead (app uninstalled, site data
// cleared, permission revoked, token expired after long inactivity). Retrying
// can never succeed, so these are handled by dropping the token rather than
// re-throwing. Deliberately narrow: 'messaging/invalid-argument' also covers
// payload problems and must keep retrying/alerting.
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function isDeadTokenError(err) {
  return DEAD_TOKEN_CODES.has(err?.code) || DEAD_TOKEN_CODES.has(err?.errorInfo?.code);
}

// Longer than any single FCM/Resend call, short enough that a crashed worker's lock
// clears before the outbox (5-minute cadence) looks at the delivery again.
const DELIVERY_LOCK_TTL_MS = 2 * 60 * 1000;
const deliveryLockKey = (deliveryId) => `kith:lock:notification-delivery:${deliveryId}`;

/**
 * Sends one delivery job. A per-delivery Redis lock is taken BEFORE the idempotency read,
 * so two workers handed the same delivery (a stalled job re-run while the original is
 * still talking to FCM, or a pre-jobId job left in the queue across a deploy) cannot both
 * pass the "not yet delivered" check and both send. The loser returns without sending;
 * if the winner fails, BullMQ retries and the outbox remain the recovery paths.
 */
async function deliverNotification(jobData) {
  const { delivery_id } = jobData;
  let redis = null;
  let token = null;
  try {
    redis = getRedis();
    token = await acquireLock(redis, deliveryLockKey(delivery_id), DELIVERY_LOCK_TTL_MS);
    if (!token) {
      logger.warn('Delivery already being processed by another worker, skipping', { delivery_id });
      return;
    }
  } catch (err) {
    // Redis trouble must not stop notifications; DB-level idempotency below still applies.
    logger.warn('Delivery lock unavailable, continuing without it', { delivery_id, error: err.message });
    redis = null;
  }

  try {
    await sendDelivery(jobData);
  } finally {
    if (redis && token) {
      await releaseLock(redis, deliveryLockKey(delivery_id), token)
        .catch((err) => logger.warn('Failed to release delivery lock', { delivery_id, error: err.message }));
    }
  }
}

async function sendDelivery(jobData) {
  const {
    notification_id, delivery_id, channel, type,
    recipient_user_id, push_token, push_token_platform, push_enabled,
    email, email_digest_enabled, title, body, reference_type, reference_id, workspace_id,
  } = jobData;

  // Idempotency check
  const { data: deliveryCheck } = await supabaseAdmin
    .from('notification_deliveries').select('status').eq('id', delivery_id).maybeSingle();

  if (deliveryCheck?.status === 'delivered') {
    logger.info('Notification already delivered, skipping', { delivery_id });
    return;
  }

  const { data: current } = await supabaseAdmin
    .from('notification_deliveries').select('retry_count').eq('id', delivery_id).single();
  await supabaseAdmin
    .from('notification_deliveries')
    .update({ last_attempt_at: new Date().toISOString(), retry_count: (current?.retry_count || 0) + 1 })
    .eq('id', delivery_id);

  try {
    if (channel === 'push') {
      const messaging = getMessaging();
      if (!messaging || !push_token || !push_enabled) {
        // Say why. A bare 'skipped' is indistinguishable from "working as
        // intended", which is how a missing FIREBASE_SERVICE_ACCOUNT on the
        // worker can hide for weeks.
        const reason = !messaging ? 'firebase-not-configured: FIREBASE_SERVICE_ACCOUNT missing or invalid on the worker'
          : !push_enabled ? 'push-disabled: user has push turned off'
          : 'no-device-token: user has no registered device';
        logger.warn('Push skipped', { delivery_id, notification_id, reason });
        await supabaseAdmin.from('notification_deliveries').update({ status: 'skipped', error_message: reason }).eq('id', delivery_id).neq('status', 'delivered');
        return;
      }

      // Verify token hasn't rotated since job was queued
      if (recipient_user_id) {
        const { data: user } = await supabaseAdmin.from('users').select('push_token').eq('id', recipient_user_id).single();
        if (user?.push_token !== push_token) {
          await supabaseAdmin.from('notification_deliveries').update({ status: 'skipped', error_message: 'token-rotated: device token changed after this was queued' }).eq('id', delivery_id).neq('status', 'delivered');
          return;
        }
      }

      await messaging.send({
        token: push_token,
        notification: { title, body },
        data: {
          // `type` lets the client pick the sub-page (tasks vs ledger) exactly as
          // the in-app notification list does; see frontend utils/notificationLink.
          type:           type           || '',
          reference_type: reference_type || '',
          reference_id:   reference_id   || '',
          workspace_id:   workspace_id   || '',
          notification_id: String(notification_id),
        },
        ...(push_token_platform === 'web'
          ? { webpush: { notification: { icon: '/icons/icon-192.png' } } }
          : {}),
      });

    } else if (channel === 'email') {
      const resend = getResend();

      // Bug fix: this previously only checked that Resend was configured
      // and that an email address existed — it never checked the
      // recipient's own email_digest_enabled preference, so a user who
      // turned email notifications off in Settings still received an
      // email for every dispute, announcement, contribution, etc. This
      // mirrors the push branch above, which correctly gates on
      // push_enabled. `=== false` (not `!email_digest_enabled`) is
      // deliberate: a null/undefined value (e.g. a user row from before
      // this column existed) fails open to "send" rather than silently
      // going quiet for every existing user.
      if (!resend || !email || email_digest_enabled === false) {
        await supabaseAdmin.from('notification_deliveries').update({ status: 'skipped' }).eq('id', delivery_id).neq('status', 'delivered');
        return;
      }

      await resend.emails.send({
        from:    process.env.EMAIL_FROM || 'Kith <noreply@kith.app>',
        to:      email,
        subject: title,
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px">
            <h2 style="color:#1a1a1a">${escapeHtml(title)}</h2>
            <p style="color:#444;font-size:16px">${escapeHtml(body)}</p>
            <hr style="border:1px solid #eee;margin:20px 0">
            <p style="color:#888;font-size:12px">Kith — Family Finance Coordinator</p>
          </div>
        `,
      });
    }

    await supabaseAdmin
      .from('notification_deliveries')
      .update({ status: 'delivered', delivered_at: new Date().toISOString() })
      .eq('id', delivery_id);

    logger.info('Notification delivered', { channel, delivery_id, notification_id });

  } catch (err) {
    await supabaseAdmin
      .from('notification_deliveries')
      .update({ status: 'failed', error_message: err.message?.slice(0, 500) })
      .eq('id', delivery_id)
      .neq('status', 'delivered'); // a late failure must never undo a successful delivery

    if (channel === 'push' && isDeadTokenError(err)) {
      // Scoped to this user AND this exact token: if the client has already
      // registered a fresh token, that one must not be wiped. push_enabled
      // (the user's preference) is left alone so the client can silently
      // re-register on its next visit.
      let query = supabaseAdmin
        .from('users')
        .update({ push_token: null, push_token_platform: null, updated_at: new Date().toISOString() })
        .eq('push_token', push_token);
      if (recipient_user_id) query = query.eq('id', recipient_user_id);
      const { error: clearError } = await query;
      if (clearError) logger.warn('Failed to clear dead push token', { delivery_id, error: clearError.message });

      logger.warn('Dropped dead FCM push token', { delivery_id, code: err.code || err.errorInfo?.code });
      return; // not retryable
    }

    throw err; // Re-throw so BullMQ retries
  }
}

module.exports = { deliverNotification };
