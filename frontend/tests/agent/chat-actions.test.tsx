import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '@/components/assistant/Composer';
import { MessageList } from '@/components/assistant/MessageList';
import { queryClient } from '@/lib/queryClient';
import { resourceLink } from '@/lib/resourceLink';
import { agentService } from '@/services/agent.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import type { DisplayMessage, Proposal } from '@/types/agent';
import cards from '../fixtures/agent/proposal-cards.json';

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
    expect(send).toHaveBeenCalledWith({ workspaceId: 'w1', conversationId: 'c1', message: 'Who has not paid?' });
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
  const record = async () => {
    vi.stubGlobal('MediaRecorder', Recorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(new Recorder().stream) } });
    const user = userEvent.setup();
    wrap(<Composer workspaceId="w1" conversationId={null} busy={false} full={false} loading={false} onNewChat={() => {}} />);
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

  it('never builds a broken address', () => {
    for (const proposal of all) {
      const link = resourceLink(proposal);
      if (link) expect(link.to).not.toMatch(/:id|undefined|null/);
    }
  });
});
