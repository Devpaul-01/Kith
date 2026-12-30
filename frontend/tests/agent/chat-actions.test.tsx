import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { matchRoutes, MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '@/components/assistant/Composer';
import { MessageList } from '@/components/assistant/MessageList';
import { queryClient } from '@/lib/queryClient';
import { resourceLink } from '@/lib/resourceLink';
import { router } from '@/router';
import { agentService } from '@/services/agent.service';
import { streamChat } from '@/services/agentStream.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import type { DisplayMessage, Proposal } from '@/types/agent';
import cards from '../fixtures/agent/proposal-cards.json';

vi.mock('@/services/agentStream.service', async (load) => ({
  ...(await load<typeof import('@/services/agentStream.service')>()), streamChat: vi.fn(),
}));
vi.mock('@/services/agent.service', () => ({ agentService: { transcribe: vi.fn(), usage: vi.fn(), proposalStatus: vi.fn() } }));

const wrap = (node: React.ReactNode) => render(
  <QueryClientProvider client={queryClient}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>,
);

afterEach(() => {
  cleanup();
  useAgentTurnStore.getState().reset();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('message actions', () => {
  const rows: DisplayMessage[] = [
    { id: '1', turn_id: 't1', role: 'user', text: 'Who has not paid?', created_at: '2026-01-01T10:00:00Z' },
    { id: '2', turn_id: 't1', role: 'assistant', text: 'Ada.', created_at: '2026-01-01T10:00:01Z' },
  ];
  const list = () => wrap(<MessageList workspaceId="w1" conversationId="c1" rows={rows} hasOlder={false}
    loadingOlder={false} onLoadOlder={() => {}} busy={false} onReload={() => {}} />);

  it('copies, puts the message back for editing, and sends it again', async () => {
    const send = vi.spyOn(useAgentTurnStore.getState(), 'send').mockResolvedValue();
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    list();
    await user.click(screen.getByRole('button', { name: 'Copy message' }));
    expect(write).toHaveBeenCalledWith('Who has not paid?');
    await user.click(screen.getByRole('button', { name: 'Edit message' }));
    expect(useAgentTurnStore.getState().drafts.c1).toBe('Who has not paid?');
    expect(send).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send again' }));
    expect(send).toHaveBeenCalledWith({ workspaceId: 'w1', conversationId: 'c1', message: 'Who has not paid?', keepDraft: true });
  });

  it('sending an old message again keeps what is typed in the composer', async () => {
    vi.mocked(streamChat).mockReturnValue(new Promise(() => {}));
    useAgentTurnStore.getState().setDraft('c1', 'half written');
    const user = userEvent.setup();
    list();
    await user.click(screen.getByRole('button', { name: 'Send again' }));
    expect(useAgentTurnStore.getState().live?.message).toBe('Who has not paid?');
    expect(useAgentTurnStore.getState().drafts.c1).toBe('half written');
  });

  it('does not offer to send again when the composer itself could not send', () => {
    wrap(<MessageList workspaceId="w1" conversationId="c1" rows={rows} hasOlder={false}
      loadingOlder={false} onLoadOlder={() => {}} busy={false} onReload={() => {}} full />);
    expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument();
    cleanup();
    useAgentTurnStore.setState({ cooldown: { until: Date.now() + 60_000, code: 'RATE_LIMITED' } });
    list();
    expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument();
  });
});

describe('voice input', () => {
  const stopTrack = vi.fn();
  class Recorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    stream = { getTracks: () => [{ stop: stopTrack }] };
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['x']) }); this.onstop?.(); }
  }
  const composer = (conversationId: string | null = null, full = false) => (
    <QueryClientProvider client={queryClient}><MemoryRouter>
      <Composer workspaceId="w1" conversationId={conversationId} busy={false} full={full} loading={false} onNewChat={() => {}} />
    </MemoryRouter></QueryClientProvider>
  );
  let view: ReturnType<typeof wrap>;
  const settle = (conversationId: string) => useAgentTurnStore.setState({
    settled: { sequence: Date.now(), requestedConversationId: null, conversationId, replyPreview: '' },
  });
  const record = async () => {
    vi.stubGlobal('MediaRecorder', Recorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(new Recorder().stream) } });
    const user = userEvent.setup();
    view = render(composer());
    await user.click(screen.getByRole('button', { name: 'Record a message' }));
    await screen.findByRole('button', { name: 'Stop recording and transcribe' });
    return user;
  };

  it('puts the transcript in the composer without sending it', async () => {
    vi.mocked(agentService.transcribe).mockResolvedValue({ text: 'Remind Ada' });
    const send = vi.spyOn(useAgentTurnStore.getState(), 'send').mockResolvedValue();
    const user = await record();
    await user.click(screen.getByRole('button', { name: 'Stop recording and transcribe' }));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('Remind Ada'));
    expect(stopTrack).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('discards a recording without uploading it', async () => {
    vi.mocked(agentService.transcribe).mockClear();
    const user = await record();
    await user.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(agentService.transcribe).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Record a message' })).toBeEnabled();
  });

  it('keeps recording when the new chat being answered gets its address', async () => {
    vi.mocked(agentService.transcribe).mockResolvedValue({ text: 'And Bola?' });
    const user = await record();
    act(() => { settle('c9'); view.rerender(composer('c9')); });
    await user.click(screen.getByRole('button', { name: 'Stop recording and transcribe' }));
    await waitFor(() => expect(useAgentTurnStore.getState().drafts.c9).toBe('And Bola?'));
  });

  it('delivers a transcript still in progress when the new chat gets its address', async () => {
    let finish: (value: { text: string }) => void = () => {};
    vi.mocked(agentService.transcribe).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const user = await record();
    await user.click(screen.getByRole('button', { name: 'Stop recording and transcribe' }));
    act(() => { settle('c9'); view.rerender(composer('c9')); });
    await act(async () => { finish({ text: 'And Bola?' }); });
    expect(useAgentTurnStore.getState().drafts.c9).toBe('And Bola?');
  });

  it('drops the recording and frees the microphone when another conversation is opened', async () => {
    vi.mocked(agentService.transcribe).mockClear();
    await record();
    stopTrack.mockClear();
    act(() => { view.rerender(composer('other')); });
    expect(stopTrack).toHaveBeenCalled();
    expect(agentService.transcribe).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Record a message' })).toBeEnabled();
  });

  it('frees the microphone when the conversation fills up, as there is nowhere left to type', async () => {
    await record();
    stopTrack.mockClear();
    act(() => { view.rerender(composer(null, true)); });
    expect(stopTrack).toHaveBeenCalled();
  });

  it('recovers when the browser cannot start a recorder', async () => {
    class Broken extends Recorder { start(): void { throw new DOMException('no', 'NotSupportedError'); } }
    stopTrack.mockClear();
    vi.stubGlobal('MediaRecorder', Broken);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(new Recorder().stream) } });
    const user = userEvent.setup();
    render(composer());
    await user.click(screen.getByRole('button', { name: 'Record a message' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record a message' })).toBeEnabled());
    expect(stopTrack).toHaveBeenCalled();
  });
});

describe('links to what an action changed', () => {
  const all = cards as unknown as Proposal[];
  const card = (tool: string) => all.find((c) => c.tool === tool)!;

  it('opens a new container by the card id, and the right section for the rest', () => {
    const created = card('create_container');
    expect(resourceLink(created)).toEqual({ to: `/app/containers/${created.id}`, label: 'Open it' });
    expect(resourceLink(card('create_ledger_entry'))?.to).toMatch(/^\/app\/containers\/[\w-]+\/ledger$/);
    expect(resourceLink(card('create_task'))?.to).toMatch(/\/tasks$/);
  });

  it('offers nothing where there is nothing to open', () => {
    expect(resourceLink(card('delete_container'))).toBeNull();
    expect(resourceLink(card('announce_to_workspace'))).toBeNull();
  });

  const withIds = (tool: string, ids: Record<string, string>) => ({ ...card(tool), before: { ...card(tool).before, ids } }) as Proposal;
  const CONTAINER = '00000000-0000-4000-8000-000000000012';

  it('only links to pages the app has', () => {
    for (const proposal of all) {
      const to = resourceLink(proposal)?.to;
      if (to) expect(matchRoutes(router.routes, to)?.at(-1)?.route.path, `${proposal.tool} -> ${to}`).not.toBe('*');
    }
  });

  it('opens the timeline for milestones, which belong to the workspace rather than a container', () => {
    for (const tool of ['create_milestone', 'update_milestone', 'delete_milestone']) {
      expect(resourceLink(card(tool))?.to).toBe('/app/timeline');
    }
  });

  it('links every other reviewed action that targets a container', () => {
    for (const tool of ['update_task_details', 'restore_container', 'create_public_link', 'add_participants_from_group',
      'remind_members', 'convert_to_recurring']) {
      expect(resourceLink(withIds(tool, { container_id: CONTAINER }))?.to, tool).toContain(`/app/containers/${CONTAINER}`);
    }
  });

  it('does not send a member to an admin-only page', () => {
    const raised = card('raise_dispute');
    const result = { dispute: { dispute_id: raised.id } };
    expect(resourceLink(raised, result)?.to).toBe(`/app/disputes/${raised.id}`);
    expect(resourceLink(raised, result, false)?.to).toMatch(/^\/app\/containers\/[\w-]+\/ledger$/);
    expect(resourceLink(card('add_dispute_note'), undefined, false)).toBeNull();
  });

  it('never builds a broken address', () => {
    for (const proposal of all) {
      const link = resourceLink(proposal);
      if (link) expect(link.to).not.toMatch(/:id|undefined|null/);
    }
  });
});
