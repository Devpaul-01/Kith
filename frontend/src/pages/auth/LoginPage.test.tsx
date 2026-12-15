import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { auth } = vi.hoisted(() => ({ auth: { login: vi.fn(), getGoogleUrl: vi.fn() } }));
vi.mock('@/services/auth.service', () => ({ authService: auth }));

import LoginPage from './LoginPage';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderLogin() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function signIn() {
  await userEvent.type(screen.getByLabelText('Email'), 'chi@example.com');
  await userEvent.type(screen.getByLabelText('Password'), 'Secret123');
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

const user = { id: 'u1' };
const membership = (id: string) => ({ workspace_id: id });
const loginResponse = (memberships: unknown[], u: unknown = user) => ({
  access_token: 'tok',
  expires_in: 3600,
  user: u,
  memberships,
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
});

describe('<LoginPage /> after a successful sign-in', () => {
  it('returns to a pending invite instead of the dashboard', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.login.mockResolvedValue(loginResponse([membership('w1')]));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });

  it('returns to a pending invite when the account has no workspace yet', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.login.mockResolvedValue(loginResponse([]));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
  });

  it('keeps the pending invite when the profile could not be loaded', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.login.mockResolvedValue(loginResponse([], null));
    renderLogin();
    await signIn();

    await vi.waitFor(() => expect(auth.login).toHaveBeenCalled());
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
    expect(localStorage.getItem('pendingInviteToken')).toBe('abc123');
  });

  it('opens the dashboard for a single workspace when no invite is pending', async () => {
    auth.login.mockResolvedValue(loginResponse([membership('w1')]));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('w1');
  });

  it('asks which workspace for several memberships when no invite is pending', async () => {
    auth.login.mockResolvedValue(loginResponse([membership('w1'), membership('w2')]));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/select');
  });

  it('starts workspace creation for an account with none when no invite is pending', async () => {
    auth.login.mockResolvedValue(loginResponse([]));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/create');
  });
});

describe('<LoginPage /> when the email is not verified yet', () => {
  it('passes the typed email to the resend page so it does not have to be retyped', async () => {
    auth.login.mockRejectedValue({ status: 422, message: 'Please verify your email address before logging in.' });

    function VerifyEmailStub() {
      const email = (useLocation().state as { email?: string } | null)?.email;
      return <p data-testid="resend-email">{email ?? 'none'}</p>;
    }
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup/verify-email" element={<VerifyEmailStub />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await signIn();
    await userEvent.click(await screen.findByRole('link', { name: /resend link/i }));

    expect(await screen.findByTestId('resend-email')).toHaveTextContent('chi@example.com');
  });
});
