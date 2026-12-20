import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const create = vi.fn().mockResolvedValue({ id: 'c1' });
vi.mock('@/services/container.service', () => ({ containerService: { create: (...a: unknown[]) => create(...a) } }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws1', workspace: { base_currency: 'NGN' } }) }));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { CreateContainerModal, buildPayload } from './CreateContainerModal';

function renderModal() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><CreateContainerModal onClose={() => {}} /></QueryClientProvider>);
}

describe('<CreateContainerModal />', () => {
  beforeEach(() => create.mockClear());

  // E2E-16: shouldUnregister dropped the never-registered checkboxes, so the POST carried
  // enable_money:false even though the box was shown ticked.
  it('submits money tracking ON when the box is left ticked (E2E-16)', async () => {
    renderModal();
    expect(screen.getByRole('checkbox', { name: /enable money tracking/i })).toBeChecked();

    await userEvent.type(screen.getByLabelText('Name'), 'Family reunion');
    await userEvent.selectOptions(screen.getByLabelText(/category/i), 'celebration');
    fireEvent.change(screen.getByLabelText('Event Date'), { target: { value: '2027-06-01' } });
    await userEvent.click(screen.getByRole('button', { name: /^create/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    const [, body] = create.mock.calls[0];
    expect(body.enable_money).toBe(true);
    expect(body.budget_currency).toBe('NGN');
    expect(body.recurrence_cadence).toBeUndefined();
  });

  // E2E-17
  it('marks Category as required and shows a readable message when it is empty (E2E-17)', async () => {
    renderModal();
    expect(screen.getByLabelText(/category \*/i)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Name'), 'Family reunion');
    fireEvent.change(screen.getByLabelText('Event Date'), { target: { value: '2027-06-01' } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /^create/i }));

    expect((await screen.findAllByText('Choose a category')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Invalid enum value/i)).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  // Regression: the (event-only) Category <select> registers '' while the form still defaults to
  // "Event"; after switching to "Recurring" that hidden '' used to block submit with "Choose a category".
  it('creates a recurring pool without asking for a category', async () => {
    renderModal();
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'recurring');
    expect(screen.queryByLabelText(/category/i)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Name'), 'Monthly dues');
    await userEvent.selectOptions(screen.getByLabelText('Recurrence Cadence'), 'monthly');
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2027-01-01' } });
    await userEvent.click(screen.getByRole('button', { name: /^create/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(screen.queryByText('Choose a category')).not.toBeInTheDocument();
    const [, body] = create.mock.calls[0];
    expect(body.container_type).toBe('recurring');
    expect(body.recurrence_cadence).toBe('monthly');
    expect(body).not.toHaveProperty('event_type_category');
    expect(body).not.toHaveProperty('event_date');
  });
});

describe('buildPayload', () => {
  const base: any = { name: 'x', container_type: 'event', enable_money: true, enable_tasks: false, carry_forward_unpaid: true, event_date: '2027-01-01', event_type_category: 'other', recurrence_cadence: 'monthly', recurrence_start: '2027-01-01' };
  it('keeps only the fields of the chosen type', () => {
    expect(buildPayload(base, 'NGN')).not.toHaveProperty('recurrence_cadence');
    const pool = buildPayload({ ...base, container_type: 'recurring' }, 'NGN');
    expect(pool).not.toHaveProperty('event_date');
    expect((pool as any).carry_forward_unpaid).toBe(true);
  });
  it('drops the currency when money tracking is off', () => {
    expect(buildPayload({ ...base, enable_money: false }, 'NGN').budget_currency).toBeNull();
  });
});
