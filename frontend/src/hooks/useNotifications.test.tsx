// Regression tests for the notification hooks: workspace-scoped caching (audit F-02) and
// workspace-aware mark-as-read with failure feedback (audit F-01). The service layer is mocked;
// React Query, the workspace store and the hooks are real.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const svc = vi.hoisted(() => ({ getCount: vi.fn(), list: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/services/notification.service', () => ({ notificationService: svc }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { useNotifications, useNotificationCount, useMarkRead } from './useNotifications';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { KEYS } from '@/constants/queryKeys';

const WS_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const WS_B = 'bbbbbbbb-0000-4000-8000-000000000002';

const page = (ws: string, titles: string[]) => ({ notifications: titles.map((t, i) => ({ id: `${ws}-${i}`, title: t, is_read: false, workspace_id: ws })), meta: { pagination: { page: 1, total_pages: 1 } } });
type Pages = { pages: Array<{ notifications: Array<{ title: string }> }> } | undefined;
const firstTitle = (d: unknown) => (d as Pages)?.pages[0].notifications[0].title;
const allTitles = (d: unknown) => (d as Pages)?.pages[0].notifications.map((n) => n.title);
const counts: Record<string, number> = { [WS_A]: 3, [WS_B]: 7 };

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, wrapper };
}
const switchTo = (id: string | null) => act(() => { useWorkspaceStore.setState({ activeWorkspaceId: id }); });

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ activeWorkspaceId: WS_A });
  svc.list.mockImplementation(async ({ workspace_id }: { workspace_id: string }) => page(workspace_id, [workspace_id === WS_A ? 'A-1' : 'B-1', workspace_id === WS_A ? 'A-2' : 'B-2']));
  svc.getCount.mockImplementation(async (ws: string) => ({ data: { unread_count: counts[ws] } }));
  svc.markRead.mockResolvedValue({});
});

describe('query keys (F-02)', () => {
  it('list and count are keyed by workspace, under a shared prefix', () => {
    expect(KEYS.notifications(WS_A)).toEqual(['notifications', WS_A, 'list']);
    expect(KEYS.notificationCount(WS_A)).toEqual(['notifications', WS_A, 'count']);
    expect(KEYS.notifications(WS_A)).not.toEqual(KEYS.notifications(WS_B));
    expect(KEYS.notificationCount(WS_A)).not.toEqual(KEYS.notificationCount(WS_B));
    expect(KEYS.notificationsRoot()).toEqual(['notifications']);
  });
});

describe('useNotifications / useNotificationCount — workspace isolation (F-02)', () => {
  it('loads A, switches to B and shows B\'s data immediately-empty then B\'s (never A\'s)', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => ({ list: useNotifications(), count: useNotificationCount() as UseQueryResult<any> }), { wrapper });
    await waitFor(() => expect(firstTitle(result.current.list.data)).toBe('A-1'));
    await waitFor(() => expect(result.current.count.data.data.unread_count).toBe(3));

    switchTo(WS_B);

    // The very first render after the switch must not carry A's data.
    expect(result.current.list.data).toBeUndefined();
    expect(result.current.count.data).toBeUndefined();
    await waitFor(() => expect(firstTitle(result.current.list.data)).toBe('B-1'));
    await waitFor(() => expect(result.current.count.data.data.unread_count).toBe(7));
    expect(svc.list).toHaveBeenLastCalledWith(expect.objectContaining({ workspace_id: WS_B }));
    expect(svc.getCount).toHaveBeenLastCalledWith(WS_B);
  });

  it('switching back to A shows A\'s own cache, untouched by B', async () => {
    const { wrapper, qc } = setup();
    const { result } = renderHook(() => ({ list: useNotifications(), count: useNotificationCount() as UseQueryResult<any> }), { wrapper });
    await waitFor(() => expect(result.current.count.data?.data.unread_count).toBe(3));
    switchTo(WS_B);
    await waitFor(() => expect(result.current.count.data?.data.unread_count).toBe(7));

    switchTo(WS_A);

    expect(firstTitle(result.current.list.data)).toBe('A-1'); // from A's own entry
    expect(qc.getQueryData(KEYS.notificationCount(WS_B))).toBeDefined();
    expect((qc.getQueryData(KEYS.notificationCount(WS_A)) as any).data.unread_count).toBe(3);
    expect((qc.getQueryData(KEYS.notificationCount(WS_B)) as any).data.unread_count).toBe(7);
  });

  it('a slow response for A that lands after switching to B never appears as B\'s data', async () => {
    let resolveA: (v: unknown) => void = () => {};
    svc.list.mockImplementation(({ workspace_id }: { workspace_id: string }) =>
      workspace_id === WS_A ? new Promise((r) => { resolveA = r; }) : Promise.resolve(page(WS_B, ['B-1'])));
    const { wrapper, qc } = setup();
    const { result } = renderHook(() => useNotifications(), { wrapper });
    await waitFor(() => expect(svc.list).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: WS_A })));

    switchTo(WS_B);
    await waitFor(() => expect(firstTitle(result.current.data)).toBe('B-1'));
    await act(async () => { resolveA(page(WS_A, ['A-LATE'])); });

    expect(allTitles(result.current.data)).toEqual(['B-1']);
    expect((qc.getQueryData(KEYS.notifications(WS_A)) as any).pages[0].notifications[0].title).toBe('A-LATE'); // parked under A
  });

  it('fast consecutive switches settle on the last workspace with its own data', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useNotificationCount() as UseQueryResult<any>, { wrapper });
    for (const ws of [WS_B, WS_A, WS_B, WS_A, WS_B]) switchTo(ws);

    await waitFor(() => expect(result.current.data?.data.unread_count).toBe(7));
    expect(result.current.data?.data.unread_count).not.toBe(3);
  });

  it('does not query at all without an active workspace (no server-side "newest workspace" guess)', async () => {
    useWorkspaceStore.setState({ activeWorkspaceId: null });
    const { wrapper } = setup();
    renderHook(() => ({ l: useNotifications(), c: useNotificationCount() }), { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(svc.list).not.toHaveBeenCalled();
    expect(svc.getCount).not.toHaveBeenCalled();
  });

  it('a failed fetch for B surfaces as an error for B only; A\'s cached data is intact', async () => {
    const { wrapper, qc } = setup();
    const { result } = renderHook(() => useNotifications(), { wrapper });
    await waitFor(() => expect(firstTitle(result.current.data)).toBe('A-1'));
    svc.list.mockRejectedValueOnce(new Error('network'));

    switchTo(WS_B);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect((qc.getQueryData(KEYS.notifications(WS_A)) as any).pages[0].notifications[0].title).toBe('A-1');
  });

  it('shows a loading state (not stale rows) while the new workspace loads', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useNotifications(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    svc.list.mockImplementationOnce(() => new Promise(() => {}));

    switchTo(WS_B);

    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBeUndefined();
  });
});

describe('useMarkRead (F-01)', () => {
  it('sends the ACTIVE workspace id with the request', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useMarkRead(), { wrapper });

    await act(async () => { await result.current.mutateAsync('n-1'); });

    expect(svc.markRead).toHaveBeenCalledWith('n-1', WS_A);
  });

  it('on success refreshes that workspace\'s list and badge, and not another workspace\'s', async () => {
    const { wrapper, qc } = setup();
    const { result } = renderHook(() => ({ read: useMarkRead(), count: useNotificationCount() as UseQueryResult<any> }), { wrapper });
    await waitFor(() => expect(result.current.count.data?.data.unread_count).toBe(3));
    qc.setQueryData(KEYS.notificationCount(WS_B), { data: { unread_count: 7 } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    counts[WS_A] = 2;

    await act(async () => { await result.current.read.mutateAsync('n-1'); });

    expect(spy).toHaveBeenCalledWith({ queryKey: KEYS.notifications(WS_A) });
    expect(spy).toHaveBeenCalledWith({ queryKey: KEYS.notificationCount(WS_A) });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: KEYS.notificationCount(WS_B) });
    await waitFor(() => expect(result.current.count.data?.data.unread_count).toBe(2)); // badge updated
    counts[WS_A] = 3;
  });

  it('a failed mark-as-read shows an error toast and leaves caches alone', async () => {
    svc.markRead.mockRejectedValueOnce(new Error('404'));
    const { wrapper, qc } = setup();
    const { result } = renderHook(() => useMarkRead(), { wrapper });
    const spy = vi.spyOn(qc, 'invalidateQueries');

    await act(async () => { await result.current.mutateAsync('n-1').catch(() => {}); });

    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/couldn't mark this notification as read/i));
    expect(spy).not.toHaveBeenCalled();
  });

  it('still reports the failure when the caller has unmounted (drawer closes on tap)', async () => {
    let rej: (e: Error) => void = () => {};
    svc.markRead.mockImplementationOnce(() => new Promise((_, r) => { rej = r; }));
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useMarkRead(), { wrapper });
    await act(async () => { result.current.mutate('n-1'); });
    await waitFor(() => expect(svc.markRead).toHaveBeenCalled()); // request is in flight

    unmount();
    await act(async () => { rej(new Error('offline')); });

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });
});

describe('useMarkRead — workspace switched while the request is in flight', () => {
  it('invalidates the workspace the read was made in, not the one now active', async () => {
    let finish!: () => void;
    svc.markRead.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { wrapper, qc } = setup();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => useMarkRead(), { wrapper });

    act(() => { result.current.mutate('n-1'); });
    await waitFor(() => expect(svc.markRead).toHaveBeenCalled());
    switchTo(WS_B);
    await act(async () => { finish(); });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy).toHaveBeenCalledWith({ queryKey: KEYS.notifications(WS_A) });
    expect(spy).toHaveBeenCalledWith({ queryKey: KEYS.notificationCount(WS_A) });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: KEYS.notifications(WS_B) });
  });
});
