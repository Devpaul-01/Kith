// services/pushDevice.ts
//
// Orchestrates push for THIS device: permission -> FCM token -> backend,
// and the reverse. UI code (usePushNotifications) and the logout path call
// these; the lower-level pieces live in firebase.ts / pushRegistration.ts.
//
// The backend stores a single push token per account, so:
//  * enabling on a device moves notifications to that device;
//  * a device only ever (re-)registers itself if the user enabled push on it
//    (see syncDeviceToken), never merely because the account flag is on.

import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import {
  getPermission, requestPermission, getPushToken, deletePushToken, getPushSupport,
} from '@/services/firebase';
import {
  readRegistration, readRegistrationFor, writeRegistration, clearRegistration, needsSync,
} from '@/services/pushRegistration';

export type EnableResult =
  | { status: 'enabled' }
  | { status: 'denied' }      // blocked in the browser; only the user can undo that in site settings
  | { status: 'dismissed' };  // the prompt was closed without an answer

/**
 * Turn push on for this device. MUST be called directly from a click handler:
 * the permission prompt is the very first thing awaited, so the browser still
 * sees the user gesture.
 */
export async function enableOnThisDevice(userId: string): Promise<EnableResult> {
  let permission = getPermission();
  if (permission === 'default') permission = await requestPermission();
  if (permission === 'denied') return { status: 'denied' };
  if (permission !== 'granted') return { status: 'dismissed' };

  const token = await getPushToken();
  await authService.registerPushToken(token, 'web');
  writeRegistration({ userId, token, syncedAt: Date.now() });
  return { status: 'enabled' };
}

/** Best-effort local + server cleanup of this device's token. Never throws. */
export async function releaseThisDevice(): Promise<void> {
  const registration = readRegistration();
  if (!registration) return; // push was never enabled here: nothing to do, nothing loaded

  await Promise.allSettled([
    authService.unregisterPushToken(registration.token),
    deletePushToken(),
  ]);
  clearRegistration();
}

/**
 * Turn push off. The account preference is the source of truth, so it must
 * succeed (and may throw); the device cleanup after it is best effort.
 */
export async function disableOnThisDevice(): Promise<void> {
  await authService.updateNotificationPrefs({ push_enabled: false });
  await releaseThisDevice();
}

export type SyncResult = 'skipped' | 'unchanged' | 'registered' | 'failed';

/**
 * Keeps the backend's copy of this device's token current: handles FCM
 * token rotation, and re-sends periodically which also heals a token the
 * backend dropped as dead. Runs silently on app start and never prompts.
 */
export async function syncDeviceToken(userId: string, accountPushEnabled: boolean): Promise<SyncResult> {
  if (!accountPushEnabled) return 'skipped';

  // Only a device the user enabled push on may register itself.
  const registration = readRegistrationFor(userId);
  if (!registration) return 'skipped';

  if (getPermission() !== 'granted') return 'skipped'; // revoked in browser settings; UI explains
  if ((await getPushSupport()) !== 'supported') return 'skipped';

  try {
    const token = await getPushToken();
    if (!needsSync(registration, token)) return 'unchanged';
    await authService.registerPushToken(token, 'web');
    writeRegistration({ userId, token, syncedAt: Date.now() });
    return 'registered';
  } catch {
    return 'failed'; // transient; the next app start retries
  }
}

/** Logout hook: runs while the session is still valid, bounded so it can't stall sign-out. */
export async function releaseForLogout(timeoutMs = 4000): Promise<void> {
  if (!useAuthStore.getState().session) return;
  await Promise.race([
    releaseThisDevice(),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
