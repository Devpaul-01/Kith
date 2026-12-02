import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const { fb, dev, toastMock } = vi.hoisted(() => ({
  fb: { getPermission: vi.fn(), onForegroundMessage: vi.fn() },
  dev: { syncDeviceToken: vi.fn() },
  toastMock: Object.assign(vi.fn(), { custom: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock('@/services/firebase', () => ({
  getPermission: () => fb.getPermission(),
  onForegroundMessage: (...a: unknown[]) => fb.onForegroundMessage(...a),
}));
vi.mock('@/services/pushDevice', () => ({ syncDeviceToken: (...a: unknown[]) => dev.syncDeviceToken(...a) }));
vi.mock('react-hot-toast', () => ({ default: toastMock }));

import { usePushLifecycle } from './usePushLifecycle';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { writeRegistration } from '@/services/pushRegistration';

const WS_A = 'aaaaaaaa-1111-4222-8333-444455556666';
const WS_B = 'bbbbbbbb-1111-4222-8333-444455556666';
const CONTAINER = '3f9c1c0e-8a55-4d7e-9b5c-0d1f2a3b4c5d';

let qc: QueryClient;
let location: ReturnType<typeof useLocation>;
function LocationSpy() { location = useLocation(); return null; }
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}><MemoryRouter initialEntries={['/app/dashboard']}><LocationSpy />{children}</MemoryRouter></QueryClientProvider>
);

// Fake navigator.serviceWorker with a message bus
let swListeners: Array<(e: MessageEvent) => void>;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  qc = new QueryClient();
  swListeners = [];
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (_: string, fn: (e: MessageEvent) => void) => swListeners.push(fn),
      removeEventListener: (_: string, fn: (e: MessageEvent) => void) => { swListeners = swListeners.filter((l) => l !== fn); },
    },
  });
  fb.getPermission.mockReturnValue('granted');
  fb.onForegroundMessage.mockResolvedValue(vi.fn());
  dev.syncDeviceToken.mockResolvedValue('unchanged');
  useWorkspaceStore.setState({ activeWorkspaceId: WS_A });
  useAuthStore.setState({
    session: { access_token: 't', expires_in: 1 } as any,
    dbUser: { id: 'u1', push_enabled: true } as any,
    memberships: [{ workspace_id: WS_A }, { workspace_id: WS_B }] as any,
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const emit = (data: unknown) => act(() => { swListeners.forEach((l) => l({ data } as MessageEvent)); });

describe('usePushLifecycle — token sync', () => {
  it('syncs this device\'s token for the signed-in user on mount', () => {
    renderHook(() => usePushLifecycle(), { wrapper });
    expect(dev.syncDeviceToken).toHaveBeenCalledWith('u1', true);
  });

  it('does nothing when signed out', () => {
    useAuthStore.setState({ dbUser: null });
    renderHook(() => usePushLifecycle(), { wrapper });
    expect(dev.syncDeviceToken).not.toHaveBeenCalled();
  });
});

describe('usePushLifecycle — notification click from the service worker', () => {
  it('navigates in-app and switches to the notification\'s workspace', () => {
    renderHook(() => usePushLifecycle(), { wrapper });

    emit({ type: 'KITH_PUSH_NAVIGATE', target: { path: `/app/containers/${CONTAINER}`, workspaceId: WS_B } });

    expect(location.pathname).toBe(`/app/containers/${CONTAINER}`);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(WS_B);
  });

  it('will NOT switch to a workspace the user is not a member of', () => {
    renderHook(() => usePushLifecycle(), { wrapper });

    emit({ type: 'KITH_PUSH_NAVIGATE', target: { path: '/app/notifications', workspaceId: 'cccccccc-9999-4222-8333-444455556666' } });

    expect(location.pathname).toBe('/app/notifications');
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(WS_A);
  });

  it('ignores unrelated and malformed messages (incl. attempts to leave /app)', () => {
    renderHook(() => usePushLifecycle(), { wrapper });
    emit({ type: 'SOMETHING_ELSE' });
    emit({ type: 'KITH_PUSH_NAVIGATE', target: { path: 'https://evil.example' } });
    emit(null);
    expect(location.pathname).toBe('/app/dashboard');
  });

  it('stops listening on unmount', () => {
    const { unmount } = renderHook(() => usePushLifecycle(), { wrapper });
    expect(swListeners).toHaveLength(1);
    unmount();
    expect(swListeners).toHaveLength(0);
  });
});

describe('usePushLifecycle — foreground messages', () => {
  const register = () => writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: Date.now() });

  it('subscribes only when push is on, this device registered, and permission is granted', async () => {
    register();
    renderHook(() => usePushLifecycle(), { wrapper });
    await waitFor(() => expect(fb.onForegroundMessage).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['this device never registered', () => undefined, 'granted', true],
    ['permission is not granted', register, 'default', true],
    ['account push is off', register, 'granted', false],
  ])('does not load Firebase when %s', async (_n, setup, perm, accountOn) => {
    setup();
    fb.getPermission.mockReturnValue(perm);
    useAuthStore.setState({ dbUser: { id: 'u1', push_enabled: accountOn } as any });
    renderHook(() => usePushLifecycle(), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(fb.onForegroundMessage).not.toHaveBeenCalled();
  });

  it('on a message: refreshes the notification list + badge and shows an in-app alert', async () => {
    register();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    renderHook(() => usePushLifecycle(), { wrapper });
    await waitFor(() => expect(fb.onForegroundMessage).toHaveBeenCalled());

    const handler = fb.onForegroundMessage.mock.calls[0][0];
    act(() => handler({ notification: { title: 'Payment received', body: 'Ada paid 20 USD' }, data: { reference_type: 'container', reference_id: CONTAINER, workspace_id: WS_B } }));

    expect(spy).toHaveBeenCalledWith({ queryKey: ['notifications'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['notifications', 'count'] });
    expect(toastMock.custom).toHaveBeenCalledTimes(1);
  });

  it('a message without visible text refreshes data but shows no empty alert', async () => {
    register();
    renderHook(() => usePushLifecycle(), { wrapper });
    await waitFor(() => expect(fb.onForegroundMessage).toHaveBeenCalled());

    act(() => fb.onForegroundMessage.mock.calls[0][0]({ data: { reference_type: 'container' } }));

    expect(toastMock.custom).not.toHaveBeenCalled();
  });

  it('unsubscribes on unmount, including when Firebase resolves after unmount', async () => {
    register();
    const off = vi.fn();
    let resolve!: (fn: () => void) => void;
    fb.onForegroundMessage.mockReturnValue(new Promise((r) => { resolve = r; }));

    const { unmount } = renderHook(() => usePushLifecycle(), { wrapper });
    unmount();
    resolve(off);
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  });

  it('survives Firebase failing to load', async () => {
    register();
    fb.onForegroundMessage.mockRejectedValue(new Error('chunk load failed'));
    expect(() => renderHook(() => usePushLifecycle(), { wrapper })).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });
});
