import { describe, it, expect, beforeEach, vi } from 'vitest';
import { invitePath, savePendingInvite, takePendingInvitePath } from './pendingInvite';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('pendingInvite', () => {
  it('builds the invite page path', () => {
    expect(invitePath('abc123')).toBe('/invite/abc123');
  });

  it('encodes the token so it cannot change the path', () => {
    expect(invitePath('a/b?c#d')).toBe('/invite/a%2Fb%3Fc%23d');
  });

  it('returns null when no invite is saved', () => {
    expect(takePendingInvitePath()).toBeNull();
  });

  it('returns the saved invite path', () => {
    savePendingInvite('abc123');
    expect(takePendingInvitePath()).toBe('/invite/abc123');
  });

  it('forgets the invite once it has been taken', () => {
    savePendingInvite('abc123');
    takePendingInvitePath();
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
    expect(takePendingInvitePath()).toBeNull();
  });

  it('keeps the latest invite when one is saved over another', () => {
    savePendingInvite('first');
    savePendingInvite('second');
    expect(takePendingInvitePath()).toBe('/invite/second');
  });

  it('does not throw when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => savePendingInvite('abc123')).not.toThrow();
    expect(takePendingInvitePath()).toBeNull();
  });
});
