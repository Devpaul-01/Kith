// pwa/pushPrompt.ts - decides when to ask "turn on notifications?".
//
// Browsers only show their permission dialog in response to a tap, so this
// only decides when to show OUR card; the card's button opens the dialog.
// The card must never nag, so asking backs off:
//
//   never shown            -> show (first sign-in on this device, i.e. right after registering)
//   shown, then ignored    -> ask again after a day (they closed the app mid-decision)
//   "Not now"              -> wait 3, then 7, then 14, then 30 days; after that, never again
//   blocked / already on   -> never (the Profile switch stays available)

const KEY = 'kith.push.prompt';

const DAY = 24 * 60 * 60 * 1000;
/** Re-ask after the card was shown but neither accepted nor dismissed. */
export const IGNORED_RETRY_MS = DAY;
/** Wait after the 1st, 2nd, 3rd, 4th "Not now". A 5th dismissal ends the asking. */
export const DISMISS_BACKOFF_MS = [3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY] as const;

export interface PushPromptState {
  userId: string;
  /** When the card was last put on screen. */
  lastShownAt: number | null;
  /** When the user last tapped "Not now". */
  dismissedAt: number | null;
  dismissals: number;
}

export interface PushPromptContext {
  /** From usePushNotifications(). */
  support: string;
  permission: string;
  /** Push is on for the account AND this device is registered. */
  enabled: boolean;
  state: PushPromptState | null;
  now: number;
}

export function shouldAskForPush(c: PushPromptContext): boolean {
  if (c.support !== 'supported') return false;     // unsupported, not configured, iOS-not-installed, still checking
  if (c.permission !== 'default') return false;    // 'denied': never; 'granted': the Profile switch handles setup
  if (c.enabled) return false;

  const s = c.state;
  if (!s || s.lastShownAt === null) return true;

  if (s.dismissedAt !== null && s.dismissedAt >= s.lastShownAt) {
    if (s.dismissals > DISMISS_BACKOFF_MS.length) return false;
    return c.now - s.dismissedAt >= DISMISS_BACKOFF_MS[s.dismissals - 1];
  }
  return c.now - s.lastShownAt >= IGNORED_RETRY_MS;
}

export function readPushPromptState(userId: string): PushPromptState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<PushPromptState>;
    if (r.userId !== userId) return null; // a shared browser must not inherit someone else's history
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      userId,
      lastShownAt: num(r.lastShownAt),
      dismissedAt: num(r.dismissedAt),
      dismissals: num(r.dismissals) ?? 0,
    };
  } catch { return null; }
}

function write(state: PushPromptState): void {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode / quota */ }
}

const blank = (userId: string): PushPromptState => ({ userId, lastShownAt: null, dismissedAt: null, dismissals: 0 });

export function recordPushPromptShown(userId: string, now: number = Date.now()): PushPromptState {
  const next = { ...(readPushPromptState(userId) ?? blank(userId)), lastShownAt: now };
  write(next);
  return next;
}

export function recordPushPromptDismissed(userId: string, now: number = Date.now()): PushPromptState {
  const prev = readPushPromptState(userId) ?? blank(userId);
  const next = { ...prev, lastShownAt: prev.lastShownAt ?? now, dismissedAt: now, dismissals: prev.dismissals + 1 };
  write(next);
  return next;
}
