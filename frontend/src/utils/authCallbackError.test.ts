import { describe, it, expect } from 'vitest';
import { readCallbackError } from './authCallbackError';

describe('readCallbackError', () => {
  it('recognises an expired or already-used e-mail link', () => {
    const e = readCallbackError('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired', '');

    expect(e?.kind).toBe('link_expired');
    expect(e?.message).toMatch(/expired or was already used/i);
  });

  it('recognises a cancelled Google sign-in (error comes in the query string)', () => {
    const e = readCallbackError('', '?error=access_denied&error_description=The+user+denied+access');

    expect(e?.kind).toBe('cancelled');
  });

  it('gives a generic message for any other error', () => {
    expect(readCallbackError('#error=server_error&error_code=unexpected_failure', '')?.kind).toBe('other');
  });

  it('returns null for a normal callback with tokens or a code', () => {
    expect(readCallbackError('#access_token=a&refresh_token=b&type=signup', '')).toBeNull();
    expect(readCallbackError('', '?code=abc')).toBeNull();
    expect(readCallbackError('', '')).toBeNull();
  });
});
