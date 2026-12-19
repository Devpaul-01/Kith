import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMe, reload } = vi.hoisted(() => ({ getMe: vi.fn(), reload: vi.fn() }));
vi.mock('@/services/auth.service', () => ({ authService: { getMe: () => getMe() } }));
vi.mock('@/router', () => ({ router: {} }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, RouterProvider: () => <div>the app</div> };
});

import { AppBootstrap } from './App';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

const SESSION = { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 } as any;
const mount = () => render(<QueryClientProvider client={new QueryClient()}><AppBootstrap /></QueryClientProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  document.body.innerHTML = '';
  useAuthStore.setState({ session: SESSION, dbUser: null, memberships: [] });
  useWorkspaceStore.setState({ activeWorkspaceId: null });
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload, href: 'https://app.kith.test/app/dashboard' } });
});

describe('AppBootstrap — startup failures', () => {
  it('loads the user and renders the app on success', async () => {
    getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
    mount();
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(useAuthStore.getState().dbUser?.id).toBe('u1');
  });

  it('OFFLINE launch (network error): keeps the session and shows the connection screen instead of signing out', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' });
    mount();

    expect(await screen.findByRole('alert')).toHaveTextContent(/offline|can’t reach/i);
    expect(useAuthStore.getState().session).toEqual(SESSION); // still signed in
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });

  it('a server error (5xx) also keeps the session', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, response: { status: 503 } });
    mount();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(useAuthStore.getState().session).toEqual(SESSION);
  });

  it('a rejected session (401/403) still signs the user out, as before', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, response: { status: 401 } });
    mount();

    expect(await screen.findByText('the app')).toBeInTheDocument(); // router decides (-> login)
    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('"Try again" reloads the app', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK' });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads by itself when the connection comes back', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK' });
    mount();
    await screen.findByRole('alert');
    window.dispatchEvent(new Event('online'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not call the API at all when there is no session (signed-out visitors / public pages)', async () => {
    useAuthStore.setState({ session: null });
    mount();
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(getMe).not.toHaveBeenCalled();
  });
});

// AUTH-04: a slow session restore must not bounce a signed-in user to /login
describe('AppBootstrap — slow session restore', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('after 3s shows "still connecting" instead of rendering the app without a session, then continues when the server answers', async () => {
    let resolveMe!: (v: unknown) => void;
    getMe.mockReturnValue(new Promise((r) => { resolveMe = r; }));
    mount();

    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });

    expect(screen.getByRole('status')).toHaveTextContent(/still connecting/i);
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
    expect(useAuthStore.getState().session).toEqual(SESSION);

    await act(async () => { resolveMe({ user: { id: 'u1' }, memberships: [] }); await vi.advanceTimersByTimeAsync(500); });

    expect(screen.getByText('the app')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(useAuthStore.getState().dbUser?.id).toBe('u1');
  });

  it('restores through the refresh cookie (no token in memory) and still waits past 3s', async () => {
    useAuthStore.setState({ session: null, hasSession: true });
    let resolveRefresh!: (v: string | null) => void;
    const refresh = vi.fn(() => new Promise<string | null>((r) => { resolveRefresh = r; }));
    useAuthStore.setState({ refreshAccessToken: refresh });
    getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
    mount();

    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.getByRole('status')).toHaveTextContent(/still connecting/i);
    expect(screen.queryByText('the app')).not.toBeInTheDocument();

    await act(async () => { resolveRefresh('fresh'); await vi.advanceTimersByTimeAsync(500); });
    expect(screen.getByText('the app')).toBeInTheDocument();
  });

  it('does not wait at all for a visitor with no session to restore', async () => {
    useAuthStore.setState({ session: null, hasSession: false });
    mount();

    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
