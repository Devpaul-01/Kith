import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/lib/axios', () => ({ api: { post } }));

import { useAuthStore } from './authStore';
import { queryClient } from '@/lib/queryClient';

const jwtFor = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=/g, '')}.s`;
const user = (id: string) => ({ id } as never);

let loc: { href: string };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  queryClient.clear();
  loc = { href: '/app/profile' };
  vi.spyOn(window, 'location', 'get').mockReturnValue(loc as unknown as Location);
  useAuthStore.setState({ session: { access_token: 'old', expires_in: 3600 }, hasSession: true, dbUser: user('user-a'), memberships: [] });
});
afterEach(() => { vi.restoreAllMocks(); });

// AUTH-18: the refresh cookie is shared, so another account signing in changes who a refresh returns
describe('a refresh that returns a different account (same-browser sign-in elsewhere)', () => {
  it('signs this tab out instead of silently acting as the other account', async () => {
    queryClient.setQueryData(['me'], { id: 'user-a' });
    post.mockResolvedValue({ data: { access_token: jwtFor('user-b'), expires_in: 3600 } });

    const result = await useAuthStore.getState().refreshAccessToken();

    expect(result).toBeNull();
    expect(useAuthStore.getState()).toMatchObject({ session: null, hasSession: false, dbUser: null });
    expect(queryClient.getQueryData(['me'])).toBeUndefined();
    expect(loc.href).toBe('/login?reason=account_changed');
  });

  it('keeps the new token when the refresh is for the same account', async () => {
    post.mockResolvedValue({ data: { access_token: jwtFor('user-a'), expires_in: 1800 } });

    const result = await useAuthStore.getState().refreshAccessToken();

    expect(result).toBe(jwtFor('user-a'));
    expect(useAuthStore.getState().session?.access_token).toBe(jwtFor('user-a'));
    expect(loc.href).toBe('/app/profile');
  });

  it('does not block a restore after a reload, when no account is shown yet', async () => {
    useAuthStore.setState({ session: null, dbUser: null });
    post.mockResolvedValue({ data: { access_token: jwtFor('user-b'), expires_in: 3600 } });

    await expect(useAuthStore.getState().refreshAccessToken()).resolves.toBe(jwtFor('user-b'));
    expect(loc.href).toBe('/app/profile');
  });
});

describe('another tab signing in', () => {
  const fire = (state: object) =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'kith-auth', newValue: JSON.stringify({ state, version: 1 }) }));

  it('signs this tab out when the other tab is a different account', () => {
    fire({ hasSession: true, userId: 'user-b' });

    expect(useAuthStore.getState().session).toBeNull();
    expect(loc.href).toBe('/login?reason=account_changed');
  });

  it('leaves this tab alone when it is the same account', () => {
    fire({ hasSession: true, userId: 'user-a' });

    expect(useAuthStore.getState().session?.access_token).toBe('old');
    expect(loc.href).toBe('/app/profile');
  });

  it('leaves this tab alone when the other tab has not loaded its profile yet', () => {
    fire({ hasSession: true, userId: null });

    expect(useAuthStore.getState().session?.access_token).toBe('old');
  });

  it('records whose session this browser holds, for other tabs to compare', () => {
    useAuthStore.getState().setDbUser(user('user-a'), []);

    expect(JSON.parse(localStorage.getItem('kith-auth') ?? '{}').state).toEqual({ hasSession: true, userId: 'user-a' });
  });
});
