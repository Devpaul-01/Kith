import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldAskForPush, readPushPromptState, recordPushPromptShown, recordPushPromptDismissed,
  IGNORED_RETRY_MS, DISMISS_BACKOFF_MS, type PushPromptContext,
} from './pushPrompt';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const ctx = (over: Partial<PushPromptContext> = {}): PushPromptContext => ({
  support: 'supported', permission: 'default', enabled: false, state: null, now: NOW, ...over,
});
const state = (over = {}) => ({ userId: 'u1', lastShownAt: null, dismissedAt: null, dismissals: 0, ...over });

beforeEach(() => localStorage.clear());

describe('shouldAskForPush', () => {
  it('asks right away when the user has never been asked (first sign-in after registering)', () => {
    expect(shouldAskForPush(ctx())).toBe(true);
    expect(shouldAskForPush(ctx({ state: state() }))).toBe(true);
  });

  it.each([
    ['browser cannot do push', { support: 'unsupported' }],
    ['push not configured', { support: 'not-configured' }],
    ['iPhone not installed yet', { support: 'ios-install-required' }],
    ['still checking support', { support: 'checking' }],
    ['permission blocked', { permission: 'denied' }],
    ['permission already granted', { permission: 'granted' }],
    ['already on for this device', { enabled: true }],
  ])('never asks: %s', (_label, over) => {
    expect(shouldAskForPush(ctx(over))).toBe(false);
  });

  it('shown but ignored (app closed): asks again after a day, not before', () => {
    const shown = NOW - IGNORED_RETRY_MS;
    expect(shouldAskForPush(ctx({ state: state({ lastShownAt: shown + 1 }) }))).toBe(false);
    expect(shouldAskForPush(ctx({ state: state({ lastShownAt: shown }) }))).toBe(true);
  });

  it('"Not now" backs off 3, 7, 14, then 30 days', () => {
    DISMISS_BACKOFF_MS.forEach((wait, i) => {
      const dismissals = i + 1;
      const dismissedAt = NOW - wait;
      const base = { lastShownAt: dismissedAt, dismissals };
      expect(shouldAskForPush(ctx({ state: state({ ...base, dismissedAt: dismissedAt + 1 }) }))).toBe(false);
      expect(shouldAskForPush(ctx({ state: state({ ...base, dismissedAt }) }))).toBe(true);
    });
    expect([3, 7, 14, 30].map((d) => d * DAY)).toEqual([...DISMISS_BACKOFF_MS]);
  });

  it('stops asking after the fifth "Not now"', () => {
    expect(shouldAskForPush(ctx({ state: state({ lastShownAt: 1, dismissedAt: 1, dismissals: 5 }) }))).toBe(false);
  });

  it('a card shown again after a dismissal and then ignored uses the short retry, not the long back-off', () => {
    const dismissedAt = NOW - 10 * DAY;
    const lastShownAt = NOW - IGNORED_RETRY_MS;
    expect(shouldAskForPush(ctx({ state: state({ dismissedAt, lastShownAt, dismissals: 1 }) }))).toBe(true);
  });
});

describe('stored state', () => {
  it('records shown and dismissed, counting dismissals', () => {
    recordPushPromptShown('u1', 100);
    expect(readPushPromptState('u1')).toMatchObject({ lastShownAt: 100, dismissedAt: null, dismissals: 0 });

    recordPushPromptDismissed('u1', 200);
    recordPushPromptDismissed('u1', 300);
    expect(readPushPromptState('u1')).toMatchObject({ lastShownAt: 100, dismissedAt: 300, dismissals: 2 });
  });

  it('is per user: another account on the same browser starts fresh', () => {
    recordPushPromptDismissed('u1', 100);
    expect(readPushPromptState('u2')).toBeNull();
  });

  it('survives corrupt storage', () => {
    localStorage.setItem('kith.push.prompt', '{nope');
    expect(readPushPromptState('u1')).toBeNull();
  });
});
