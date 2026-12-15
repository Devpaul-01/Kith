// src/services/push_test.service.js
//
// "Send me a test notification": pushes one message straight to the caller's
// registered device through FCM, in the request (no queue), and reports what
// happened. When push is silently not arriving, this tells you which link in
// the chain is broken instead of leaving you guessing:
//
//   stage            meaning
//   ───────────────  ─────────────────────────────────────────────────────────
//   server_config    the backend has no usable FIREBASE_SERVICE_ACCOUNT
//   preference       the account's push switch is off
//   registration     this account has no device token stored
//   fcm              Firebase accepted or rejected the message (see `code`)
//
// It never throws for a delivery problem: the answer is the diagnosis.

const { supabaseAdmin } = require('../config/supabase');
const { getMessaging }  = require('../config/firebase');
const logger            = require('../utils/logger');

// FCM error code -> what it means for the person debugging this.
const FCM_HINTS = {
  'messaging/registration-token-not-registered':
    'Firebase no longer recognises this device (app reinstalled or site data cleared). The stale token was removed: turn push off and on again in your profile to register this device afresh.',
  'messaging/invalid-registration-token':
    'The stored device token is malformed. It was removed: turn push off and on again in your profile.',
  'messaging/mismatched-credential':
    'The web app and the server use different Firebase projects. VITE_FIREBASE_* (frontend) and FIREBASE_SERVICE_ACCOUNT (backend) must come from the same Firebase project.',
  'messaging/sender-id-mismatch':
    'The device token was created for a different Firebase project than the server’s. VITE_FIREBASE_MESSAGING_SENDER_ID and the service account must belong to the same project.',
  'messaging/third-party-auth-error':
    'The push service rejected the web push credentials. Check VITE_FIREBASE_VAPID_KEY matches the Web Push certificate of the same Firebase project, then re-enable push.',
  'messaging/authentication-error':
    'Firebase rejected the server credentials. Check FIREBASE_SERVICE_ACCOUNT is a valid, current key and that the Firebase Cloud Messaging API is enabled for the project.',
  'messaging/invalid-argument':
    'Firebase rejected the message payload or token. Turn push off and on again to register a fresh token.',
  'messaging/quota-exceeded':
    'Firebase is rate limiting this project. Try again in a minute.',
  'messaging/server-unavailable':
    'Firebase is temporarily unavailable. Try again in a minute.',
};

const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function fail(stage, code, message, extra = {}) {
  return { ok: false, stage, code, message, ...extra };
}

const MAX_DELAY_SECONDS = 30;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ userId: string, delaySeconds?: number, sleep?: (ms: number) => Promise<void> }} args
 *   delaySeconds: wait this long (after the checks, before sending) so the
 *   tester can switch away from Kith. An open, visible Kith window gets an
 *   in-app alert instead of a system notification, so a test sent while you
 *   are looking at the app doesn't show what a real background push does.
 * @returns {Promise<{ ok: true, platform: string } | { ok: false, stage: string, code: string, message: string }>}
 */
async function sendTestPush({ userId, delaySeconds = 0, sleep = defaultSleep }) {
  const messaging = getMessaging();
  if (!messaging) {
    return fail(
      'server_config', 'server-not-configured',
      'The server has no Firebase credentials, so it cannot send push. Set FIREBASE_SERVICE_ACCOUNT on the backend (and on the worker, if it runs separately) and restart.',
    );
  }

  const { data: user, error } = await supabaseAdmin
    .from('users')
    .select('push_token, push_token_platform, push_enabled')
    .eq('id', userId)
    .single();
  if (error) throw new Error(error.message);

  if (!user?.push_enabled) {
    return fail('preference', 'push-disabled', 'Push notifications are switched off for your account. Turn them on in your profile first.');
  }
  if (!user.push_token) {
    return fail('registration', 'no-device-token', 'No device is registered for push. Turn push off and on again in your profile on the device you want to use.');
  }

  const wait = Math.min(Math.max(Math.trunc(Number(delaySeconds)) || 0, 0), MAX_DELAY_SECONDS);
  if (wait > 0) await sleep(wait * 1000);

  try {
    const messageId = await messaging.send({
      token: user.push_token,
      notification: { title: 'Kith test notification', body: 'Push is working on this device.' },
      data: { type: '', reference_type: '', reference_id: '', workspace_id: '', notification_id: 'test' },
      ...(user.push_token_platform === 'web'
        ? { webpush: { notification: { icon: '/icons/icon-192.png' } } }
        : {}),
    });
    return { ok: true, platform: user.push_token_platform || 'unknown', message_id: messageId };
  } catch (err) {
    const code = err?.code || err?.errorInfo?.code || 'unknown';
    logger.warn('Test push failed', { userId, code, error: err?.message });

    if (DEAD_TOKEN_CODES.has(code)) {
      await supabaseAdmin
        .from('users')
        .update({ push_token: null, push_token_platform: null, updated_at: new Date().toISOString() })
        .eq('id', userId)
        .eq('push_token', user.push_token);
    }

    return fail('fcm', code, FCM_HINTS[code] || `Firebase returned an error (${code}): ${String(err?.message || '').slice(0, 300)}`);
  }
}

module.exports = { sendTestPush, MAX_DELAY_SECONDS };
