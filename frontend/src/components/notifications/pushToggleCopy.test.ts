import { describe, it, expect } from 'vitest';
import { describePushState } from './pushToggleCopy';

const base = { support: 'supported', permission: 'default', enabled: false, enabledOnAnotherDevice: false, error: null } as const;

describe('describePushState', () => {
  it('checking: not interactive', () => {
    expect(describePushState({ ...base, support: 'checking' })).toMatchObject({ interactive: false, checked: false });
  });

  it.each(['not-configured', 'unsupported'] as const)('%s: not interactive, off, explains why', (support) => {
    const v = describePushState({ ...base, support });
    expect(v.interactive).toBe(false);
    expect(v.checked).toBe(false);
    expect(v.description.length).toBeGreaterThan(10);
  });

  it('iOS outside the installed app: tells the user how to install', () => {
    const v = describePushState({ ...base, support: 'ios-install-required' });
    expect(v.interactive).toBe(false);
    expect(v.note).toMatch(/Add to Home Screen/);
  });

  it('permission denied: not interactive, warns, tells them where to fix it', () => {
    const v = describePushState({ ...base, permission: 'denied' });
    expect(v).toMatchObject({ interactive: false, checked: false, noteTone: 'warning' });
    expect(v.note).toMatch(/site settings/);
  });

  it('denied beats a stale "enabled" account flag (the switch must not lie)', () => {
    expect(describePushState({ ...base, permission: 'denied', enabled: true }).checked).toBe(false);
  });

  it('off and available: interactive, off, no warning', () => {
    expect(describePushState(base)).toMatchObject({ interactive: true, checked: false });
    expect(describePushState(base).noteTone).toBeUndefined();
  });

  it('on for this device: checked', () => {
    expect(describePushState({ ...base, permission: 'granted', enabled: true })).toMatchObject({ interactive: true, checked: true, description: 'On for this device.' });
  });

  it('on for another device: switch is OFF here, and the one-device-at-a-time caveat is shown', () => {
    const v = describePushState({ ...base, permission: 'granted', enabledOnAnotherDevice: true });
    expect(v.checked).toBe(false);
    expect(v.interactive).toBe(true);
    expect(v.note).toMatch(/one device at a time/);
  });

  it('a failed attempt surfaces its error as a warning', () => {
    const v = describePushState({ ...base, error: 'Couldn’t update push notifications.' });
    expect(v).toMatchObject({ note: 'Couldn’t update push notifications.', noteTone: 'warning' });
  });
});
