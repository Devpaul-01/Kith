// An invite link opened while logged out has to survive the trip through
// sign-in, sign-up, the Google round trip, or the email confirmation link.
// The token is parked in localStorage under this key and picked up again by
// whichever page finishes authentication.
const KEY = 'pendingInviteToken';

/** Where the invite page for a token lives. */
export function invitePath(token: string): string {
  return `/invite/${encodeURIComponent(token)}`;
}

/** Remember the invite so it can be resumed after authentication. */
export function savePendingInvite(token: string): void {
  try {
    localStorage.setItem(KEY, token);
  } catch {
    // Storage can be unavailable (private mode). The invite link itself still
    // works if the person opens it again once they are signed in.
  }
}

/**
 * Returns the invite page path for a saved invite and forgets the invite, or
 * null when nothing is saved. Call it only once authentication has succeeded,
 * so a failed attempt keeps the invite for the next try.
 */
export function takePendingInvitePath(): string | null {
  try {
    const token = localStorage.getItem(KEY);
    if (!token) return null;
    localStorage.removeItem(KEY);
    return invitePath(token);
  } catch {
    return null;
  }
}
