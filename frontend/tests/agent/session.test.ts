import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api } from '@/lib/axios';
import { useAuthStore } from '@/store/authStore';
import { jsonResponse } from '../helpers/sse';

const fetchMock = vi.fn();
const original = api.defaults.adapter;

/** Rejects any request carrying the old token, as the API does once it expires. */
const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const response = { data: { data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
  if (config.headers.Authorization === 'Bearer new') return response;
  throw Object.assign(new Error('401'), { isAxiosError: true, config, response: { ...response, status: 401 } });
};

beforeEach(() => {
  api.defaults.adapter = adapter;
  vi.stubGlobal('fetch', fetchMock);
  useAuthStore.setState({ session: { access_token: 'old', expires_in: 3600 } });
});
afterEach(() => { api.defaults.adapter = original; fetchMock.mockReset(); });

describe('expired access token', () => {
  it('refreshes once for concurrent requests, using the cookie only', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { data: { access_token: 'new', expires_in: 3600 } }));
    const results = await Promise.all([api.get('/v1/a'), api.get('/v1/b')]);
    expect(results.map((r) => r.data.ok)).toEqual([true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'POST', credentials: 'include' });
  });

  it('keeps the session when refresh fails for a reason other than rejection', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(503, {}));
    await expect(api.get('/v1/a')).rejects.toBeTruthy();
    expect(useAuthStore.getState().session?.access_token).toBe('old');
  });

  it('does not treat a failed login as an expired session', async () => {
    await expect(api.post('/v1/auth/login', {})).rejects.toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
