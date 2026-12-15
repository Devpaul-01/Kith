import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { api } = vi.hoisted(() => ({ api: { sendTestPush: vi.fn() } }));
vi.mock('@/services/auth.service', () => ({ authService: { sendTestPush: (...args: unknown[]) => api.sendTestPush(...args) } }));

import { PushTestButton } from './PushTestButton';

beforeEach(() => { vi.clearAllMocks(); });
const click = () => userEvent.click(screen.getByRole('button', { name: /send test notification/i }));

describe('<PushTestButton />', () => {
  it('success: says it was sent and explains why an open app only shows an in-app alert', async () => {
    api.sendTestPush.mockResolvedValue({ ok: true, platform: 'web' });
    render(<PushTestButton />);

    await click();

    expect(await screen.findByRole('status')).toHaveTextContent(/sent/i);
    expect(screen.getByRole('status')).toHaveTextContent(/in-app alert/i);
  });

  it('server diagnosis: shows the actionable message with its stage and code', async () => {
    api.sendTestPush.mockResolvedValue({
      ok: false, stage: 'server_config', code: 'server-not-configured',
      message: 'The server has no Firebase credentials, so it cannot send push.',
    });
    render(<PushTestButton />);

    await click();

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(/no Firebase credentials/);
    expect(status).toHaveTextContent('server_config: server-not-configured');
  });

  it('"Send in 10 seconds" asks the server to delay, and tells you to leave the app', async () => {
    let resolve!: (v: unknown) => void;
    api.sendTestPush.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<PushTestButton />);

    await userEvent.click(screen.getByRole('button', { name: /send in 10 seconds/i }));

    expect(api.sendTestPush).toHaveBeenCalledWith(10);
    expect(screen.getByText(/switch to your home screen/i)).toBeInTheDocument();

    resolve({ ok: true, platform: 'web' });
    expect(await screen.findByText(/sent\./i)).toBeInTheDocument();
    expect(screen.queryByText(/switch to your home screen/i)).toBeNull();
  });

  it('the immediate test sends no delay', async () => {
    api.sendTestPush.mockResolvedValue({ ok: true, platform: 'web' });
    render(<PushTestButton />);
    await click();
    expect(api.sendTestPush).toHaveBeenCalledWith(0);
  });

  it('network failure: says so plainly instead of staying silent', async () => {
    api.sendTestPush.mockRejectedValue(new Error('Network Error'));
    render(<PushTestButton />);

    await click();

    expect(await screen.findByRole('status')).toHaveTextContent(/couldn’t reach the server/i);
  });

  it('is disabled while the request is in flight (no double sends)', async () => {
    let resolve!: (v: unknown) => void;
    api.sendTestPush.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<PushTestButton />);

    await click();
    expect(screen.getByRole('button', { name: /send test notification/i })).toBeDisabled();

    resolve({ ok: true, platform: 'web' });
    expect(await screen.findByText(/sent/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send test notification/i })).toBeEnabled();
  });
});
