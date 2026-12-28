import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityLine } from '@/components/assistant/ActivityLine';
import { Composer } from '@/components/assistant/Composer';
import { ConversationList, groupLabel } from '@/components/assistant/ConversationList';
import MarkdownText from '@/components/assistant/MarkdownText';
import { ProposalCard } from '@/components/assistant/proposal/ProposalCard';
import { PROPOSAL_TOOLS, invalidationKeys, presentProposal } from '@/components/assistant/proposal/presenters';
import { SelectionCard } from '@/components/assistant/SelectionCard';
import { queryClient } from '@/lib/queryClient';
import { agentService } from '@/services/agent.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { LocalTurn, ProposalStatus } from '@/types/agent';
import { CONVERSATION, PROPOSAL_ID, proposal } from '../fixtures/agent/events';

vi.mock('@/services/agent.service', () => ({
  agentService: {
    listConversations: vi.fn(), renameConversation: vi.fn(), deleteConversation: vi.fn(),
    proposalStatus: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn(), confirmProposal: vi.fn(),
    checkProposal: vi.fn(),
    usage: vi.fn(),
  },
}));

const api = vi.mocked(agentService);
const wrap = (node: React.ReactNode) => render(
  <QueryClientProvider client={queryClient}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>,
);
const apiError = (code: string) => ({ isAxiosError: true, response: { status: 409, data: { error: { code, message: code } } } });
const liveTurn = (over: Partial<LocalTurn> = {}): LocalTurn => ({
  clientTurnId: 'c', workspaceId: 'w1', requestedConversationId: null, conversationId: null, turnId: null,
  message: 'Hi', status: 'working', steps: [], drafts: {}, startedAt: Date.now(), ...over,
});

beforeEach(() => useWorkspaceStore.setState({ activeWorkspaceId: 'w1' }));
afterEach(() => {
  cleanup();
  useAgentTurnStore.getState().reset();
  queryClient.clear();
  vi.resetAllMocks();
});

describe('Composer', () => {
  const composer = (over: Partial<React.ComponentProps<typeof Composer>> = {}) =>
    wrap(<Composer workspaceId="w1" conversationId={null} busy={false} full={false} loading={false} onNewChat={() => {}} {...over} />);
  const field = () => screen.getByRole('textbox', { name: 'Message the assistant' });
  const sendButton = () => screen.getByRole('button', { name: 'Send message' });

  it('sends on Enter, not on Shift+Enter or while an input method is composing', () => {
    const send = vi.spyOn(useAgentTurnStore.getState(), 'send').mockResolvedValue();
    composer();
    expect(sendButton()).toBeDisabled();
    fireEvent.change(field(), { target: { value: 'Hello' } });
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(send).toHaveBeenCalledWith({ workspaceId: 'w1', conversationId: null, message: 'Hello' });
  });

  it('counts from 7,000 characters and blocks above 8,000', () => {
    composer();
    fireEvent.change(field(), { target: { value: 'a'.repeat(6999) } });
    expect(screen.queryByTestId('assistant-counter')).toBeNull();
    fireEvent.change(field(), { target: { value: 'a'.repeat(8001) } });
    expect(screen.getByTestId('assistant-counter')).toHaveTextContent('8,001 / 8,000');
    expect(sendButton()).toBeDisabled();
  });

  it('offers Stop while replying, and Escape stops', () => {
    useAgentTurnStore.setState({ live: liveTurn() });
    const stop = vi.spyOn(useAgentTurnStore.getState(), 'stop').mockImplementation(() => {});
    composer();
    expect(screen.getByRole('button', { name: 'Stop reply' })).toBeInTheDocument();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(stop).toHaveBeenCalled();
  });

  it('says why it cannot send', () => {
    useAgentTurnStore.setState({ live: liveTurn({ requestedConversationId: 'other' }) });
    composer({ liveTitle: 'Rent plan' });
    expect(screen.getByTestId('assistant-composer-reason')).toHaveTextContent('Finish or stop the reply in "Rent plan" first');
    cleanup();
    useAgentTurnStore.setState({ live: null });
    composer({ busy: true });
    expect(screen.getByTestId('assistant-composer-reason')).toHaveTextContent('A reply is still being written.');
    cleanup();
    useAgentTurnStore.setState({ cooldown: { until: Date.now() + 12_000, code: 'RATE_LIMITED' } });
    composer();
    expect(screen.getByTestId('assistant-composer-reason')).toHaveTextContent(/Try again in 1[12]s/);
    cleanup();
    composer({ full: true });
    expect(screen.getByTestId('assistant-composer-full')).toHaveTextContent('This conversation is full.');
  });
});

describe('ActivityLine', () => {
  it('shows only what the server reported', async () => {
    const { rerender } = render(<ActivityLine turn={liveTurn()} />);
    expect(screen.getByText('Working on it')).toBeInTheDocument();
    rerender(<ActivityLine turn={liveTurn({ steps: [
      { id: '1', kind: 'read', label: 'Looking up tasks', status: 'failed' },
      { id: '2', kind: 'read', label: 'Checking members', status: 'started' },
    ] })} />);
    expect(screen.queryByText('Working on it')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Checking members.*2 steps/ }));
    expect(screen.getByTestId('assistant-step-failed')).toBeInTheDocument();
  });
});

describe('MarkdownText', () => {
  it('renders lists, code and tables but no HTML, images or unsafe links', () => {
    const { container } = render(<MarkdownText text={[
      '- one', '', '```', 'code', '```', '', '| a | b |', '|---|---|', '| 1 | 2 |', '',
      '<img src="x" onerror="alert(1)"> <script>alert(1)</script>', '',
      '![pixel](https://evil.example/p.png) [bad](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.com/a)',
    ].join('\n')} />);
    expect(container.querySelector('li')).toHaveTextContent('one');
    expect(container.querySelector('pre')).toHaveTextContent('code');
    expect(container.querySelector('table')).toBeInTheDocument();
    expect(container.querySelector('img, script, iframe')).toBeNull();
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://example.com/a');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    expect(links[0]).toHaveAttribute('target', '_blank');
  });
});

describe('SelectionCard', () => {
  const request = {
    purpose: 'p', selected_field: 'selected_task', status: 'ambiguous', query: null, has_more: true,
    candidates: [
      { selection: { task_id: 'a' }, title: 'Tent setup', subtitle: 'Camp' },
      { selection: { task_id: 'b' }, title: 'Tent repair', subtitle: null },
    ],
  };

  it('is a keyboard radio group that passes the payload through', async () => {
    const choose = vi.fn();
    render(<SelectionCard request={request} interactive onChoose={choose} />);
    const [first, second] = screen.getAllByRole('radio');
    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    await userEvent.click(second);
    expect(choose).toHaveBeenCalledWith(request.candidates[1]);
    expect(screen.getByText(/More matches exist/)).toBeInTheDocument();
  });

  it('is inert once it is no longer the newest card', async () => {
    const choose = vi.fn();
    render(<SelectionCard request={request} interactive={false} onChoose={choose} />);
    await userEvent.click(screen.getAllByRole('radio')[0]);
    expect(choose).not.toHaveBeenCalled();
    expect(screen.getAllByRole('radio')[0]).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('presenters', () => {
  it('has a title for all 52 proposal tools', () => {
    expect(Object.keys(PROPOSAL_TOOLS)).toHaveLength(52);
  });

  it('never shows ids or parameters, and copes with an unknown tool', () => {
    for (const tool of ['update_task', 'brand_new_tool']) {
      expect(JSON.stringify(presentProposal(proposal({ tool })))).not.toContain('secret-task-id');
    }
  });

  it('refreshes the right parts of Kith', () => {
    expect(invalidationKeys('create_ledger_entry', 'w1')).toContainEqual(['workspaces', 'w1']);
  });
});

describe('ProposalCard', () => {
  const pending: ProposalStatus = { proposal_id: PROPOSAL_ID, status: 'pending', checked_at: new Date().toISOString() };
  const status = (name: ProposalStatus['status']) => ({ ...pending, status: name });
  const card = () => screen.getByTestId('assistant-proposal');

  it('approves, reports the outcome and refreshes workspace data', async () => {
    api.approveProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'executed' });
    api.proposalStatus.mockResolvedValue(status('executed'));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    wrap(<ProposalCard proposal={proposal()} saved={pending} />);
    expect(card()).toHaveTextContent('Needs your approval');
    expect(card()).not.toHaveTextContent('secret-task-id');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card()).toHaveTextContent('Done. Task marked completed'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces', 'w1'] });
  });

  it('rejects', async () => {
    api.rejectProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'rejected' });
    wrap(<ProposalCard proposal={proposal()} saved={pending} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(card()).toHaveTextContent('Rejected. Nothing was changed.'));
  });

  it('requires the exact word for a sensitive action', async () => {
    api.approveProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'awaiting_confirmation', confirmation_token: 'tok' });
    api.confirmProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'executed' });
    wrap(<ProposalCard proposal={proposal({ tool: 'raise_dispute', tier: 4 })} saved={pending} />);
    expect(card()).toHaveTextContent('Sensitive action');
    await userEvent.click(screen.getByRole('button', { name: 'Approve, then confirm' }));
    const input = await screen.findByLabelText(/to raise this dispute/);
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    for (const wrong of ['Confirm', 'confirm ', 'confir']) {
      await userEvent.clear(input);
      await userEvent.type(input, wrong);
      expect(confirm).toBeDisabled();
    }
    await userEvent.clear(input);
    await userEvent.type(input, 'confirm');
    await userEvent.click(confirm);
    await waitFor(() => expect(card()).toHaveTextContent('Done.'));
    expect(api.confirmProposal).toHaveBeenCalledWith('w1', PROPOSAL_ID, 'tok');
  });

  it('fetches the token again for a card reloaded from history', async () => {
    api.approveProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'awaiting_confirmation', confirmation_token: 'again' });
    api.confirmProposal.mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'executed' });
    wrap(<ProposalCard proposal={proposal({ tool: 'raise_dispute', tier: 4 })} saved={status('awaiting_confirmation')} />);
    await userEvent.type(screen.getByLabelText(/to raise this dispute/), 'confirm');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.confirmProposal).toHaveBeenCalledWith('w1', PROPOSAL_ID, 'again'));
  });

  it.each([
    ['expired', 'Expired. Nothing was changed.'],
    ['failed', "This couldn't be completed."],
    ['indeterminate', "We couldn't confirm whether this finished."],
    ['unavailable', 'Outcome no longer available.'],
  ] as const)('shows %s without offering a decision', (name, text) => {
    api.proposalStatus.mockResolvedValue(status(name));
    wrap(<ProposalCard proposal={proposal()} saved={status(name)} />);
    expect(card()).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: /Approve|Retry|Finish/ })).toBeNull();
  });

  it('asks the server to check an unclear outcome before leaving it to the person', async () => {
    api.proposalStatus.mockResolvedValue(status('indeterminate'));
    api.checkProposal.mockResolvedValue(status('executed'));
    wrap(<ProposalCard proposal={proposal()} saved={status('indeterminate')} />);
    await waitFor(() => expect(card()).toHaveTextContent('Done.'), { timeout: 3000 });
    expect(api.checkProposal).toHaveBeenCalledWith('w1', PROPOSAL_ID);
    expect(api.approveProposal).not.toHaveBeenCalled();
  });

  it('offers next steps after an event is created, as a draft that is not sent', async () => {
    const send = vi.spyOn(useAgentTurnStore.getState(), 'send').mockResolvedValue();
    const created = proposal({ tool: 'create_container', tier: 3,
      after: { name: 'Wedding', container_type: 'event', enable_money: true, enable_tasks: false } });
    api.proposalStatus.mockResolvedValue(status('executed'));
    wrap(<ProposalCard proposal={created} saved={status('executed')} />);
    expect(screen.queryByRole('button', { name: 'Add a task' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Set a target' }));
    expect(useAgentTurnStore.getState().drafts.new).toBe('Set a target in "Wedding" for ');
    await userEvent.click(screen.getByRole('button', { name: 'Add participants' }));
    expect(useAgentTurnStore.getState().drafts.new).toContain('Add these participants to "Wedding": ');
    expect(send).not.toHaveBeenCalled();
  });

  it('lists every payment on a bulk confirmation card before it is approved', () => {
    const entries = ['Ada', 'Bola', 'Chi', 'Dayo', 'Efe'].map((name) => ({ name, amount: '500', has_proof: false }));
    wrap(<ProposalCard proposal={proposal({ tool: 'confirm_pending_payments', tier: 4,
      before: { view: { container_name: 'Wedding', currency: 'NGN', entries } },
      after: { confirming: 5, total: '2500.00', currency: 'NGN' } })} saved={pending} />);
    for (const entry of entries) expect(card()).toHaveTextContent(entry.name);
  });

  it('expires by the clock', () => {
    wrap(<ProposalCard proposal={proposal({ expires_at: new Date(Date.now() - 1000).toISOString() })} saved={pending} />);
    expect(card()).toHaveAttribute('data-status', 'expired');
  });

  it('can finish an unrecorded change, retrying once while busy', async () => {
    api.approveProposal.mockRejectedValueOnce(apiError('AGENT_PROPOSAL_BUSY'))
      .mockResolvedValue({ proposal_id: PROPOSAL_ID, status: 'executed' });
    wrap(<ProposalCard proposal={proposal()} saved={status('audit_pending')} />);
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(card()).toHaveTextContent('Done.'), { timeout: 3000 });
    expect(api.approveProposal).toHaveBeenCalledTimes(2);
  });

  it('locks the card when the role changed', async () => {
    api.approveProposal.mockRejectedValue(apiError('FORBIDDEN'));
    wrap(<ProposalCard proposal={proposal()} saved={pending} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText("Your role changed. This card can't be approved now.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('ConversationList', () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const conversation = (id: string, title: string, days: number) =>
    ({ id, title, turn_count: 1, created_at: daysAgo(days), updated_at: daysAgo(days), last_message_at: daysAgo(days) });
  const list = () => wrap(<ConversationList workspaceId="w1" activeId={null} onNavigate={() => {}} />);

  beforeEach(() => {
    api.listConversations.mockResolvedValue({
      conversations: [conversation(CONVERSATION, 'Rent plan', 0), conversation('b', 'Old chat', 30)], next_cursor: null,
    });
  });

  it('groups by recency', async () => {
    expect(groupLabel(daysAgo(0))).toBe('Today');
    expect(groupLabel(daysAgo(1))).toBe('Yesterday');
    expect(groupLabel(daysAgo(5))).toBe('Previous 7 days');
    expect(groupLabel(daysAgo(9))).toBe('Older');
    list();
    expect(await screen.findByRole('region', { name: 'Today' })).toHaveTextContent('Rent plan');
    expect(screen.getByRole('region', { name: 'Older' })).toHaveTextContent('Old chat');
  });

  it('renames optimistically and rolls back when the server refuses', async () => {
    let refuse: (error: unknown) => void = () => {};
    api.renameConversation.mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }));
    list();
    await userEvent.click(await screen.findByRole('button', { name: 'Options for Rent plan' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Conversation title' });
    await userEvent.clear(input);
    await userEvent.keyboard('{Enter}');
    expect(screen.getByText('Enter a title.')).toBeInTheDocument();
    await userEvent.type(input, 'June rent{Enter}');
    expect(await screen.findByRole('link', { name: 'June rent' })).toBeInTheDocument();
    await act(async () => refuse(apiError('INTERNAL_ERROR')));
    expect(await screen.findByRole('link', { name: 'Rent plan' })).toBeInTheDocument();
  });

  it('deletes after confirmation', async () => {
    api.deleteConversation.mockResolvedValue(undefined);
    list();
    await userEvent.click(await screen.findByRole('button', { name: 'Options for Rent plan' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(api.deleteConversation).not.toHaveBeenCalled();
    api.listConversations.mockResolvedValue({ conversations: [], next_cursor: null });
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Rent plan' })).toBeNull());
    expect(api.deleteConversation).toHaveBeenCalledWith('w1', CONVERSATION);
  });

  it('will not delete the conversation that is replying', async () => {
    useAgentTurnStore.setState({ live: liveTurn({ requestedConversationId: CONVERSATION }) });
    list();
    await userEvent.click(await screen.findByRole('button', { name: 'Options for Rent plan' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveAttribute('aria-disabled', 'true');
  });
});
