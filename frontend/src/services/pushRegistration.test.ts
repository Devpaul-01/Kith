import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  readRegistration, readRegistrationFor, writeRegistration, clearRegistration, needsSync, RESYNC_INTERVAL_MS,
} from './pushRegistration';

beforeEach(() => localStorage.clear());

describe('services/pushRegistration', () => {
  it('round-trips a registration', () => {
    writeRegistration({ userId: 'u1', token: 'tok', syncedAt: 5 });
    expect(readRegistration()).toEqual({ userId: 'u1', token: 'tok', syncedAt: 5 });
  });

  it('is null when nothing is stored, or the stored value is corrupt / malformed', () => {
    expect(readRegistration()).toBeNull();
    localStorage.setItem('kith.push.registration', '{not json');
    expect(readRegistration()).toBeNull();
    localStorage.setItem('kith.push.registration', JSON.stringify({ userId: 'u1' }));
    expect(readRegistration()).toBeNull();
  });

  it('readRegistrationFor never returns another user\'s registration (shared browser)', () => {
    writeRegistration({ userId: 'alice', token: 'tok', syncedAt: 1 });
    expect(readRegistrationFor('alice')).not.toBeNull();
    expect(readRegistrationFor('bob')).toBeNull();
  });

  it('clearRegistration removes it', () => {
    writeRegistration({ userId: 'u1', token: 'tok', syncedAt: 1 });
    clearRegistration();
    expect(readRegistration()).toBeNull();
  });

  it('survives unavailable storage without throwing', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readRegistration()).toBeNull();
    expect(() => writeRegistration({ userId: 'u', token: 't', syncedAt: 1 })).not.toThrow();
    spy.mockRestore(); set.mockRestore();
  });

  describe('needsSync', () => {
    const now = 1_000_000_000;
    it('true when there is no registration', () => expect(needsSync(null, 'tok', now)).toBe(true));
    it('true when the token rotated', () => {
      expect(needsSync({ userId: 'u', token: 'old', syncedAt: now }, 'new', now)).toBe(true);
    });
    it('false for an unchanged, recently synced token', () => {
      expect(needsSync({ userId: 'u', token: 'tok', syncedAt: now - 1000 }, 'tok', now)).toBe(false);
    });
    it('true once the resync interval has elapsed (heals a token the backend dropped)', () => {
      expect(needsSync({ userId: 'u', token: 'tok', syncedAt: now - RESYNC_INTERVAL_MS }, 'tok', now)).toBe(true);
    });
  });
});
