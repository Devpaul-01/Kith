import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { fb, dev, toast } = vi.hoisted(() => ({
  fb: { getPermission: vi.fn(), getPushSupport: vi.fn() },
  dev: { enableOnThisDevice: vi.fn(), disableOnThisDevice: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/services/firebase', () => ({
  getPermission: () => fb.getPermission(),
  getPushSupport: () => fb.getPushSupport(),
  PushError: class PushError extends Error { code = 'token-failed'; },
}));
vi.mock('@/services/pushDevice', () => ({
  enableOnThisDevice: (...a: unknown[]) => dev.enableOnThisDevice(...a),
  disableOnThisDevice: () => dev.disableOnThisDevice(),
}));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { PushNotificationToggle } from './PushNotificationToggle';
import { useAuthStore } from '@/store/authStore';
import { writeRegistration } from '@/services/pushRegistration';

const USER = { id: 'u1', push_enabled: false, email_digest_enabled: false } as any;

function setup({ pushEnabled = false, registered = false } = {}) {
  localStorage.clear();
  if (registered) writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: Date.now() });
  useAuthStore.setState({ session: { access_token: 't', expires_in: 1 }, dbUser: { ...USER, push_enabled: pushEnabled }, memberships: [] });
  return render(<PushNotificationToggle />);
}
const sw = () => screen.getByRole('switch', { name: /push notifications/i });

beforeEach(() => {
  vi.clearAllMocks();
  fb.getPermission.mockReturnValue('default');
  fb.getPushSupport.mockResolvedValue('supported');
  dev.enableOnThisDevice.mockResolvedValue({ status: 'enabled' });
  dev.disableOnThisDevice.mockResolvedValue(undefined);
});

describe('<PushNotificationToggle />', () => {
  it('does NOT ask for permission or touch Firebase just by rendering (prompt only on a tap)', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    expect(dev.enableOnThisDevice).not.toHaveBeenCalled();
    expect(sw()).toHaveAttribute('aria-checked', 'false');
  });

  it('tapping the switch enables push, flips to on, and confirms', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    fb.getPermission.mockReturnValue('granted');

    await userEvent.click(sw());

    expect(dev.enableOnThisDevice).toHaveBeenCalledWith('u1');
    await waitFor(() => expect(sw()).toHaveAttribute('aria-checked', 'true'));
    expect(useAuthStore.getState().dbUser?.push_enabled).toBe(true);
    expect(toast.success).toHaveBeenCalled();
  });

  it('tapping an enabled switch turns push off', async () => {
    fb.getPermission.mockReturnValue('granted');
    setup({ pushEnabled: true, registered: true });
    await waitFor(() => expect(sw()).toHaveAttribute('aria-checked', 'true'));

    await userEvent.click(sw());

    expect(dev.disableOnThisDevice).toHaveBeenCalled();
    await waitFor(() => expect(sw()).toHaveAttribute('aria-checked', 'false'));
    expect(useAuthStore.getState().dbUser?.push_enabled).toBe(false);
  });

  it('prompt blocked by the user: stays off and explains how to fix it', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    dev.enableOnThisDevice.mockResolvedValue({ status: 'denied' });
    fb.getPermission.mockReturnValue('denied');

    await userEvent.click(sw());

    expect(await screen.findByRole('alert')).toHaveTextContent(/blocked|site settings/i);
    expect(sw()).toHaveAttribute('aria-checked', 'false');
    expect(sw()).toBeDisabled();
    expect(useAuthStore.getState().dbUser?.push_enabled).toBe(false);
  });

  it('prompt dismissed: stays off, can retry', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    dev.enableOnThisDevice.mockResolvedValue({ status: 'dismissed' });

    await userEvent.click(sw());

    expect(await screen.findByRole('alert')).toHaveTextContent(/wasn’t granted/);
    expect(sw()).not.toBeDisabled();
  });

  it('a network/backend failure shows an inline error and leaves state unchanged', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    dev.enableOnThisDevice.mockRejectedValue(new Error('network'));

    await userEvent.click(sw());

    expect(await screen.findByRole('alert')).toHaveTextContent(/connection/);
    expect(useAuthStore.getState().dbUser?.push_enabled).toBe(false);
  });

  it('shows "on for another device" and the one-device caveat when the account flag is on but this device is not registered', async () => {
    fb.getPermission.mockReturnValue('granted');
    setup({ pushEnabled: true, registered: false });

    expect(await screen.findByText(/another device/i)).toBeInTheDocument();
    expect(screen.getByText(/one device at a time/i)).toBeInTheDocument();
    expect(sw()).toHaveAttribute('aria-checked', 'false');
  });

  it.each([
    ['unsupported', /can’t receive push/],
    ['not-configured', /aren’t set up/],
    ['ios-install-required', /Add to Home Screen/],
  ] as const)('%s: disabled switch with an explanation', async (support, text) => {
    fb.getPushSupport.mockResolvedValue(support);
    setup();

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(sw()).toBeDisabled();
  });

  it('is not tappable while a request is in flight (no double prompts)', async () => {
    setup();
    await waitFor(() => expect(sw()).not.toBeDisabled());
    let resolve!: (v: unknown) => void;
    dev.enableOnThisDevice.mockReturnValue(new Promise((r) => { resolve = r; }));

    await userEvent.click(sw());
    await waitFor(() => expect(sw()).toBeDisabled());
    resolve({ status: 'dismissed' });
    await waitFor(() => expect(sw()).not.toBeDisabled());
    expect(dev.enableOnThisDevice).toHaveBeenCalledTimes(1);
  });
});
