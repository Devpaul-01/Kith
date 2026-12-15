import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { push } = vi.hoisted(() => ({ push: { current: {} as Record<string, unknown> } }));
vi.mock('@/hooks/usePushNotifications', () => ({ usePushNotifications: () => push.current }));

import { PushPrompt } from './PushPrompt';
import { useAuthStore } from '@/store/authStore';
import { readPushPromptState, recordPushPromptShown, IGNORED_RETRY_MS } from '@/pwa/pushPrompt';

const enable = vi.fn();
const base = () => ({ support: 'supported', permission: 'default', enabled: false, busy: false, error: null, enable, disable: vi.fn() });
const setPush = (over: Record<string, unknown> = {}) => { push.current = { ...base(), ...over }; };
const open = () => render(<PushPrompt delayMs={0} />);
const card = () => screen.queryByRole('region', { name: /turn on notifications/i });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ session: { access_token: 't', expires_in: 1 }, dbUser: { id: 'u1' } as never, memberships: [] });
  setPush();
});

describe('<PushPrompt />', () => {
  it('first sign-in: shows the card and remembers it was shown', async () => {
    open();
    expect(await screen.findByRole('region', { name: /turn on notifications/i })).toBeInTheDocument();
    expect(readPushPromptState('u1')?.lastShownAt).not.toBeNull();
  });

  it('"Turn on" opens the permission flow from the tap', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it('"Not now" hides it and starts the back-off', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(card()).toBeNull();
    expect(readPushPromptState('u1')).toMatchObject({ dismissals: 1 });
  });

  it('does not appear again right after a dismissal (next mount)', async () => {
    const first = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    first.unmount();

    open();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(card()).toBeNull();
  });

  it('shown but ignored: comes back on a later visit after a day', async () => {
    recordPushPromptShown('u1', Date.now() - IGNORED_RETRY_MS - 1000);
    open();
    expect(await screen.findByRole('region', { name: /turn on notifications/i })).toBeInTheDocument();
  });

  it('shown but ignored: stays quiet on a quick revisit', async () => {
    recordPushPromptShown('u1', Date.now() - 60_000);
    open();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(card()).toBeNull();
  });

  it.each([
    ['blocked in the browser', { permission: 'denied' }],
    ['already on', { enabled: true }],
    ['unsupported browser', { support: 'unsupported' }],
    ['iPhone not installed', { support: 'ios-install-required' }],
  ])('stays hidden: %s', async (_l, over) => {
    setPush(over);
    open();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(card()).toBeNull();
  });

  it('a permission dialog closed without an answer counts as "Not now"', async () => {
    const view = open();
    await screen.findByRole('region', { name: /turn on notifications/i });

    setPush({ error: 'Notification permission wasn’t granted.' });
    view.rerender(<PushPrompt delayMs={0} />);

    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(card()).toBeNull();
    expect(readPushPromptState('u1')).toMatchObject({ dismissals: 1 });
  });

  it('disappears once push gets turned on', async () => {
    const view = open();
    await screen.findByRole('region', { name: /turn on notifications/i });

    setPush({ enabled: true });
    view.rerender(<PushPrompt delayMs={0} />);

    expect(card()).toBeNull();
  });
});
