// A date-only value ('2026-07-21') must show as that day in every timezone.
// new Date('2026-07-21') is UTC midnight, which west of UTC is the 20th.
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { Participant } from '@/types/models';

vi.mock('@/services/participant.service', () => ({
  participantService: {
    getTargetHistory: vi.fn().mockResolvedValue({ history: [{ id: 't1', target_amount: 5, target_currency: 'USD', due_date: '2026-07-21', set_at: '2026-07-01T12:00:00Z' }] }),
    getCycleTargets: vi.fn().mockResolvedValue({ cycle_targets: [{ status: 'closed', cycle: { id: 'cy1', cycle_number: 1, cycle_start: '2026-07-01', cycle_end: '2026-07-31', status: 'closed' } }] }),
  },
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspace: { base_currency: 'USD' }, workspaceId: 'ws1' }) }));

import { TargetHistoryModal } from './TargetHistoryModal';
import { CycleTargetsModal } from './CycleTargetsModal';
import { EditParticipantModal } from './EditParticipantModal';

const participant = { id: 'p1', display_name: 'Ada', money_enabled: true, tasks_enabled: false, target_amount: 5, due_date: '2026-07-21' } as unknown as Participant;
const props = { open: true, onClose: () => {}, participant, workspaceId: 'ws1', containerId: 'c1' };
const mount = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('date-only values west of UTC', () => {
  it('runs in a timezone behind UTC', () => {
    expect(new Date('2026-07-21').getDate()).toBe(20);
  });

  it('target history shows the due date itself', async () => {
    mount(<TargetHistoryModal {...props} />);
    expect(await screen.findByText(/Due Jul 21, 2026/)).toBeInTheDocument();
  });

  it('cycle targets show the cycle\'s first and last day', async () => {
    mount(<CycleTargetsModal {...props} />);
    expect(await screen.findByText(/Jul 1, 2026 – Jul 31, 2026/)).toBeInTheDocument();
  });

  it('edit participant shows the due date itself', () => {
    mount(<EditParticipantModal {...props} enableMoney enableTasks={false} />);
    expect(screen.getByText(/Due Jul 21, 2026/)).toBeInTheDocument();
  });
});
