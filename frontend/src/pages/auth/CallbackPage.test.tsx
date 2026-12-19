import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const { auth, sb } = vi.hoisted(() => ({
  auth: { googleCallback: vi.fn(), establishSession: vi.fn(), register: vi.fn(), getMe: vi.fn() },
  sb: { getSession: vi.fn(), signOut: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/supabase', () => ({ supabase: { auth: sb } }));

import CallbackPage from './CallbackPage';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderCallback() {
  return render(
    <MemoryRouter initialEntries={['/auth/callback']}>
      <Routes>
        <Route path="/auth/callback" element={<CallbackPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const me = (memberships: unknown[]) => ({ user: { id: 'u1' }, memberships });
const membership = (id: string) => ({ workspace_id: id });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
  // Supabase sends people back here with ?code=... after Google or an email link
  window.history.pushState({}, '', '/auth/callback?code=abc');
  auth.googleCallback.mockResolvedValue({ access_token: 'tok', expires_in: 3600 });
  auth.register.mockResolvedValue({});
  sb.getSession.mockResolvedValue({ data: { session: null } });
  sb.signOut.mockResolvedValue({ error: null });
});

describe('<CallbackPage /> after Google or the email confirmation link', () => {
  it('returns to a pending invite for someone who already has a workspace', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockResolvedValue(me([membership('w1')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });

  it('returns to a pending invite for a brand-new account', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockResolvedValue(me([]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
  });

  it('keeps the pending invite when completing sign-in fails', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockRejectedValue(new Error('boom'));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(localStorage.getItem('pendingInviteToken')).toBe('abc123');
  });

  it('opens the dashboard for a single workspace when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([membership('w1')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('w1');
  });

  it('asks which workspace for several memberships when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([membership('w1'), membership('w2')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/select');
  });

  it('starts workspace creation for an account with none when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/create');
  });
});

describe('<CallbackPage /> session from the URL fragment (AUTH-02)', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/auth/callback#access_token=url-at&refresh_token=url-rt');
    sb.getSession.mockResolvedValue({
      data: { session: { access_token: 'url-at', refresh_token: 'url-rt', expires_in: 3600 } },
    });
    auth.establishSession.mockResolvedValue({ access_token: 'cookie-at', expires_in: 1800 });
    auth.getMe.mockResolvedValue(me([membership('w1')]));
  });

  it('hands the refresh token to the backend so the refresh cookie gets set', async () => {
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(auth.establishSession).toHaveBeenCalledWith('url-rt');
  });

  it('keeps only the access token the backend returned, not the one from the URL', async () => {
    renderCallback();
    await screen.findByTestId('where');

    expect(useAuthStore.getState().session?.access_token).toBe('cookie-at');
    expect(useAuthStore.getState().session?.expires_in).toBe(1800);
  });

  it('drops the library copy of the rotated session', async () => {
    renderCallback();
    await screen.findByTestId('where');

    expect(sb.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('goes back to login when the backend refuses the session', async () => {
    auth.establishSession.mockRejectedValue(new Error('refused'));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(useAuthStore.getState().session).toBeNull();
  });
});
