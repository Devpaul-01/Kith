import { describe, it, expect } from 'vitest';
import { classifyBootError } from './bootError';

const http = (status: number) => ({ isAxiosError: true, response: { status } });

describe('classifyBootError', () => {
  it.each([401, 403])('%i => auth (discard the session)', (s) => expect(classifyBootError(http(s))).toBe('auth'));

  it.each([500, 502, 503, 504])('%i => unreachable (keep the session)', (s) => expect(classifyBootError(http(s))).toBe('unreachable'));

  it('other client errors are not an auth failure', () => {
    expect(classifyBootError(http(404))).toBe('unreachable');
    expect(classifyBootError(http(429))).toBe('unreachable');
  });

  it('no response at all (offline / DNS / timeout / CORS) => unreachable', () => {
    expect(classifyBootError({ isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' })).toBe('unreachable');
    expect(classifyBootError({ isAxiosError: true, code: 'ECONNABORTED' })).toBe('unreachable');
    expect(classifyBootError(new TypeError('Failed to fetch'))).toBe('unreachable');
  });

  it('tolerates junk', () => {
    expect(classifyBootError(null)).toBe('unreachable');
    expect(classifyBootError(undefined)).toBe('unreachable');
    expect(classifyBootError('boom')).toBe('unreachable');
  });
});
