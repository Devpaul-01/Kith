import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const { api, toast } = vi.hoisted(() => ({
  api: { changePassword: vi.fn(), logoutAllDevices: vi.fn(), requestDataExport: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: api }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { AccountSecurity } from './AccountSecurity';
import { useAuthStore } from '@/store/authStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/app/settings']}>
        <Routes>
          <Route path="/app/settings" element={<><AccountSecurity /><Where /></>} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function submitForm() {
  await userEvent.type(screen.getByLabelText('Current Password'), 'Old-Pass1');
  await userEvent.type(screen.getByLabelText('New Password'), 'New-Pass1');
  await userEvent.click(screen.getByRole('button', { name: 'Update Password' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ session: { access_token: 'old-at', expires_in: 3600 }, hasSession: true, dbUser: { id: 'u1' } as never, memberships: [] });
});

describe('<AccountSecurity /> changing the password (AUTH-08)', () => {
  it('keeps this device signed in with the new session and says other devices were signed out', async () => {
    api.changePassword.mockResolvedValue({ access_token: 'new-at', expires_in: 1800, other_devices_signed_out: true });
    mount();

    await submitForm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Password updated. Other devices were signed out.'));
    expect(useAuthStore.getState().session).toEqual({ access_token: 'new-at', expires_in: 1800 });
    expect(screen.getByTestId('where')).toHaveTextContent('/app/settings');
  });

  it('when the server could not start a new session, says so and goes to the login page', async () => {
    api.changePassword.mockResolvedValue({ session_ended: true });
    mount();

    await submitForm();

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/login'));
    expect(toast.success).toHaveBeenCalledWith('Password updated. Please sign in again.');
    expect(useAuthStore.getState().session).toBeNull();
  });

  it('a wrong current password shows the error and keeps the session', async () => {
    api.changePassword.mockRejectedValue(new Error('Current password is incorrect.'));
    mount();

    await submitForm();

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(useAuthStore.getState().session?.access_token).toBe('old-at');
  });
});

describe('<AccountSecurity /> for an account that signs in with Google (AUTH-20)', () => {
  it('offers an emailed password link instead of a form that can never work', () => {
    useAuthStore.setState({ dbUser: { id: 'u1', auth_provider: 'google' } as never });
    mount();

    expect(screen.queryByLabelText('Current Password')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update Password' })).not.toBeInTheDocument();
    expect(screen.getByText(/You sign in with Google/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a password link' })).toBeInTheDocument();
  });

  it('still shows the form for e-mail accounts and when the provider is unknown', () => {
    useAuthStore.setState({ dbUser: { id: 'u1', auth_provider: 'email' } as never });
    const { unmount } = mount();
    expect(screen.getByLabelText('Current Password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a password link' })).toBeInTheDocument();
    unmount();

    useAuthStore.setState({ dbUser: { id: 'u1' } as never });
    mount();
    expect(screen.getByLabelText('Current Password')).toBeInTheDocument();
  });

  it('keeps the other security cards for a Google account', () => {
    useAuthStore.setState({ dbUser: { id: 'u1', auth_provider: 'google' } as never });
    mount();

    expect(screen.getByRole('button', { name: 'Log out of all devices' })).toBeInTheDocument();
  });
});
