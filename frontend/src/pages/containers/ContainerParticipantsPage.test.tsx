import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const remove = vi.fn();
vi.mock('@/services/participant.service', () => ({
  participantService: {
    list: vi.fn().mockResolvedValue({ participants: [{ id: 'p1', display_name: 'Ada Obi', money_enabled: true, role: null }] }),
    remove: (...a: unknown[]) => remove(...a),
    add: vi.fn(),
  },
}));
vi.mock('@/services/container.service', () => ({
  containerService: { get: vi.fn().mockResolvedValue({ container: { enable_money: true, enable_tasks: false, status: 'active', container_type: 'event' } }) },
}));
vi.mock('@/services/member.service', () => ({ memberService: { list: vi.fn().mockResolvedValue({ members: [] }) } }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws1' }) }));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import ContainerParticipantsPage from './ContainerParticipantsPage';

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');  // restored with the QueryClient, which is per-test
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/containers/c1/participants']}>
        <Routes><Route path="/containers/:id/participants" element={<ContainerParticipantsPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { invalidate };
}

async function clickRemove() {
  await screen.findByText('Ada Obi');
  await userEvent.click(screen.getByRole('button', { name: 'Participant actions' }));
  await userEvent.click(screen.getByRole('button', { name: /^remove$/i }));
}

describe('<ContainerParticipantsPage /> removal', () => {
  beforeEach(() => remove.mockReset().mockResolvedValue({}));
  afterEach(() => { (window.confirm as unknown as { mockRestore?: () => void }).mockRestore?.(); });

  // E2E-08
  it('asks for confirmation and does nothing when the person says no', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    setup();
    await clickRemove();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Ada Obi'));
    expect(remove).not.toHaveBeenCalled();
  });

  // E2E-13
  it('removes after confirmation and refreshes the container (participant count) query', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { invalidate } = setup();
    await clickRemove();
    await waitFor(() => expect(remove).toHaveBeenCalledWith('ws1', 'c1', 'p1'));
    await waitFor(() => {
      const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
      expect(keys).toContain(JSON.stringify(['workspaces', 'ws1', 'containers', 'c1']));
    });
  });
});

describe('<ContainerParticipantsPage /> due date', () => {
  it('shows a date-only due date as that day west of UTC', async () => {
    const { participantService } = await import('@/services/participant.service');
    vi.mocked(participantService.list).mockResolvedValueOnce({ participants: [{ id: 'p1', display_name: 'Ada Obi', money_enabled: true, role: null, target_amount: 5, due_date: '2026-07-21' }] } as never);
    setup();
    expect(await screen.findByText(/Due Jul 21, 2026/)).toBeInTheDocument();
  });
});

describe('<ContainerParticipantsPage /> pictures', () => {
  it('gives each participant their own picture, not another row\'s', async () => {
    const { participantService } = await import('@/services/participant.service');
    vi.mocked(participantService.list).mockResolvedValueOnce({ participants: [
      { id: 'p1', display_name: 'Ada Obi', money_enabled: true, avatar_url: 'https://storage.test/ada.png' },
      { id: 'p2', display_name: 'Eze Nwa', money_enabled: true, avatar_url: null },
      { id: 'p3', display_name: 'Bola Ade', money_enabled: true, avatar_url: 'https://storage.test/bola.png' },
    ] } as never);
    setup();
    const row = async (name: string) => (await screen.findByText(name)).closest('div.rounded-xl')!;
    expect((await row('Ada Obi')).querySelector('img')).toHaveAttribute('src', 'https://storage.test/ada.png');
    expect((await row('Bola Ade')).querySelector('img')).toHaveAttribute('src', 'https://storage.test/bola.png');
    expect((await row('Eze Nwa')).querySelector('img')).toBeNull();
  });
});
