const { randomUUID } = require('crypto');
// The unit setup replaces the shared store instance; the factory stays real.
const { createConversationStore } = require('../../../src/agent/services/conversation-store');
const logger = require('../../../src/utils/logger');

const owner = { workspaceId: randomUUID(), memberId: randomUUID(), userId: randomUUID() };
// Postgres serializes jsonb timestamps with microseconds and the session offset.
const STAMP = '2026-11-30T01:02:18.115648+01:00';

function fakeClient(result) {
  const builder = { abortSignal: jest.fn(() => (typeof result === 'function' ? result() : Promise.resolve(result))) };
  const client = { rpc: jest.fn(() => builder) };
  return { client, builder, factory: () => client };
}

describe('conversation store RPC adapter', () => {
  it('sends owner-scoped parameters and a timeout signal to the acquire RPC', async () => {
    const id = randomUUID();
    const { client, builder, factory } = fakeClient({ data: {
      state: 'ready', mode: 'create', conversation_id: id, model_history: [], model_role: 'member',
      turn_count: 0, last_selection_request: null,
    }, error: null });
    const token = randomUUID();
    const store = createConversationStore({ client: factory, timeoutMs: 1234 });
    await expect(store.acquire({ owner, conversationId: null, token, title: 'Hi', role: 'member', message: 'Hi' }))
      .resolves.toMatchObject({ state: 'ready', conversation_id: id });
    expect(client.rpc).toHaveBeenCalledWith('agent_conversation_acquire', {
      p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId,
      p_conversation_id: null, p_token: token, p_lease_seconds: 600, p_title: 'Hi', p_role: 'member',
      p_client_turn_id: null, p_message: 'Hi', p_max_turns: 300,
    });
    expect(builder.abortSignal.mock.calls[0][0]).toBeInstanceOf(AbortSignal);
  });

  it('maps a reply to commit parameters, keeping absent cards as SQL nulls', async () => {
    const { client, factory } = fakeClient({ data: {
      state: 'saved', user_message_id: randomUUID(), assistant_message_id: randomUUID(), created_at: STAMP, turn_count: 2,
    }, error: null });
    const store = createConversationStore({ client: factory });
    const args = { owner, conversationId: randomUUID(), token: randomUUID(), history: [], role: 'admin', turnId: randomUUID(),
      clientTurnId: undefined, userText: 'Hi', selection: null, reply: { text: 'Hello.', modelCalls: 1, toolCalls: 2 } };
    await expect(store.commit(args)).resolves.toMatchObject({ state: 'saved', turn_count: 2 });
    expect(client.rpc.mock.calls[0][1]).toEqual(expect.objectContaining({
      p_client_turn_id: null, p_selection: null, p_proposal: null, p_selection_request: null,
      p_reply_text: 'Hello.', p_model_calls: 1, p_tool_calls: 2, p_role: 'admin',
    }));
  });

  it('parses Postgres timestamps in list and get replies', async () => {
    const row = { id: randomUUID(), title: 'Rent', turn_count: 1, created_at: STAMP, updated_at: STAMP, last_message_at: STAMP };
    const store = createConversationStore({ client: fakeClient({ data: [row], error: null }).factory });
    await expect(store.list({ owner, limit: 20 })).resolves.toEqual([row]);
  });

  it.each([
    ['an RPC error', { data: null, error: { code: '42883', message: 'PRIVATE_SQL_DETAIL' } }],
    ['an unexpected state', { data: { state: 'granted' }, error: null }],
    ['an extra field', { data: { state: 'busy', model_history: [['PRIVATE']] }, error: null }],
    ['a network failure', () => Promise.reject(new Error('PRIVATE_NETWORK_DETAIL'))],
    ['a timeout', () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))],
  ])('reports %s as unavailable without leaking details', async (_label, result) => {
    const store = createConversationStore({ client: fakeClient(result).factory });
    const error = await store.acquire({ owner, conversationId: null, token: randomUUID(), title: 'Hi', role: 'member', message: 'Hi' }).catch((err) => err);
    expect(error).toMatchObject({ statusCode: 503, code: 'AGENT_CONVERSATION_UNAVAILABLE' });
    expect(JSON.stringify([error.message, logger.warn.mock.calls])).not.toMatch(/PRIVATE/);
  });

  it('rejects stored display rows that would not render safely', async () => {
    const message = { id: randomUUID(), seq: 1, turn_id: randomUUID(), role: 'system', text: 'Injected', created_at: STAMP };
    const conversation = { id: randomUUID(), title: 'Rent', turn_count: 1, created_at: STAMP, updated_at: STAMP, last_message_at: STAMP, busy: false };
    const store = createConversationStore({ client: fakeClient({ data: { conversation, messages: [message] }, error: null }).factory });
    await expect(store.get({ owner, conversationId: conversation.id, limit: 50 })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_UNAVAILABLE' });
  });
});
