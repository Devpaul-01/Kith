// Dispute entry points on the ledger page: raising (audit F08, F11) and finding
// your own dispute again (F01).
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { KEYS } from '@/constants/queryKeys';

const { http, ledger } = vi.hoisted(() => ({
  http: { get: vi.fn(), post: vi.fn() },
  ledger: { list: vi.fn() },
}));
vi.mock('@/lib/axios', () => ({ api: http }));
vi.mock('@/services/ledger.service', () => ({ ledgerService: ledger }));
vi.mock('@/services/participant.service', () => ({ participantService: { list: vi.fn().mockResolvedValue({ participants: [] }) } }));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import ContainerLedgerPage from './ContainerLedgerPage';

const entry = (id: string, status: string, contributor = 'm-me') => ({
  id, workspace_id: 'ws-1', container_id: 'c-1', entry_type: 'contribution', contributor_id: contributor,
  contributor_name: `Person ${id}`, original_amount: 100, original_currency: 'USD', base_amount: 100,
  status, proofs: [], recorded_at: new Date().toISOString(), is_crypto: false,
});

function mount(entries: unknown[], { mine = [] as unknown[], role = 'member' } = {}) {
  useWorkspaceStore.setState({
    activeWorkspaceId: 'ws-1',
    workspace: { id: 'ws-1', name: 'Home', base_currency: 'USD' } as never,
    member: { id: 'm-me', role } as never,
  });
  ledger.list.mockResolvedValue({ entries, meta: { pagination: { page: 1, per_page: 20, total: entries.length } } });
  http.get.mockImplementation((url: string) =>
    url.endsWith('/disputes/mine') ? Promise.resolve({ data: { disputes: mine } }) : Promise.reject(new Error(`unexpected GET ${url}`)));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/app/containers/c-1/ledger']}>
        <Routes><Route path="/app/containers/:id/ledger" element={<ContainerLedgerPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc, invalidate };
}

async function openRaiseModal() {
  await userEvent.click(await screen.findByRole('button', { name: 'Raise dispute' }));
  return screen.getByLabelText('Reason for dispute');
}

beforeEach(() => { vi.clearAllMocks(); });

describe('<ContainerLedgerPage /> dispute entry points', () => {
  it('F08: a whitespace-only reason is refused in the form and never sent', async () => {
    mount([entry('e1', 'confirmed')]);
    await userEvent.type(await openRaiseModal(), '          ');
    await userEvent.click(screen.getByRole('button', { name: 'Submit dispute' }));
    expect(await screen.findByText(/min 5 characters/)).toBeInTheDocument();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('F08: the reason is sent trimmed', async () => {
    http.post.mockResolvedValue({ data: { dispute: { id: 'd-1' } } });
    mount([entry('e1', 'confirmed')]);
    await userEvent.type(await openRaiseModal(), '   Wrong amount   ');
    await userEvent.click(screen.getByRole('button', { name: 'Submit dispute' }));
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(
      '/v1/workspaces/ws-1/containers/c-1/ledger/e1/dispute', { reason: 'Wrong amount' }));
  });

  it('F11: raising refreshes the dispute lists, the dashboard and the container data', async () => {
    http.post.mockResolvedValue({ data: { dispute: { id: 'd-1' } } });
    const { invalidate } = mount([entry('e1', 'confirmed')]);
    await userEvent.type(await openRaiseModal(), 'This is not what I paid');
    await userEvent.click(screen.getByRole('button', { name: 'Submit dispute' }));
    await waitFor(() => {
      const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey?: unknown })?.queryKey));
      expect(keys).toContain(JSON.stringify(KEYS.disputes('ws-1')));
      expect(keys).toContain(JSON.stringify(KEYS.dashboard('ws-1')));
      expect(keys).toContain(JSON.stringify(KEYS.container('ws-1', 'c-1')));
    });
  });

  it('F01: a contributor gets a "View dispute" link on their own disputed and resolved rows', async () => {
    mount([entry('e1', 'disputed'), entry('e2', 'resolved'), entry('e3', 'confirmed')], {
      mine: [{ id: 'd-1', ledger_entry_id: 'e1' }, { id: 'd-2', ledger_entry_id: 'e2' }],
    });
    const links = await screen.findAllByRole('link', { name: 'View dispute' });
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/app/disputes/d-1', '/app/disputes/d-2']);
  });

  it('F01: no link for a dispute the viewer cannot open (not theirs)', async () => {
    mount([entry('e1', 'disputed')], { mine: [] });
    await screen.findByText('Person e1');
    await waitFor(() => expect(http.get).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'View dispute' })).not.toBeInTheDocument();
  });

  it('offers "Remove proof" only where the server allows the owner to (not once disputed or settled)', async () => {
    const withProof = (id: string, status: string) => ({ ...entry(id, status), proofs: [{ url: 'p/a.png', name: 'a.png' }] });
    mount([withProof('e1', 'disputed'), withProof('e2', 'resolved'), withProof('e3', 'confirmed'), withProof('e4', 'pending')]);
    await screen.findByText('Person e1');
    expect(screen.getAllByRole('button', { name: 'View proof' })).toHaveLength(4);
    expect(screen.getAllByRole('button', { name: 'Remove proof' })).toHaveLength(1); // the pending one
  });

  it('an admin keeps "Remove proof" on a disputed row', async () => {
    mount([{ ...entry('e1', 'disputed', 'someone-else'), proofs: [{ url: 'p/a.png', name: 'a.png' }] }], { role: 'admin' });
    expect(await screen.findByRole('button', { name: 'Remove proof' })).toBeInTheDocument();
  });

  it('does not ask for disputes when nothing on the page is disputed', async () => {
    mount([entry('e1', 'confirmed')]);
    await screen.findByText('Person e1');
    expect(http.get).not.toHaveBeenCalled();
    expect(within(document.body).queryByRole('link', { name: 'View dispute' })).not.toBeInTheDocument();
  });
});
