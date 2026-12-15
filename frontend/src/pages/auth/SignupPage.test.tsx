import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { auth } = vi.hoisted(() => ({
  auth: { signup: vi.fn(), getMe: vi.fn(), getGoogleUrl: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: auth }));

import SignupPage from './SignupPage';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderSignup(entry = '/signup') {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/signup" element={<SignupPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillAndSubmit() {
  await userEvent.type(screen.getByLabelText('Full name'), 'Chiamaka Invitee');
  await userEvent.type(screen.getByLabelText('Email address'), 'chi@example.com');
  await userEvent.type(screen.getByLabelText('Password'), 'Secret123');
  await userEvent.selectOptions(screen.getByLabelText('Country of residence'), 'Nigeria');
  await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
});

describe('<SignupPage /> when email confirmation is required', () => {
  beforeEach(() => {
    // No access token: the person has to click the link in their email first
    auth.signup.mockResolvedValue({ message: 'Please check your email', email: 'chi@example.com' });
  });

  it('remembers the invite from the link so the confirmation link can resume it', async () => {
    renderSignup('/signup?invite=abc123');
    await fillAndSubmit();

    expect(await screen.findByTestId('where')).toHaveTextContent('/signup/verify-email');
    expect(localStorage.getItem('pendingInviteToken')).toBe('abc123');
  });

  it('leaves an invite saved from the invite page untouched when the link carries none', async () => {
    localStorage.setItem('pendingInviteToken', 'fromInvitePage');
    renderSignup('/signup');
    await fillAndSubmit();

    expect(await screen.findByTestId('where')).toHaveTextContent('/signup/verify-email');
    expect(localStorage.getItem('pendingInviteToken')).toBe('fromInvitePage');
  });

  it('saves nothing for an ordinary signup', async () => {
    renderSignup('/signup');
    await fillAndSubmit();

    expect(await screen.findByTestId('where')).toHaveTextContent('/signup/verify-email');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });
});

describe('<SignupPage /> when the account is usable straight away', () => {
  beforeEach(() => {
    auth.signup.mockResolvedValue({ access_token: 'tok', expires_in: 3600 });
    auth.getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
  });

  it('returns to the invite saved from the invite page', async () => {
    localStorage.setItem('pendingInviteToken', 'fromInvitePage');
    renderSignup('/signup');
    await fillAndSubmit();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/fromInvitePage');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });

  it('returns to the invite carried by the signup link', async () => {
    renderSignup('/signup?invite=abc123');
    await fillAndSubmit();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
  });
});
