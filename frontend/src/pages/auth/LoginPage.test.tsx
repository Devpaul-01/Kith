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

function renderLogin(entry: string | { pathname: string; state?: unknown } = '/login') {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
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

// What the axios interceptor actually rejects with: an AxiosError, not a hand-built {status, message}.
const axiosError = (status: number, message: string) => Object.assign(new Error(`Request failed with status code ${status}`), {
  isAxiosError: true,
  response: { status, data: { error: { code: 'BUSINESS_RULE_VIOLATION', message } } },
});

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

  // AUTH-11: an account with no profile row used to dead-end on "contact support"
  it('sends an account with no profile row to profile setup and keeps the pending invite', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.login.mockResolvedValue(loginResponse([], null));
    renderLogin();
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/register');
    expect(localStorage.getItem('pendingInviteToken')).toBe('abc123');
    expect(useAuthStore.getState().session?.access_token).toBe('tok');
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

describe('<LoginPage /> returning to the page that was asked for (AUTH-16)', () => {
  const from = { pathname: '/app/timeline', search: '?tab=past', hash: '' };

  it('goes back to the requested page for a single workspace', async () => {
    auth.login.mockResolvedValue(loginResponse([membership('w1')]));
    renderLogin({ pathname: '/login', state: { from } });
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/timeline');
  });

  it('goes back to the requested page when the last-used workspace is still one of theirs', async () => {
    useWorkspaceStore.getState().setActive('w2');
    auth.login.mockResolvedValue(loginResponse([membership('w1'), membership('w2')]));
    renderLogin({ pathname: '/login', state: { from } });
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/timeline');
  });

  it('asks which workspace first when there are several and none is remembered', async () => {
    auth.login.mockResolvedValue(loginResponse([membership('w1'), membership('w2')]));
    renderLogin({ pathname: '/login', state: { from } });
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/select');
  });

  it('ignores a return path that is not inside the app', async () => {
    auth.login.mockResolvedValue(loginResponse([membership('w1')]));
    renderLogin({ pathname: '/login', state: { from: { pathname: '//evil.com/app/x' } } });
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
  });

  it('a pending invite still wins over the requested page', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.login.mockResolvedValue(loginResponse([membership('w1')]));
    renderLogin({ pathname: '/login', state: { from } });
    await signIn();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
  });
});

describe('<LoginPage /> when the email is not verified yet', () => {
  it('passes the typed email to the resend page so it does not have to be retyped', async () => {
    auth.login.mockRejectedValue(axiosError(422, 'Please verify your email address before logging in.'));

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

  // AUTH-06: the banner never appeared because the page read err.status off the raw AxiosError
  it('shows the "Resend link" banner for a real AxiosError 422 from the API', async () => {
    auth.login.mockRejectedValue(axiosError(422, 'Please verify your email address before logging in.'));
    renderLogin();

    await signIn();

    expect(await screen.findByRole('link', { name: /resend link/i })).toBeInTheDocument();
    expect(screen.getByText(/please verify your email before logging in/i)).toBeInTheDocument();
  });

  it('does not show the banner for a wrong password (401)', async () => {
    auth.login.mockRejectedValue(axiosError(401, 'Invalid email or password.'));
    renderLogin();

    await signIn();

    await vi.waitFor(() => expect(auth.login).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: /resend link/i })).not.toBeInTheDocument();
  });
});
