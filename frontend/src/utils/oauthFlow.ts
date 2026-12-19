// Guards /auth/callback against "login CSRF": a crafted link that carries the
// attacker's tokens in its fragment and signs the victim into the attacker's account.
//
// A Google sign-in always starts in this tab, so we leave a short-lived marker in
// sessionStorage (per tab, never sent anywhere) before leaving for Google and require
// it when OAuth-style tokens come back. A link the person did not start has no marker.
// E-mail links are different: they legitimately open on another device or tab, so they
// are not marker-gated and instead need an explicit confirmation naming the account.

const KEY = 'kith-oauth-started';
const MAX_AGE_MS = 10 * 60 * 1000;

export function markGoogleSignInStarted(now = Date.now()): void {
  try { sessionStorage.setItem(KEY, String(now)); } catch { /* storage unavailable */ }
}

/** True once if a Google sign-in was started recently in this tab. Always clears the marker. */
export function takeGoogleSignInStarted(now = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const started = raw ? Number(raw) : NaN;
    return Number.isFinite(started) && now - started >= 0 && now - started <= MAX_AGE_MS;
  } catch {
    return false;
  }
}

/** E-mail confirmation, magic and invite links carry `type=...` in the fragment; OAuth responses do not. */
export function isEmailLinkFragment(hash: string): boolean {
  return new URLSearchParams(hash.replace(/^#/, '')).has('type');
}

export function hasFragmentTokens(hash: string): boolean {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  return p.has('access_token') || p.has('refresh_token');
}
