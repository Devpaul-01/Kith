import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import VerifyEmailPage from './VerifyEmailPage';
import { authService } from '@/services/auth.service';

vi.mock('@/services/auth.service', () => ({
  authService: { resendVerification: vi.fn(), forgotPassword: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

function renderPage(state?: { email?: string }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: '/signup/verify-email', state }]}>
        <VerifyEmailPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('<VerifyEmailPage />', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('resends the verification email, not a password reset (regression)', async () => {
    vi.mocked(authService.resendVerification).mockResolvedValue({});
    renderPage({ email: 'new@example.com' });

    await userEvent.click(screen.getByRole('button', { name: /resend verification email/i }));

    await waitFor(() => expect(authService.resendVerification).toHaveBeenCalledWith('new@example.com'));
    expect(authService.forgotPassword).not.toHaveBeenCalled();
  });

  it('asks for an email when it was not passed in, and will not send to a placeholder', async () => {
    vi.mocked(authService.resendVerification).mockResolvedValue({});
    renderPage();

    const button = screen.getByRole('button', { name: /resend verification email/i });
    expect(button).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/email address/i), 'typed@example.com');
    expect(button).toBeEnabled();
    await userEvent.click(button);

    await waitFor(() => expect(authService.resendVerification).toHaveBeenCalledWith('typed@example.com'));
  });
});
