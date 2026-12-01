import { describe, it, expect, vi, beforeEach } from 'vitest';

const post = vi.fn();
vi.mock('@/lib/axios', () => ({ api: { post: (...a: unknown[]) => post(...a), get: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

const releaseForLogout = vi.fn();
vi.mock('@/services/pushDevice', () => ({ releaseForLogout: () => releaseForLogout() }));

import { authService } from './auth.service';

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: { ok: true } });
  releaseForLogout.mockResolvedValue(undefined);
});

describe.each([
  ['logout', '/v1/auth/logout'],
  ['logoutAllDevices', '/v1/auth/logout-all-devices'],
] as const)('authService.%s', (method, url) => {
  it('releases this device\'s push token BEFORE ending the session (needs the valid session)', async () => {
    const order: string[] = [];
    releaseForLogout.mockImplementation(async () => { order.push('release'); });
    post.mockImplementation(async () => { order.push('logout'); return { data: {} }; });

    await authService[method]();

    expect(order).toEqual(['release', 'logout']);
    expect(post).toHaveBeenCalledWith(url);
  });

  it('still logs out when the push release fails', async () => {
    releaseForLogout.mockRejectedValue(new Error('boom'));
    await expect(authService[method]()).resolves.toEqual({ ok: true });
    expect(post).toHaveBeenCalledWith(url);
  });
});
