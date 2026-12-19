import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { auth, toast } = vi.hoisted(() => ({
  auth: { forgotPassword: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import ForgotPasswordPage from './ForgotPasswordPage';

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
      <MemoryRouter><ForgotPasswordPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

async function submit() {
  await userEvent.type(screen.getByLabelText('Email'), 'chi@example.com');
  await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
}

beforeEach(() => { vi.clearAllMocks(); });

describe('<ForgotPasswordPage /> (AUTH-10)', () => {
  it('says the link was sent when the server accepted the request', async () => {
    auth.forgotPassword.mockResolvedValue({ message: 'ok' });
    mount();

    await submit();

    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('does NOT claim the link was sent when the request failed (offline), and lets the user retry', async () => {
    auth.forgotPassword.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    mount();

    await submit();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not reach the server/i)));
    expect(screen.queryByText('Check your email')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send reset link' })).toBeEnabled();
  });

  it('shows the server message for a rate limit instead of a false success', async () => {
    auth.forgotPassword.mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true,
      response: { status: 429, data: { error: { code: 'RATE_LIMITED', message: 'Too many reset requests for this account. Try again in a few minutes.' } } },
    }));
    mount();

    await submit();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too many reset requests for this account. Try again in a few minutes.'));
    expect(screen.queryByText('Check your email')).not.toBeInTheDocument();
  });
});
