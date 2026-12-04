// Access-token refresh, shared by the axios client and the assistant's
// streaming client. The refresh token lives only in an httpOnly cookie, so the
// request carries no body and needs `credentials: 'include'`.
import { useAuthStore } from '@/store/authStore';

export class RefreshError extends Error {
  constructor(readonly status: number) {
    super('Session refresh failed');
    this.name = 'RefreshError';
  }
}

/** True when the server rejected the session, as opposed to a network or server fault. */
export function isSessionExpired(error: unknown): boolean {
  return error instanceof RefreshError && error.status >= 400 && error.status < 500 && error.status !== 429;
}

let inFlight: Promise<string> | null = null;

async function requestNewToken(): Promise<string> {
  const base = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  const response = await fetch(`${base}/v1/auth/refresh`, { method: 'POST', credentials: 'include' });
  if (!response.ok) throw new RefreshError(response.status);
  const body = (await response.json()) as { data?: { access_token?: string; expires_in?: number } };
  const token = body.data?.access_token;
  if (!token) throw new RefreshError(502);
  // A logout while this request was in flight must not restore the session.
  if (!useAuthStore.getState().session) throw new RefreshError(401);
  useAuthStore.getState().setSession(token, body.data?.expires_in);
  return token;
}

/** Single-flight: concurrent 401s share one refresh request. */
export function refreshSession(): Promise<string> {
  inFlight ??= requestNewToken().finally(() => { inFlight = null; });
  return inFlight;
}
