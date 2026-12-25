import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from './axios';
import { useAuthStore } from '@/store/authStore';

const SECRETS = ['hunter2-PASSWORD', 'super-secret-refresh', 'IBAN-GB82WEST12345698765432', 'Bearer-token-abc', 'base_amount-4500.60'];

let consoleSpies: Array<{ mock: { calls: unknown[][] } }>;
const everythingLogged = () => JSON.stringify(consoleSpies.flatMap((s) => s.mock.calls));

function respondWith(status: number, body: unknown, headers: Record<string, string> = {}) {
  api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const res = { data: body, status, statusText: String(status), headers, config };
    if (status >= 400) throw Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, config, response: res });
    return res;
  };
}

beforeEach(() => {
  consoleSpies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  useAuthStore.setState({ session: { access_token: 'Bearer-token-abc', refresh_token: 'super-secret-refresh', expires_in: 1 } as never });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('api client logging — payloads must never reach the console', () => {
  it('does not log request bodies, response bodies, tokens or headers (success)', async () => {
    respondWith(200, { data: { iban: SECRETS[2], base_amount: SECRETS[4] } }, { 'set-cookie': 'sid=abc' });
    await api.post('/v1/auth/login', { email: 'a@b.test', password: SECRETS[0] });
    const logged = everythingLogged();
    for (const secret of SECRETS) expect(logged).not.toContain(secret);
    expect(logged).not.toContain('set-cookie');
  });

  it('does not log response bodies or headers on errors', async () => {
    respondWith(500, { error: { message: `leaked ${SECRETS[2]}` } }, { 'x-secret': SECRETS[1] });
    await expect(api.get('/v1/ledger/summary')).rejects.toBeTruthy();
    const logged = everythingLogged();
    for (const secret of SECRETS) expect(logged).not.toContain(secret);
  });

  it('logs nothing at all in production builds', async () => {
    vi.stubEnv('DEV', false);
    respondWith(200, { data: { ok: true } });
    await api.get('/v1/auth/me');
    respondWith(500, {});
    await expect(api.get('/v1/auth/me')).rejects.toBeTruthy();
    expect(consoleSpies.every((s) => s.mock.calls.length === 0)).toBe(true);
  });

  it('in development, a minimal diagnostic (method, url, status) is still available', async () => {
    vi.stubEnv('DEV', true);
    respondWith(200, { data: {} });
    await api.get('/v1/auth/me');
    const logged = everythingLogged();
    expect(logged).toContain('/v1/auth/me');
    expect(logged).toContain('200');
  });
});

describe('api client behaviour is unchanged', () => {
  it('still attaches the bearer token and unwraps { data }', async () => {
    let seenAuth: unknown;
    api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      seenAuth = config.headers.Authorization;
      return { data: { data: { id: 'x' }, meta: { page: 1 } }, status: 200, statusText: 'OK', headers: {}, config };
    };
    const res = await api.get('/v1/things');
    expect(seenAuth).toBe('Bearer Bearer-token-abc');
    expect(res.data).toEqual({ id: 'x', meta: { page: 1 } });
  });

  it('keeps a meta that the endpoint nests inside data (audit F-16)', async () => {
    respondWith(200, { data: { members: [], meta: { total: 3 } } });
    const res = await api.get('/v1/workspaces/ws-1/members');
    expect(res.data).toEqual({ members: [], meta: { total: 3 } });
  });
});
