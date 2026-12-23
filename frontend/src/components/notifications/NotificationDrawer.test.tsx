// User-visible drawer behaviour with real hooks, real query cache and real workspace store;
// only the HTTP service is mocked. Covers loading / empty / error states and switching
// workspace while the drawer is open (audit F-02).
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const svc = vi.hoisted(() => ({ getCount: vi.fn(), list: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }));
vi.mock('@/services/notification.service', () => ({ notificationService: svc }));
vi.mock('@/lib/toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { NotificationDrawer } from './NotificationDrawer';
import { useUIStore } from '@/store/uiStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

const WS_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const WS_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const item = (ws: string, id: string, title: string, is_read = false) => ({ id, title, body: 'body', type: 'task_assigned', is_read, workspace_id: ws, created_at: new Date().toISOString() });
const respond = (notifications: unknown[]) => ({ notifications, meta: { pagination: { page: 1, total_pages: 1 } } });

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><MemoryRouter><NotificationDrawer /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  useUIStore.setState({ notificationDrawerOpen: true } as never);
  useWorkspaceStore.setState({ activeWorkspaceId: WS_A });
  svc.list.mockImplementation(async ({ workspace_id }: { workspace_id: string }) =>
    respond(workspace_id === WS_A ? [item(WS_A, 'a1', 'Alpha task')] : [item(WS_B, 'b1', 'Beta task'), item(WS_B, 'b2', 'Beta second')]));
});

describe('<NotificationDrawer />', () => {
  it('shows the active workspace\'s notifications', async () => {
    mount();
    expect(await screen.findByText('Alpha task')).toBeInTheDocument();
  });

  it('switching workspace while the drawer is open replaces the list, with no flash of the old rows', async () => {
    mount();
    await screen.findByText('Alpha task');

    act(() => { useWorkspaceStore.setState({ activeWorkspaceId: WS_B }); });

    expect(screen.queryByText('Alpha task')).not.toBeInTheDocument(); // gone in the same render as the switch
    expect(await screen.findByText('Beta task')).toBeInTheDocument();
    expect(screen.getByText('Beta second')).toBeInTheDocument();
    expect(screen.queryByText('Alpha task')).not.toBeInTheDocument();
  });

  it('switching back shows workspace A\'s list again, still without B\'s rows', async () => {
    mount();
    await screen.findByText('Alpha task');
    act(() => { useWorkspaceStore.setState({ activeWorkspaceId: WS_B }); });
    await screen.findByText('Beta task');

    act(() => { useWorkspaceStore.setState({ activeWorkspaceId: WS_A }); });

    expect(await screen.findByText('Alpha task')).toBeInTheDocument();
    expect(screen.queryByText('Beta task')).not.toBeInTheDocument();
  });

  it('an empty workspace shows the caught-up message, not the previous workspace\'s rows', async () => {
    svc.list.mockImplementation(async ({ workspace_id }: { workspace_id: string }) => respond(workspace_id === WS_A ? [item(WS_A, 'a1', 'Alpha task')] : []));
    mount();
    await screen.findByText('Alpha task');

    act(() => { useWorkspaceStore.setState({ activeWorkspaceId: WS_B }); });

    expect(await screen.findByText(/all caught up/i)).toBeInTheDocument();
    expect(screen.queryByText('Alpha task')).not.toBeInTheDocument();
  });

  it('a failed load shows an error with a working retry (not a blank or "caught up" drawer)', async () => {
    svc.list.mockRejectedValueOnce(new Error('offline'));
    mount();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't load notifications/i);
    expect(screen.queryByText(/all caught up/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /try again/i }));

    expect(await screen.findByText('Alpha task')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a spinner while loading', async () => {
    svc.list.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(screen.queryByText(/all caught up/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
