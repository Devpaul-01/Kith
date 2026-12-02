import { describe, it, expect, beforeEach } from 'vitest';
import { installOffer, readDismissedAt, writeDismissedAt, DISMISS_FOR_MS, type InstallContext } from './installPrompt';

const NOW = 1_800_000_000_000;
const base: InstallContext = { standalone: false, installed: false, hasNativePrompt: false, ios: false, dismissedAt: null, now: NOW };

describe('installOffer', () => {
  it('native prompt available -> native', () => expect(installOffer({ ...base, hasNativePrompt: true })).toBe('native'));
  it('iOS (no install API) -> instructions', () => expect(installOffer({ ...base, ios: true })).toBe('ios'));
  it('a desktop/Android browser with no prompt (e.g. Firefox) -> nothing', () => expect(installOffer(base)).toBeNull());

  it('never offers when already running installed, or just installed', () => {
    expect(installOffer({ ...base, hasNativePrompt: true, standalone: true })).toBeNull();
    expect(installOffer({ ...base, ios: true, standalone: true })).toBeNull();
    expect(installOffer({ ...base, hasNativePrompt: true, installed: true })).toBeNull();
  });

  it('respects a recent dismissal, then offers again after 30 days', () => {
    expect(installOffer({ ...base, hasNativePrompt: true, dismissedAt: NOW - 1000 })).toBeNull();
    expect(installOffer({ ...base, hasNativePrompt: true, dismissedAt: NOW - DISMISS_FOR_MS + 1 })).toBeNull();
    expect(installOffer({ ...base, hasNativePrompt: true, dismissedAt: NOW - DISMISS_FOR_MS })).toBe('native');
  });
});

describe('dismissal storage', () => {
  beforeEach(() => localStorage.clear());
  it('round-trips and tolerates garbage', () => {
    expect(readDismissedAt()).toBeNull();
    writeDismissedAt(123);
    expect(readDismissedAt()).toBe(123);
    localStorage.setItem('kith.pwa.installDismissedAt', 'banana');
    expect(readDismissedAt()).toBeNull();
  });
});
