import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '@/components/assistant/Composer';
import { UsagePanel } from '@/components/assistant/UsagePanel';
import { allowanceMessage, describeTurnProblem, formatResetTime } from '@/constants/agent';
import { queryClient } from '@/lib/queryClient';
import { agentService } from '@/services/agent.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { AgentUsage, LocalTurn } from '@/types/agent';

vi.mock('@/services/agent.service', () => ({ agentService: { usage: vi.fn() } }));

const usage = vi.mocked(agentService.usage);
const RESETS = '2026-12-21T00:00:00.000Z';
const available = (over: Partial<Extract<AgentUsage, { available: true }>> = {}): AgentUsage => ({
  available: true, resets_at: RESETS, workspace: { used_pct: 10 }, you: { used_pct: 5, share_pct: 50 }, ...over,
});
const wrap = (node: React.ReactNode) => render(
  <QueryClientProvider client={queryClient}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>,
);
const composer = () => wrap(<Composer workspaceId="w1" conversationId={null} busy={false} full={false} loading={false} onNewChat={() => {}} />);
const asRole = (role: 'admin' | 'member') => act(() => { useWorkspaceStore.setState({ member: { role } } as never); });
const turn = (code: string, retryAfter?: number): LocalTurn => ({
  clientTurnId: 'c', workspaceId: 'w1', requestedConversationId: null, conversationId: null, turnId: null,
  message: 'Hi', status: 'failed', steps: [], drafts: {}, startedAt: 0, error: { code, message: '', retryAfter },
});

beforeEach(() => { useWorkspaceStore.setState({ activeWorkspaceId: 'w1' }); asRole('member'); });
afterEach(() => { cleanup(); useAgentTurnStore.getState().reset(); queryClient.clear(); vi.resetAllMocks(); });

describe('allowance copy', () => {
  it('names whose allowance ran out and when to come back', () => {
    expect(allowanceMessage('AGENT_BUDGET_EXHAUSTED', 7200)).toBe("Your workspace has used today's assistant allowance. It resets in about 2 hours.");
    expect(allowanceMessage('AGENT_BUDGET_MEMBER_EXHAUSTED', 7200)).toBe("You've used your share of today's workspace assistant allowance. It resets in about 2 hours.");
    expect(allowanceMessage('AGENT_BUDGET_CAPACITY', 60)).toBe('The assistant is at capacity right now. Try again in about 1 minute.');
    expect(allowanceMessage('AGENT_BUDGET_CAPACITY')).toBe('The assistant is at capacity right now. Please try again later.');
    expect(allowanceMessage('SOMETHING_ELSE')).toBeNull();
  });

  it('shows the same copy for a failed turn, with a retry', () => {
    expect(describeTurnProblem(turn('AGENT_BUDGET_MEMBER_EXHAUSTED', 3600))).toEqual({
      message: "You've used your share of today's workspace assistant allowance. It resets in about 1 hour.", action: 'retry',
    });
    expect(describeTurnProblem(turn('AGENT_BUDGET_CAPACITY')).message).toMatch(/at capacity/);
  });

  it('formats the reset as a clock time, adding "tomorrow" when it is on another day', () => {
    const now = new Date(2026, 11, 20, 20, 0, 0);
    expect(formatResetTime(new Date(2026, 11, 20, 23, 30).toISOString(), now)).toMatch(/^at \d/);
    expect(formatResetTime(new Date(2026, 11, 21, 1, 0).toISOString(), now)).toMatch(/^tomorrow at \d/);
    // A monthly window resets days away: name the date instead of saying "tomorrow".
    expect(formatResetTime(new Date(2027, 0, 1, 1, 0).toISOString(), now)).toMatch(/^on .*1.* at \d/);
    expect(formatResetTime('not a date')).toBe('soon');
  });
});

describe('usage note above the composer', () => {
  it('says nothing while use is low', async () => {
    usage.mockResolvedValue(available());
    composer();
    await waitFor(() => expect(usage).toHaveBeenCalledWith('w1', expect.anything()));
    expect(screen.queryByTestId('assistant-composer-reason')).toBeNull();
  });

  it('warns from 80% of the member\'s own share, with the reset time', async () => {
    usage.mockResolvedValue(available({ you: { used_pct: 85, share_pct: 50 } }));
    composer();
    const note = await screen.findByTestId('assistant-composer-reason');
    expect(note).toHaveTextContent("You've used 85% of your share of today's assistant allowance. It resets");
    expect(note.textContent).toMatch(/(at|tomorrow at) \d/);
  });

  it('warns about the workspace when the member\'s own share is fine', async () => {
    usage.mockResolvedValue(available({ workspace: { used_pct: 92 } }));
    composer();
    expect(await screen.findByTestId('assistant-composer-reason')).toHaveTextContent('Your workspace has used 92%');
  });

  it('shows nothing, rather than a made-up figure, when usage is unavailable or fails', async () => {
    usage.mockResolvedValue({ available: false });
    composer();
    await waitFor(() => expect(usage).toHaveBeenCalled());
    expect(screen.queryByTestId('assistant-composer-reason')).toBeNull();
  });

  it('uses the cooldown message for a share that ran out, and blocks sending until it passes', async () => {
    usage.mockResolvedValue(available());
    useAgentTurnStore.setState({ cooldown: { until: Date.now() + 3 * 3600_000, code: 'AGENT_BUDGET_MEMBER_EXHAUSTED' } });
    composer();
    expect(await screen.findByTestId('assistant-composer-reason')).toHaveTextContent("You've used your share of today's workspace assistant allowance");
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });
});

describe('admin usage panel', () => {
  const members = [
    { member_id: 'm2', display_name: 'Bola', used_pct: 30, share_used_pct: 60 },
    { member_id: 'm1', display_name: 'Adaeze', used_pct: 45, share_used_pct: 90 },
  ];

  it('is not rendered for members', () => {
    usage.mockResolvedValue(available({ members }));
    wrap(<UsagePanel workspaceId="w1" />);
    expect(screen.queryByRole('button', { name: 'Assistant usage' })).toBeNull();
  });

  it('lists each member\'s use for admins and closes on Escape', async () => {
    asRole('admin');
    usage.mockResolvedValue(available({ workspace: { used_pct: 75 }, members }));
    wrap(<UsagePanel workspaceId="w1" />);
    const button = await screen.findByRole('button', { name: 'Assistant usage' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(screen.getByTestId('assistant-usage-panel')).toHaveTextContent('75% of today\'s allowance used');
    const rows = screen.getAllByTestId('assistant-usage-member');
    expect(rows[0]).toHaveTextContent('Bola');
    expect(rows[0]).toHaveTextContent('60% of their share');
    expect(screen.getByRole('progressbar', { name: "Adaeze's share used" })).toHaveAttribute('aria-valuenow', '90');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('assistant-usage-panel')).toBeNull();
  });

  it('says so when nobody has used the assistant', async () => {
    asRole('admin');
    usage.mockResolvedValue(available({ members: [] }));
    wrap(<UsagePanel workspaceId="w1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Assistant usage' }));
    expect(screen.getByTestId('assistant-usage-panel')).toHaveTextContent('No one has used the assistant yet.');
  });

  it('is hidden when usage cannot be measured', async () => {
    asRole('admin');
    usage.mockResolvedValue({ available: false });
    wrap(<UsagePanel workspaceId="w1" />);
    await waitFor(() => expect(usage).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Assistant usage' })).toBeNull();
  });
});
