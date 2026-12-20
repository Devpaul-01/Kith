// Supabase's e-mail and Google redirects land on the app with the session in the URL
// fragment (#access_token=...&refresh_token=...&type=...). We read it ourselves rather than
// through supabase-js: the library would keep its own copy of the session and refresh it in
// the background, which fights with the refresh cookie the backend sets, and "signing out" of
// that copy revokes the very session the backend just created.

export interface AuthFragment {
  accessToken: string;
  refreshToken: string;
  expiresIn: number | undefined;
  /** signup, recovery, magiclink, invite, email_change…; absent for Google sign-in */
  type: string | null;
  /** From the access token, so the person can be shown which account the link is for */
  email: string | null;
}

function emailFromAccessToken(token: string): string | null {
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const email = (JSON.parse(json) as { email?: unknown }).email;
    return typeof email === 'string' ? email : null;
  } catch {
    return null;
  }
}

export function parseAuthFragment(hash: string): AuthFragment | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const accessToken = p.get('access_token');
  const refreshToken = p.get('refresh_token');
  if (!accessToken || !refreshToken) return null;
  const expires = Number(p.get('expires_in'));
  return {
    accessToken,
    refreshToken,
    expiresIn: Number.isFinite(expires) && expires > 0 ? expires : undefined,
    type: p.get('type'),
    email: emailFromAccessToken(accessToken),
  };
}

/** Remove the tokens from the address bar and history once they have been read. */
export function scrubUrlHash(): void {
  try {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  } catch { /* ignore */ }
}
