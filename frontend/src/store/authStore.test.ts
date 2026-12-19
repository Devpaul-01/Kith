import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useAuthStore } from './authStore';

function fireStorage(newValue: string | null) {
  window.dispatchEvent(new StorageEvent('storage', { key: 'kith-auth', newValue }));
}

describe('cross-tab sign-out', () => {
  beforeEach(() => {
    useAuthStore.setState({ session: { access_token: 't', expires_in: 3600 }, hasSession: true, dbUser: null, memberships: [] });
  });

  it('clears this tab when another tab removes the persisted session', () => {
    const loc = { href: '/app/dashboard' } as Location;
    vi.spyOn(window, 'location', 'get').mockReturnValue(loc);
    fireStorage(JSON.stringify({ state: { hasSession: false }, version: 1 }));
    expect(useAuthStore.getState().session).toBeNull();
    expect(loc.href).toBe('/login?reason=signed_out');
    vi.restoreAllMocks();
  });

  it('ignores storage events that still contain a session (e.g. a token refresh)', () => {
    fireStorage(JSON.stringify({ state: { hasSession: true }, version: 1 }));
    expect(useAuthStore.getState().session?.access_token).toBe('t');
  });

  it('ignores unrelated keys', () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: null }));
    expect(useAuthStore.getState().session).not.toBeNull();
  });
});

describe('token storage (SEC-007)', () => {
  it('never writes the access token to localStorage', () => {
    localStorage.clear();
    useAuthStore.getState().setSession('SECRET-ACCESS-TOKEN', 3600);
    const raw = localStorage.getItem('kith-auth') ?? '';
    expect(raw).not.toContain('SECRET-ACCESS-TOKEN');
    expect(JSON.parse(raw).state).toEqual({ hasSession: true, userId: null });
    expect(useAuthStore.getState().session?.access_token).toBe('SECRET-ACCESS-TOKEN');
  });

  it('clearing the session flips the persisted flag off', () => {
    useAuthStore.getState().setSession('t', 3600);
    useAuthStore.getState().clear();
    expect(JSON.parse(localStorage.getItem('kith-auth') ?? '{}').state).toEqual({ hasSession: false, userId: null });
  });

  it('migrates a legacy stored token into the flag and drops the token', async () => {
    localStorage.setItem('kith-auth', JSON.stringify({ state: { session: { access_token: 'LEGACY', expires_in: 3600 } }, version: 0 }));
    await useAuthStore.persist.rehydrate();
    expect(useAuthStore.getState().hasSession).toBe(true);
    expect(useAuthStore.getState().session).toBeNull();
    useAuthStore.getState().setDbUser(null, []); // any write re-persists
    expect(localStorage.getItem('kith-auth') ?? '').not.toContain('LEGACY');
  });
});
