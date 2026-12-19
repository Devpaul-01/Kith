import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const convert = vi.fn();
vi.mock('@/services/container.service', () => ({ containerService: { convertToRecurring: (...a: unknown[]) => convert(...a) } }));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { ConvertToRecurringModal } from './ContainerDetailPage';

function renderModal() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConvertToRecurringModal open onClose={() => {}} container={{ id: 'c1', name: 'Reunion' } as any} workspaceId="ws1" containerId="c1" onSuccess={() => {}} />
    </QueryClientProvider>
  );
}

// E2E-14: Monthly -> Custom -> back to Monthly left an empty hidden "days" value that failed
// validation invisibly, so the button did nothing.
describe('<ConvertToRecurringModal /> cadence switching (E2E-14)', () => {
  beforeEach(() => convert.mockReset().mockResolvedValue({ new_container: { id: 'n1' }, source_container_id: 'c1' }));

  it('converts after switching to Custom and back, without sending a stale recurrence_days', async () => {
    renderModal();
    const cadence = screen.getByRole('combobox');
    await userEvent.selectOptions(cadence, 'custom');
    await userEvent.type(screen.getByPlaceholderText('e.g. 14'), '9');
    await userEvent.clear(screen.getByPlaceholderText('e.g. 14'));
    await userEvent.selectOptions(cadence, 'monthly');
    fireEvent.change(document.querySelector('input[type=date]') as HTMLInputElement, { target: { value: '2027-01-01' } });

    await userEvent.click(screen.getByRole('button', { name: /convert to recurring/i }));

    await waitFor(() => expect(convert).toHaveBeenCalled());
    expect(convert.mock.calls[0][2]).toMatchObject({ recurrence_cadence: 'monthly', recurrence_days: null, recurrence_start: '2027-01-01' });
  });

  it('still requires the day count for a custom cadence', async () => {
    renderModal();
    await userEvent.selectOptions(screen.getByRole('combobox'), 'custom');
    fireEvent.change(document.querySelector('input[type=date]') as HTMLInputElement, { target: { value: '2027-01-01' } });
    await userEvent.click(screen.getByRole('button', { name: /convert to recurring/i }));

    expect(await screen.findByText('Required for custom cadence')).toBeInTheDocument();
    expect(convert).not.toHaveBeenCalled();
  });
});
