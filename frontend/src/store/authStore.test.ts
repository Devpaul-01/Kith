import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useAuthStore } from './authStore';

function fireStorage(newValue: string | null) {
  window.dispatchEvent(new StorageEvent('storage', { key: 'kith-auth', newValue }));
}

describe('cross-tab sign-out', () => {
  beforeEach(() => {
    useAuthStore.setState({ session: { access_token: 't', expires_in: 3600 }, dbUser: null, memberships: [] });
  });

  it('clears this tab when another tab removes the persisted session', () => {
    const loc = { href: '/app/dashboard' } as Location;
    vi.spyOn(window, 'location', 'get').mockReturnValue(loc);
    fireStorage(JSON.stringify({ state: { session: null }, version: 0 }));
    expect(useAuthStore.getState().session).toBeNull();
    expect(loc.href).toBe('/login?reason=signed_out');
    vi.restoreAllMocks();
  });

  it('ignores storage events that still contain a session (e.g. a token refresh)', () => {
    fireStorage(JSON.stringify({ state: { session: { access_token: 'new', expires_in: 3600 } }, version: 0 }));
    expect(useAuthStore.getState().session?.access_token).toBe('t');
  });

  it('ignores unrelated keys', () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: null }));
    expect(useAuthStore.getState().session).not.toBeNull();
  });
});
