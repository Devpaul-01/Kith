import { describe, it, expect, beforeEach } from 'vitest';
import { markGoogleSignInStarted, takeGoogleSignInStarted } from './oauthFlow';

beforeEach(() => localStorage.clear());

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
    expect(localStorage.getItem('kith-oauth-started')).toBeNull();
  });
});
