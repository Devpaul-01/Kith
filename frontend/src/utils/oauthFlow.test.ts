import { describe, it, expect, beforeEach } from 'vitest';
import { markGoogleSignInStarted, takeGoogleSignInStarted, isEmailLinkFragment, hasFragmentTokens } from './oauthFlow';

beforeEach(() => sessionStorage.clear());

describe('Google sign-in marker', () => {
  it('is absent when no sign-in was started in this tab', () => {
    expect(takeGoogleSignInStarted()).toBe(false);
  });
  it('is accepted once, then gone', () => {
    markGoogleSignInStarted();
    expect(takeGoogleSignInStarted()).toBe(true);
    expect(takeGoogleSignInStarted()).toBe(false);
  });
  it('expires after ten minutes', () => {
    markGoogleSignInStarted(1_000);
    expect(takeGoogleSignInStarted(1_000 + 10 * 60 * 1000 + 1)).toBe(false);
  });
  it('is cleared even when it has expired', () => {
    markGoogleSignInStarted(1_000);
    takeGoogleSignInStarted(1_000 + 11 * 60 * 1000);
    expect(sessionStorage.getItem('kith-oauth-started')).toBeNull();
  });
});

describe('fragment classification', () => {
  it('treats type= as an e-mail link', () => {
    expect(isEmailLinkFragment('#access_token=a&refresh_token=b&type=signup')).toBe(true);
    expect(isEmailLinkFragment('#access_token=a&refresh_token=b&provider_token=g')).toBe(false);
  });
  it('detects token fragments', () => {
    expect(hasFragmentTokens('#access_token=a&refresh_token=b')).toBe(true);
    expect(hasFragmentTokens('')).toBe(false);
    expect(hasFragmentTokens('#error=access_denied')).toBe(false);
  });
});
