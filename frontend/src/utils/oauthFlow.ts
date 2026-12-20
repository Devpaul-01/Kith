// Lets /auth/callback tell "I just clicked Continue with Google" from "I opened a link".
//
// Before leaving for Google we leave a short-lived marker in localStorage. When tokens
// come back and the marker is there, sign-in completes straight away. Without it (the link
// was opened in another browser or app, or was crafted by someone else) the person is shown
// which account they are about to be signed in to and has to confirm, so a crafted link
// cannot silently sign them in to someone else's account (login CSRF).
// Never block outright: some browsers return from Google into a different storage context.

const KEY = 'kith-oauth-started';
const MAX_AGE_MS = 10 * 60 * 1000;

export function markGoogleSignInStarted(now = Date.now()): void {
  try { localStorage.setItem(KEY, String(now)); } catch { /* storage unavailable */ }
}

/** True once if a Google sign-in was started recently in this browser. Always clears the marker. */
export function takeGoogleSignInStarted(now = Date.now()): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
    const started = raw ? Number(raw) : NaN;
    return Number.isFinite(started) && now - started >= 0 && now - started <= MAX_AGE_MS;
  } catch {
    return false;
  }
}
