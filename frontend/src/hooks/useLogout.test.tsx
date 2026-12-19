import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const { auth, toast } = vi.hoisted(() => ({
  auth: { logout: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { useLogout } from './useLogout';
import { useAuthStore } from '@/store/authStore';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>{children}</MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.getState().setSession('tok', 3600);
});

describe('useLogout (AUTH-17)', () => {
  it('clears local state and stays quiet when the server confirms', async () => {
    auth.logout.mockResolvedValue({});
    const { result } = renderHook(() => useLogout(), { wrapper });
    act(() => result.current.logout());

    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(toast.error).not.toHaveBeenCalled();
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });

  it('retries once and stays quiet when the second attempt works', async () => {
    auth.logout.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({});
    const { result } = renderHook(() => useLogout(), { wrapper });
    act(() => result.current.logout());

    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(auth.logout).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('still signs out locally but warns that the server session may be open when offline', async () => {
    auth.logout.mockRejectedValue(new Error('Network Error'));
    const { result } = renderHook(() => useLogout(), { wrapper });
    act(() => result.current.logout());

    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/may still be open/i));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/sign out of all devices/i));
  });

  it('treats a 401 as already signed out on the server', async () => {
    auth.logout.mockRejectedValue({ response: { status: 401 } });
    const { result } = renderHook(() => useLogout(), { wrapper });
    act(() => result.current.logout());

    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
