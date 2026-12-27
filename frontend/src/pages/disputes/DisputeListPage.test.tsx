import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWorkspaceStore } from '@/store/workspaceStore';

const { svc } = vi.hoisted(() => ({ svc: { list: vi.fn() } }));
vi.mock('@/services/dispute.service', () => ({ disputeService: svc }));

import DisputeListPage from './DisputeListPage';

const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();

const row = (over: Record<string, unknown> = {}) => ({
  id: 'd-1', workspace_id: 'ws-1', ledger_entry_id: 'le-1', raised_by: 'm-1', raised_by_name: 'Bayo',
  reason: 'I paid this already', status: 'open', outcome: null, resolution_note: null,
  raised_at: twoHoursAgo, original_amount: 100, original_currency: 'EUR', base_amount: 108, note_count: 0,
  ...over,
});

const page = (disputes: unknown[], total = disputes.length, pageNo = 1) => ({
  disputes, meta: { pagination: { page: pageNo, per_page: 20, total, total_pages: Math.ceil(total / 20) } },
});

function apiError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true, response: { status, data: { error: { code: 'INTERNAL', message: 'boom' } } },
  });
}

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={qc}><MemoryRouter><DisputeListPage /></MemoryRouter></QueryClientProvider>,
  );
  return { qc, ...utils };
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({
    activeWorkspaceId: 'ws-1',
    workspace: { id: 'ws-1', name: 'Home', base_currency: 'USD' } as never,
    member: { id: 'm-admin', role: 'admin' } as never,
  });
});

describe('<DisputeListPage />', () => {
  it('F05: shows the amount in the currency it was paid in, never the base figure with the original symbol', async () => {
    svc.list.mockResolvedValue(page([row()]));
    mount();
    expect(await screen.findByText(/€100/)).toBeInTheDocument();
    expect(screen.queryByText(/€108/)).not.toBeInTheDocument();
  });

  it('F07: shows when each dispute was raised', async () => {
    svc.list.mockResolvedValue(page([row()]));
    mount();
    expect(await screen.findByText(/about 2 hours ago/)).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('F03: a resolved dispute shows what was decided', async () => {
    svc.list.mockResolvedValue(page([
      row({ id: 'd-2', status: 'resolved', outcome: 'payment_invalid' }),
      row({ id: 'd-3', status: 'resolved', outcome: 'payment_valid' }),
      row({ id: 'd-4', status: 'resolved', outcome: null }),
    ]));
    mount();
    expect(await screen.findByText('Payment reversed')).toBeInTheDocument();
    expect(screen.getByText('Payment upheld')).toBeInTheDocument();
    expect(screen.getByText('Outcome not recorded')).toBeInTheDocument();
  });

  it('F06: a failed request shows an error with retry, not "No disputes"', async () => {
    svc.list.mockRejectedValueOnce(apiError(500)).mockResolvedValue(page([row()]));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load disputes');
    expect(screen.queryByText('No disputes')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/I paid this already/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('F06: a network failure is reported as such', async () => {
    svc.list.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not reach the server');
  });

  it('keeps the genuine empty state for a workspace with no disputes', async () => {
    svc.list.mockResolvedValue(page([]));
    mount();
    expect(await screen.findByText('No disputes')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a11y: each dispute is a real link, so it can be opened with the keyboard', async () => {
    svc.list.mockResolvedValue(page([row(), row({ id: 'd-9', reason: 'second one' })]));
    mount();
    const links = await screen.findAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/app/disputes/d-1', '/app/disputes/d-9']);
    for (let i = 0; i < 10 && document.activeElement !== links[0]; i++) await userEvent.tab();
    expect(links[0]).toHaveFocus();
  });

  it('filters by status and says which filter is empty', async () => {
    svc.list.mockImplementation((_w: string, p?: { status?: string }) =>
      Promise.resolve(p?.status === 'open' ? page([]) : page([row({ status: 'resolved', outcome: 'payment_valid' })])));
    mount();
    await screen.findByText('Payment upheld');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('No open disputes')).toBeInTheDocument();
    expect(svc.list).toHaveBeenLastCalledWith('ws-1', expect.objectContaining({ status: 'open', page: 1 }));
    expect(screen.getByRole('button', { name: 'Open' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('pages through more than one screen of disputes (older ones were unreachable)', async () => {
    svc.list.mockImplementation((_w: string, p?: { page?: number }) =>
      Promise.resolve(page([row({ id: `d-p${p?.page}`, reason: `page ${p?.page} dispute` })], 25, p?.page)));
    mount();
    await screen.findByText('page 1 dispute');
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('page 2 dispute')).toBeInTheDocument();
  });

  it('switching workspace never shows the previous workspace\'s disputes', async () => {
    let resolveSecond!: (v: unknown) => void;
    svc.list.mockImplementation((w: string) =>
      w === 'ws-1'
        ? Promise.resolve(page([row({ reason: 'secret of workspace one' })]))
        : new Promise((r) => { resolveSecond = r; }));
    mount();
    await screen.findByText('secret of workspace one');
    act(() => { useWorkspaceStore.setState({ activeWorkspaceId: 'ws-2' }); });
    await waitFor(() => expect(screen.queryByText('secret of workspace one')).not.toBeInTheDocument());
    await act(async () => { resolveSecond(page([row({ id: 'd-w2', reason: 'workspace two dispute' })])); });
    expect(await screen.findByText('workspace two dispute')).toBeInTheDocument();
  });
});
