import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { KEYS } from '@/constants/queryKeys';

const { svc, toast } = vi.hoisted(() => ({
  svc: { get: vi.fn(), addNote: vi.fn(), resolve: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/dispute.service', () => ({ disputeService: svc }));
vi.mock('@/lib/toast', () => ({ default: toast }));

import DisputeDetailPage from './DisputeDetailPage';

const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

const payload = (dispute: Record<string, unknown> = {}, entry: Record<string, unknown> = {}) => ({
  dispute: {
    id: 'd-1', workspace_id: 'ws-1', ledger_entry_id: 'le-1', raised_by: 'm-raiser', raised_by_name: 'Bayo',
    reason: 'I already paid this', status: 'open', outcome: null, resolution_note: null,
    resolved_by: null, resolved_by_name: null, resolved_at: null, raised_at: ago(3),
    notes: [
      { id: 'n-1', author_id: 'm-raiser', member_name: 'Bayo', note: 'Paid it in cash', added_at: ago(2), created_at: ago(2) },
      { id: 'n-2', author_id: 'm-admin', member_name: 'Mama Kemi', note: 'Do you have a receipt?', added_at: ago(1), created_at: ago(1) },
    ],
    ...dispute,
  },
  entry: {
    id: 'le-1', container_id: 'c-1', container_name: 'Wedding Fund', entry_type: 'contribution',
    original_amount: 100, original_currency: 'EUR', base_amount: 108, status: 'disputed',
    contributor_name: 'Bayo', recorded_at: ago(48), ...entry,
  },
});

function apiError(status: number, message = 'boom') {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true, response: { status, data: { error: { code: 'X', message } } },
  });
}

function mount(role: 'admin' | 'member' = 'admin') {
  useWorkspaceStore.setState({
    activeWorkspaceId: 'ws-1',
    workspace: { id: 'ws-1', name: 'Home', base_currency: 'USD' } as never,
    member: { id: role === 'admin' ? 'm-admin' : 'm-raiser', role } as never,
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/app/disputes/d-1']}>
        <Routes><Route path="/app/disputes/:id" element={<DisputeDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc, invalidate, ...utils };
}

const invalidated = (spy: ReturnType<typeof mount>['invalidate']) =>
  spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey?: unknown })?.queryKey));

let consoleError: { mock: { calls: unknown[][] }; mockRestore: () => void };
beforeEach(() => {
  vi.clearAllMocks();
  svc.get.mockResolvedValue(payload());
  consoleError = vi.spyOn(console, 'error');
});
afterEach(() => { consoleError.mockRestore(); });

describe('<DisputeDetailPage />', () => {
  it('F04: each note shows its author and time, with unique keys', async () => {
    mount();
    const list = await screen.findByRole('list', { name: 'Notes' });
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first).toHaveTextContent(/Bayo/);
    expect(first).toHaveTextContent(/about 2 hours ago/);
    expect(first).toHaveTextContent('Paid it in cash');
    expect(second).toHaveTextContent(/Mama Kemi/);
    expect(second).toHaveTextContent(/about 1 hour ago/);
    expect(consoleError.mock.calls.join(' ')).not.toMatch(/unique "key"/);
  });

  it('F05: shows what was paid (EUR 100), with the workspace equivalent as a secondary figure', async () => {
    mount();
    expect(await screen.findByText('€100')).toBeInTheDocument();
    expect(screen.getByText(/≈ \$108/)).toBeInTheDocument();
    expect(screen.queryByText(/€108/)).not.toBeInTheDocument();
  });

  it('F05: shows a single figure when the payment was already in the workspace currency', async () => {
    svc.get.mockResolvedValue(payload({}, { original_currency: 'USD', original_amount: 108 }));
    mount();
    expect(await screen.findByText('$108')).toBeInTheDocument();
    expect(screen.queryByText(/≈/)).not.toBeInTheDocument();
  });

  it('F07: shows when it was filed and when the payment was recorded (no dashes)', async () => {
    mount();
    expect(await screen.findByText(/about 3 hours ago/)).toBeInTheDocument();
    expect(screen.getByText(/2 days ago/)).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it.each([
    ['payment_valid', 'Payment upheld', /payment stands/i],
    ['payment_invalid', 'Payment reversed', /reversed and no longer counts/i],
  ])('F03: a resolved dispute shows the outcome %s, who decided and when', async (outcome, chip, explanation) => {
    svc.get.mockResolvedValue(payload({
      status: 'resolved', outcome, resolution_note: 'Checked the bank statement.',
      resolved_by_name: 'Mama Kemi', resolved_at: ago(1),
    }));
    mount('member');
    expect(await screen.findByText(chip)).toBeInTheDocument();
    expect(screen.getByText(explanation)).toBeInTheDocument();
    expect(screen.getByText('Checked the bank statement.')).toBeInTheDocument();
    expect(screen.getByText(/Resolved by Mama Kemi/)).toBeInTheDocument();
    // closed: no note box, no resolve button (F09)
    expect(screen.queryByLabelText('Add note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resolve/ })).not.toBeInTheDocument();
  });

  it('F03: a dispute resolved before outcomes were recorded says so instead of guessing', async () => {
    svc.get.mockResolvedValue(payload({ status: 'resolved', outcome: null, resolution_note: 'Sorted out by phone.' }));
    mount();
    expect(await screen.findByText('Outcome not recorded')).toBeInTheDocument();
    expect(screen.queryByText('Payment upheld')).not.toBeInTheDocument();
    expect(screen.queryByText('Payment reversed')).not.toBeInTheDocument();
  });

  it('F06: a server error shows retry, not "Not found"; retry recovers', async () => {
    svc.get.mockRejectedValueOnce(apiError(500)).mockResolvedValue(payload());
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this dispute');
    expect(screen.queryByText('Dispute not found')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('I already paid this')).toBeInTheDocument();
  });

  it.each([
    [404, 'Dispute not found'],
    [403, "You don't have access to this dispute"],
  ])('F06: HTTP %i gets its own message', async (status, title) => {
    svc.get.mockRejectedValue(apiError(status));
    mount('member');
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('F01: the member who raised it can read it and add a note, but has no Resolve control', async () => {
    mount('member');
    expect(await screen.findByLabelText('Add note')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resolve/ })).not.toBeInTheDocument();
  });

  it('F08: sends the trimmed note and keeps the button off for blank text', async () => {
    svc.addNote.mockResolvedValue({ dispute: {} });
    mount('member');
    const box = await screen.findByLabelText('Add note');
    const button = screen.getByRole('button', { name: 'Add Note' });
    await userEvent.type(box, '    ');
    expect(button).toBeDisabled();
    await userEvent.clear(box);
    await userEvent.type(box, '  here is the receipt  ');
    await userEvent.click(button);
    await waitFor(() => expect(svc.addNote).toHaveBeenCalledWith('ws-1', 'd-1', { note: 'here is the receipt' }));
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('a refused note (resolved meanwhile) keeps the text, shows why, and reloads the true state', async () => {
    svc.addNote.mockRejectedValue(apiError(422, 'This dispute is resolved. Notes can no longer be added.'));
    const { invalidate } = mount('member');
    const box = await screen.findByLabelText('Add note');
    await userEvent.type(box, 'too late');
    await userEvent.click(screen.getByRole('button', { name: 'Add Note' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This dispute is resolved. Notes can no longer be added.'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(box).toHaveValue('too late');
    expect(invalidated(invalidate)).toContain(JSON.stringify(KEYS.dispute('ws-1', 'd-1')));
  });

  async function openResolveForm() {
    await userEvent.click(await screen.findByRole('button', { name: 'Resolve' }));
    return {
      note: screen.getByLabelText('Resolution note'),
      confirm: screen.getByRole('button', { name: 'Confirm resolution' }),
    };
  }

  it('F08: the resolution needs an outcome and 10 real characters; the trimmed note is sent', async () => {
    svc.resolve.mockResolvedValue({ dispute: {} });
    mount();
    const { note, confirm } = await openResolveForm();
    await userEvent.click(screen.getByRole('radio', { name: /payment is valid/i }));
    await userEvent.type(note, '   short   ');
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/at least 10 characters/i)).toBeInTheDocument();
    await userEvent.clear(note);
    await userEvent.type(note, '  Checked with the bank.  ');
    await userEvent.click(confirm);
    await waitFor(() => expect(svc.resolve).toHaveBeenCalledWith('ws-1', 'd-1', {
      resolution_note: 'Checked with the bank.', outcome: 'payment_valid',
    }));
  });

  it('F11: resolving invalidates the dispute, the lists, the dashboard and the whole container', async () => {
    svc.resolve.mockResolvedValue({ dispute: {} });
    const { invalidate } = mount();
    const { note, confirm } = await openResolveForm();
    await userEvent.click(screen.getByRole('radio', { name: /not valid/i }));
    await userEvent.type(note, 'Transfer was reversed by the bank.');
    await userEvent.click(confirm);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const keys = invalidated(invalidate);
    for (const key of [KEYS.disputes('ws-1'), KEYS.dashboard('ws-1'), KEYS.container('ws-1', 'c-1')]) {
      expect(keys).toContain(JSON.stringify(key));
    }
  });

  it('F11: invalidation really marks ledger, summary and dashboard data stale', async () => {
    svc.resolve.mockResolvedValue({ dispute: {} });
    const { qc } = mount();
    const watched = [
      [...KEYS.ledger('ws-1', 'c-1'), { filterStatus: '' }], KEYS.summary('ws-1', 'c-1'),
      KEYS.container('ws-1', 'c-1'), KEYS.dashboard('ws-1'), [...KEYS.disputes('ws-1'), 'mine'],
    ];
    watched.forEach((k) => qc.setQueryData(k, { seeded: true }));
    const { note, confirm } = await openResolveForm();
    await userEvent.click(screen.getByRole('radio', { name: /not valid/i }));
    await userEvent.type(note, 'Transfer was reversed by the bank.');
    await userEvent.click(confirm);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    watched.forEach((k) => expect([JSON.stringify(k), qc.getQueryState(k)?.isInvalidated]).toEqual([JSON.stringify(k), true]));
  });

  it('a failed resolve shows the reason, no success message, and reloads the true state', async () => {
    svc.resolve.mockRejectedValue(apiError(422, 'This dispute has already been resolved.'));
    const { invalidate } = mount();
    const { note, confirm } = await openResolveForm();
    await userEvent.click(screen.getByRole('radio', { name: /payment is valid/i }));
    await userEvent.type(note, 'Checked with the bank.');
    await userEvent.click(confirm);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This dispute has already been resolved.'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidated(invalidate)).toContain(JSON.stringify(KEYS.dispute('ws-1', 'd-1')));
  });

  it('renders hostile text as inert text', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    svc.get.mockResolvedValue(payload({ reason: evil }));
    const { container } = mount();
    expect(await screen.findByText(evil)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });
});
