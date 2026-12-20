import { describe, it, expect } from 'vitest';
import { parseAuthFragment } from './authFragment';

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;

describe('parseAuthFragment', () => {
  it('reads tokens, lifetime, type and the account e-mail', () => {
    const at = jwt({ email: 'a@b.com' });
    const f = parseAuthFragment(`#access_token=${at}&refresh_token=rt&expires_in=3600&type=signup`);
    expect(f).toEqual({ accessToken: at, refreshToken: 'rt', expiresIn: 3600, type: 'signup', email: 'a@b.com' });
  });
  it('has no type for a Google sign-in', () => {
    expect(parseAuthFragment('#access_token=a&refresh_token=b&provider_token=g')?.type).toBeNull();
  });
  it('returns null without both tokens', () => {
    expect(parseAuthFragment('')).toBeNull();
    expect(parseAuthFragment('#access_token=a')).toBeNull();
    expect(parseAuthFragment('#error=access_denied')).toBeNull();
  });
  it('gives a null e-mail for a token it cannot decode', () => {
    expect(parseAuthFragment('#access_token=nope&refresh_token=b')?.email).toBeNull();
  });
});
