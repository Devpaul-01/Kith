import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InfiniteData } from '@tanstack/react-query';
import { OUTBOUND_KEY } from '@/constants/agent';
import { KEYS } from '@/constants/queryKeys';
import { savedRows } from '@/components/assistant/mergeTurn';
import { clearClientSession } from '@/lib/logout';
import { queryClient } from '@/lib/queryClient';
import { agentService } from '@/services/agent.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { ConversationPage } from '@/types/agent';
import { CONVERSATION, TURN, done, failure, started, step } from '../fixtures/agent/events';
import { frame, jsonResponse, sseResponse } from '../helpers/sse';

vi.mock('@/services/agent.service', () => ({ agentService: { getConversation: vi.fn() } }));

const W = 'w1';
const store = () => useAgentTurnStore.getState();
const send = (over: Partial<Parameters<ReturnType<typeof store>['send']>[0]> = {}) =>
  store().send({ workspaceId: W, conversationId: null, message: 'Show my tasks', ...over });
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);
const cached = () => savedRows(queryClient.getQueryData<InfiniteData<ConversationPage>>(KEYS.agentConversation(W, CONVERSATION)));
const fetchMock = vi.fn();

/** Answers each chat request with frames built from its own client_turn_id. */
const reply = (build: (id: string) => string[], open = false) =>
  fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) =>
    sseResponse(build(JSON.parse(init.body as string).client_turn_id), { open, signal: init.signal as AbortSignal }));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  useAuthStore.setState({ session: { access_token: 'old', expires_in: 3600 } });
  useWorkspaceStore.setState({ activeWorkspaceId: W });
});

afterEach(() => {
  store().reset();
  queryClient.clear();
  sessionStorage.clear();
  fetchMock.mockReset();
  vi.mocked(agentService.getConversation).mockReset();
  vi.useRealTimers();
});

describe('a turn that completes', () => {
  it('writes both rows into the cache, clears the live turn and the outbound record', async () => {
    reply((id) => [
      frame('turn_started', started(id)), frame('step', step('1', 'started')), frame('step', step('1', 'completed')),
      frame('done', done()),
    ]);
    await send();
    expect(store().live).toBeNull();
    expect(store().problems).toEqual({});
    expect(cached().map((r) => r.role)).toEqual(['user', 'assistant']);
    expect(store().stepHistory[TURN]).toEqual([step('1', 'completed')].map(({ id, kind, label, status }) => ({ id, kind, label, status })));
    expect(store().settled).toMatchObject({ requestedConversationId: null, conversationId: CONVERSATION });
    expect(sessionStorage.getItem(OUTBOUND_KEY)).toBeNull();
    expect(body(fetchMock.mock.calls[0])).toMatchObject({ conversation_id: null, message: 'Show my tasks' });
    expect(body(fetchMock.mock.calls[0])).not.toHaveProperty('viewed_container_id');
  });

  it('keeps one turn at a time and discards only the reset draft', async () => {
    reply((id) => [
      frame('turn_started', started(id)),
      frame('text_delta', { delta: 'provisional', modelCall: 1 }),
      frame('text_delta', { delta: 'kept', modelCall: 2 }),
      frame('text_reset', { modelCall: 1 }),
    ], true);
    void send();
    await vi.waitFor(() => expect(store().live?.drafts).toEqual({ 2: 'kept' }));
    await send({ message: 'second' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes once on a 401 and repeats the same body', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { access_token: 'new', expires_in: 3600 } }));
    reply((id) => [frame('turn_started', started(id)), frame('done', done())]);
    await send();
    const [first, refresh, again] = fetchMock.mock.calls;
    expect(refresh[0]).toContain('/v1/auth/refresh');
    expect(refresh[1]).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(body(again)).toEqual(body(first));
    expect((again[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer new' });
    expect(store().problems).toEqual({});
  });
});

describe('a turn that does not complete', () => {
  it('shows an in-stream error and retries with the same id and selection', async () => {
    const selection = { field: 'selected_task', payload: { task_id: 't' }, title: 'Tent', subtitle: null };
    reply((id) => [frame('turn_started', started(id)), frame('error', failure('AGENT_TOOL_FAILED'))]);
    await send({ selection });
    expect(store().problems.new).toMatchObject({ status: 'failed', error: { code: 'AGENT_TOOL_FAILED' } });
    reply((id) => [frame('turn_started', started(id)), frame('done', done())]);
    await store().retry('new');
    const [first, second] = fetchMock.mock.calls.map(body);
    expect(second.client_turn_id).toBe(first.client_turn_id);
    expect(second.selected_task).toEqual({ task_id: 't' });
  });

  it('stops, keeping the message for retry, then settles if the server had saved it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    reply((id) => [frame('turn_started', started(id))], true);
    void send({ conversationId: CONVERSATION });
    await vi.waitFor(() => expect(store().live?.status).toBe('working'));
    vi.mocked(agentService.getConversation).mockResolvedValue({
      messages: [{ id: 'm', turn_id: TURN, role: 'assistant', text: 'Saved', created_at: '' }],
    } as unknown as ConversationPage);
    store().stop();
    expect(store().problems[CONVERSATION]?.status).toBe('stopped');
    await vi.advanceTimersByTimeAsync(1600);
    expect(store().problems[CONVERSATION]).toBeUndefined();
  });

  it('after an interruption, retry replays the saved reply exactly once', async () => {
    reply((id) => [frame('turn_started', started(id))]);
    await send({ conversationId: CONVERSATION });
    expect(store().problems[CONVERSATION]?.status).toBe('interrupted');
    queryClient.setQueryData(KEYS.agentConversation(W, CONVERSATION), {
      pageParams: [undefined], pages: [{ conversation: {}, messages: [], next_cursor: null }],
    });
    reply((id) => [frame('turn_started', started(id, true)), frame('done', done('Saved', { replayed: true }))]);
    await store().retry(CONVERSATION);
    const [first, second] = fetchMock.mock.calls.map(body);
    expect(second.client_turn_id).toBe(first.client_turn_id);
    expect(cached()).toHaveLength(2);
  });

  it('records a rate limit with its wait', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { error: { code: 'RATE_LIMITED', message: 'x' } }, { 'Retry-After': '12' }));
    await send();
    expect(store().problems.new?.error).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 12, preStream: true });
    expect(store().cooldown?.code).toBe('RATE_LIMITED');
  });

  it('treats an unreadable known event as a failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    reply(() => [frame('done', { data: {} })]);
    await send();
    expect(store().problems.new?.error?.code).toBe('AGENT_STREAM_MALFORMED');
  });
});

describe('leaving', () => {
  it('offers a send interrupted by a page refresh, and resends it with the stored id', async () => {
    sessionStorage.setItem(OUTBOUND_KEY, JSON.stringify({
      workspaceId: W, conversationId: null, startedConversationId: null, turnId: null,
      clientTurnId: '44444444-4444-4444-8444-444444444444', message: 'Lost?', at: Date.now(),
    }));
    store().recover(W);
    expect(store().problems.new).toMatchObject({ recovered: true, message: 'Lost?' });
    reply((id) => [frame('turn_started', started(id)), frame('done', done())]);
    await store().retry('new');
    expect(body(fetchMock.mock.calls[0]).client_turn_id).toBe('44444444-4444-4444-8444-444444444444');
  });

  it.each([
    ['switching workspace', () => useWorkspaceStore.setState({ activeWorkspaceId: 'w2' })],
    ['logging out', () => clearClientSession()],
  ])('%s aborts the reply and leaves nothing behind', async (_name, leave) => {
    reply((id) => [frame('turn_started', started(id))], true);
    void send();
    await vi.waitFor(() => expect(store().live?.status).toBe('working'));
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal as AbortSignal;
    leave();
    expect(signal.aborted).toBe(true);
    expect(store().live).toBeNull();
    expect(store().problems).toEqual({});
    expect(sessionStorage.getItem(OUTBOUND_KEY)).toBeNull();
  });
});
