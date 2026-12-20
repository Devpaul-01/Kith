import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { toast } = vi.hoisted(() => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));
vi.mock('@/services/auth.service', () => ({ authService: { resetPassword: vi.fn() } }));

import ResetPasswordPage from './ResetPasswordPage';
import { useAuthStore } from '@/store/authStore';

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/auth/reset-password']}>
        <Routes>
          <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.getState().clear();
});

describe('<ResetPasswordPage />', () => {
  it('shows the form and keeps the access token from the reset link', async () => {
    window.history.pushState({}, '', '/auth/reset-password#access_token=at&refresh_token=rt&expires_in=3600&type=recovery');
    renderPage();

    expect(await screen.findByRole('button', { name: /update password/i })).toBeInTheDocument();
    expect(useAuthStore.getState().session?.access_token).toBe('at');
    expect(window.location.hash).toBe('');
  });

  it('sends people with an invalid or expired link to login', async () => {
    window.history.pushState({}, '', '/auth/reset-password#error=access_denied&error_code=otp_expired');
    renderPage();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/invalid or expired/i));
  });
});
