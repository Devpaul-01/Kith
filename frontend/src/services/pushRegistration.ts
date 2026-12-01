// services/pushRegistration.ts
//
// Remembers which FCM token THIS browser last registered with the backend,
// and for which user. It answers two questions without a network call:
//   1. "Did this device register push for the signed-in user?" The backend
//      keeps a single token per account, so a device must never re-register
//      itself unless the user enabled push on it, or it would silently steal
//      notifications from the device they actually chose.
//   2. "Does the token need to be sent to the backend again?" (it rotated,
//      or it has been a while; the periodic re-send also heals a token the
//      backend dropped because FCM reported it dead).
//
// Holds a push token only (an opaque FCM registration id, no financial data).
// Keyed by user so a shared browser never reuses another account's record.

const STORAGE_KEY = 'kith.push.registration';

/** Re-send an unchanged token at most this often. */
export const RESYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface PushRegistration {
  userId: string;
  token: string;
  syncedAt: number;
}

export function readRegistration(): PushRegistration | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<PushRegistration>;
    if (typeof r.userId === 'string' && typeof r.token === 'string' && typeof r.syncedAt === 'number') {
      return { userId: r.userId, token: r.token, syncedAt: r.syncedAt };
    }
  } catch { /* corrupt or storage unavailable: treat as none */ }
  return null;
}

/** The registration for this user, or null if absent / belonging to someone else. */
export function readRegistrationFor(userId: string): PushRegistration | null {
  const r = readRegistration();
  return r && r.userId === userId ? r : null;
}

export function writeRegistration(reg: PushRegistration): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(reg)); } catch { /* private mode / quota */ }
}

export function clearRegistration(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

/** Whether `currentToken` must be (re)sent to the backend. */
export function needsSync(reg: PushRegistration | null, currentToken: string, now: number = Date.now()): boolean {
  if (!reg) return true;
  if (reg.token !== currentToken) return true;
  return now - reg.syncedAt >= RESYNC_INTERVAL_MS;
}
