import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from './axios';
import { useAuthStore } from '@/store/authStore';

interface Call { url: string; auth?: string }
let calls: Call[];
let refreshImpl: (n: number) => { status: number; body?: unknown } | 'network';
let dataImpl: (auth: string | undefined) => { status: number; body?: unknown };
let refreshCount: number;
let hrefSet: string[];

const httpError = (config: InternalAxiosRequestConfig, status: number, body: unknown = {}) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, config, response: { status, data: body, headers: {}, statusText: '', config } });

function installAdapter() {
  api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const url = config.url ?? '';
    const auth = config.headers?.Authorization as string | undefined;
    calls.push({ url, auth });
    const respond = (status: number, body: unknown) => {
      if (status >= 400) throw httpError(config, status, body);
      return { data: body, status, statusText: 'OK', headers: {}, config };
    };
    if (url === '/v1/auth/refresh') {
      const r = refreshImpl(++refreshCount);
      if (r === 'network') throw Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK', config });
      await new Promise((res) => setTimeout(res, 5)); // let concurrent callers pile up
      return respond(r.status, r.body ?? {});
    }
    if (url === '/v1/auth/login') return respond(401, { error: 'bad credentials' });
    const r = dataImpl(auth);
    return respond(r.status, r.body ?? {});
  };
}

beforeEach(() => {
  calls = []; refreshCount = 0; hrefSet = [];
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, set href(v: string) { hrefSet.push(v); } } });
  useAuthStore.setState({ session: { access_token: 'OLD', expires_in: 3600 }, dbUser: { id: 'u1' } as never, memberships: [] });
  refreshImpl = () => ({ status: 200, body: { data: { access_token: 'NEW', expires_in: 900 } } });
  dataImpl = (auth) => (auth === 'Bearer NEW' ? { status: 200, body: { data: { ok: true } } } : { status: 401 });
  installAdapter();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('401 handling — silent session refresh', () => {
  it('refreshes via the cookie endpoint (no body), retries the call with the new token, and stores it', async () => {
    const res = await api.get('/v1/containers');

    expect(res.data).toEqual({ ok: true });
    expect(refreshCount).toBe(1);
    expect(calls.map((c) => [c.url, c.auth])).toEqual([
      ['/v1/containers', 'Bearer OLD'], ['/v1/auth/refresh', 'Bearer OLD'], ['/v1/containers', 'Bearer NEW'],
    ]);
    expect(useAuthStore.getState().session).toEqual({ access_token: 'NEW', expires_in: 900 });
    expect(hrefSet).toEqual([]);
  });

  it('REGRESSION: the old code sent {refresh_token: undefined} from a field Session never has, threw "no refresh" and logged the user out on EVERY expired token', async () => {
    await api.get('/v1/containers');
    expect(useAuthStore.getState().session?.access_token).toBe('NEW');
    expect(hrefSet).not.toContain('/login?reason=session_expired');
  });

  it('several simultaneous 401s share ONE refresh (the server rotates the refresh token on use)', async () => {
    const results = await Promise.all([api.get('/v1/a'), api.get('/v1/b'), api.get('/v1/c')]);

    expect(results.every((r) => (r.data as { ok: boolean }).ok)).toBe(true);
    expect(refreshCount).toBe(1);
  });

  it('refresh rejected by the server: the session is cleared and the user is sent to login', async () => {
    refreshImpl = () => ({ status: 401, body: { error: 'expired' } });

    await expect(api.get('/v1/containers')).rejects.toBeTruthy();

    expect(useAuthStore.getState().session).toBeNull();
    expect(hrefSet).toEqual(['/login?reason=session_expired']);
    expect(refreshCount).toBe(1); // refresh's own 401 does not recurse
  });

  it('OFFLINE during refresh: the session is KEPT and there is no redirect (consistent with offline launch)', async () => {
    refreshImpl = () => 'network';

    await expect(api.get('/v1/containers')).rejects.toBeTruthy();

    expect(useAuthStore.getState().session?.access_token).toBe('OLD');
    expect(hrefSet).toEqual([]);
  });

  it('a 5xx from the refresh endpoint also keeps the session', async () => {
    refreshImpl = () => ({ status: 503 });
    await expect(api.get('/v1/containers')).rejects.toBeTruthy();
    expect(useAuthStore.getState().session?.access_token).toBe('OLD');
    expect(hrefSet).toEqual([]);
  });

  it('a retried call that is still 401 does not loop', async () => {
    dataImpl = () => ({ status: 401 });
    await expect(api.get('/v1/containers')).rejects.toBeTruthy();
    expect(refreshCount).toBe(1);
    expect(calls.filter((c) => c.url === '/v1/containers')).toHaveLength(2); // original + exactly one retry
  });

  it('WRONG PASSWORD (401 from /auth/login) is a normal error: no refresh, no logout, no redirect', async () => {
    await expect(api.post('/v1/auth/login', { email: 'a@b.test', password: 'x' })).rejects.toMatchObject({ response: { status: 401 } });

    expect(refreshCount).toBe(0);
    expect(hrefSet).toEqual([]);
    expect(useAuthStore.getState().session?.access_token).toBe('OLD');
  });

  it('a non-401 error is passed through untouched', async () => {
    dataImpl = () => ({ status: 500 });
    await expect(api.get('/v1/containers')).rejects.toMatchObject({ response: { status: 500 } });
    expect(refreshCount).toBe(0);
  });

  it('a refresh response without a token is not stored', async () => {
    refreshImpl = () => ({ status: 200, body: { data: {} } });
    await expect(api.get('/v1/containers')).rejects.toBeTruthy();
    expect(useAuthStore.getState().session?.access_token).toBe('OLD');
  });
});

describe('401 from a credential endpoint is not an expired session', () => {
  it.each(['/v1/auth/session', '/v1/auth/change-password'])('%s: no refresh, no retry, the 401 reaches the caller', async (url) => {
    dataImpl = () => ({ status: 401, body: { error: { message: 'nope' } } });

    await expect(api.post(url, {})).rejects.toMatchObject({ response: { status: 401 } });

    expect(refreshCount).toBe(0);
    expect(calls.map((c) => c.url)).toEqual([url]);
    expect(hrefSet).toEqual([]);
  });
});
