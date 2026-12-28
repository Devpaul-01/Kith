// Real conversation store, service and history service against Postgres
// through PostgREST (the agent_conversation_* RPCs). No model calls: each
// turn's result is supplied by the test.
const { randomUUID } = require('crypto');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { conversationStore: store } = require('../../../src/agent/services/conversation-store');
const { runConversationTurn } = require('../../../src/agent/services/conversation.service');
const history = require('../../../src/agent/services/conversation-history.service');
const { seedWorkspaceWithAdmin, seedAdditionalMember, cleanupWorkspace } = require('../../helpers/dbHelper');

const noStatuses = async () => new Map();
const turn = (user, text) => [
  { role: 'user', content: user },
  { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_my_context', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify({ kind: 'untrusted_tool_result', data: {} }) },
  { role: 'assistant', content: text },
];
const replying = (text, extra = {}) => async ({ history: saved }) => ({
  reply: { text, modelCalls: 1, toolCalls: 1, ...extra }, history: [...saved, turn('message', text)],
});
function context(tenant, actor = tenant.admin, role = actor.member.role) {
  return { userId: actor.user.id, requestId: randomUUID(),
    member: { id: actor.member.id, workspaceId: tenant.workspace.id, role, isActive: true },
    workspace: { id: tenant.workspace.id, name: tenant.workspace.name, baseCurrency: 'NGN' } };
}

describe('agent conversation persistence', () => {
  let tenant;
  let other;
  beforeEach(async () => {
    const seeded = await seedWorkspaceWithAdmin(supabaseAdmin);
    tenant = { ...seeded, admin: seeded };
    other = await seedAdditionalMember(supabaseAdmin, tenant.workspace.id);
  });
  afterEach(async () => { await cleanupWorkspace(supabaseAdmin, tenant.workspace.id); });

  it('saves, replays, resumes, pages, renames and deletes a conversation', async () => {
    const actor = context(tenant);
    const taskId = randomUUID();
    const containerId = randomUUID();
    // A null subtitle must survive storage: nested nulls are part of the card.
    const request = { purpose: 'update_task', selected_field: 'selected_task', status: 'ambiguous', query: 'rent', has_more: false,
      candidates: [{ selection: { container_id: containerId, task_id: taskId }, title: 'Pay rent', subtitle: null }] };
    const clientTurnId = randomUUID();
    const first = await runConversationTurn({ context: actor, conversationId: null, clientTurnId, store,
      message: 'Which rent task is overdue?', runTurn: replying('Choose the one you mean.', { selection_request: request }) });
    expect(first.selection_request).toEqual(request);

    const replay = await runConversationTurn({ context: actor, conversationId: null, clientTurnId, store,
      message: 'Which rent task is overdue?', runTurn: jest.fn() });
    expect(replay).toEqual({ ...first, replayed: true });
    await expect(runConversationTurn({ context: actor, conversationId: null, clientTurnId, store, message: 'Changed', runTurn: jest.fn() }))
      .rejects.toMatchObject({ code: 'AGENT_TURN_CONFLICT' });

    const resumed = jest.fn(replying('Updated.'));
    await runConversationTurn({ context: actor, conversationId: first.conversation_id, store, message: 'That one.',
      selectionInput: { selected_task: { task_id: taskId, container_id: containerId } }, runTurn: resumed });
    expect(resumed.mock.calls[0][0].history).toHaveLength(1);

    const page = await history.getConversation({ context: actor, conversationId: first.conversation_id, limit: 2, store, statuses: noStatuses });
    expect(page.messages.map((message) => message.text)).toEqual(['That one.', 'Updated.']);
    expect(page.messages[0].selection).toEqual({ field: 'selected_task', title: 'Pay rent', subtitle: null });
    const older = await history.getConversation({ context: actor, conversationId: first.conversation_id, limit: 2,
      before: Number(page.next_cursor), store, statuses: noStatuses });
    expect(older.messages[1].selection_request).toEqual(request);
    expect(older.next_cursor).toBeNull();

    await runConversationTurn({ context: actor, conversationId: null, store, message: 'Second', runTurn: replying('Ok.') });
    const firstPage = await history.listConversations({ context: actor, limit: 1, store });
    const secondPage = await history.listConversations({ context: actor, limit: 1, cursor: firstPage.next_cursor, store });
    expect([firstPage.conversations[0].title, secondPage.conversations[0].title]).toEqual(['Second', 'Which rent task is overdue?']);
    expect(secondPage.next_cursor).toBeNull();

    await expect(history.renameConversation({ context: actor, conversationId: first.conversation_id, title: 'Rent', store }))
      .resolves.toMatchObject({ title: 'Rent' });
    await history.deleteConversation({ context: actor, conversationId: first.conversation_id, store });
    const { count } = await supabaseAdmin.from('agent_messages').select('id', { count: 'exact', head: true })
      .eq('conversation_id', first.conversation_id);
    expect(count).toBe(0);
  });

  it('keeps conversations private to their member and resets model context after a role change', async () => {
    const admin = context(tenant);
    const first = await runConversationTurn({ context: admin, conversationId: null, store, message: 'Hello', runTurn: replying('Hi.') });
    const member = context(tenant, other);
    await expect(runConversationTurn({ context: member, conversationId: first.conversation_id, store, message: 'Peek', runTurn: jest.fn() }))
      .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_NOT_FOUND' });
    await expect(history.getConversation({ context: member, conversationId: first.conversation_id, store, statuses: noStatuses }))
      .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_NOT_FOUND' });
    expect((await history.listConversations({ context: member, store })).conversations).toEqual([]);

    const downgraded = jest.fn(replying('Fresh.'));
    await runConversationTurn({ context: context(tenant, tenant.admin, 'member'), conversationId: first.conversation_id, store,
      message: 'Again', runTurn: downgraded });
    expect(downgraded.mock.calls[0][0].history).toEqual([]);
  });

  it('removes a new conversation whose first turn fails and serializes concurrent turns', async () => {
    const actor = context(tenant);
    await expect(runConversationTurn({ context: actor, conversationId: null, store, message: 'Boom',
      runTurn: async () => { throw new Error('provider failed'); } })).rejects.toThrow('provider failed');
    const { count } = await supabaseAdmin.from('agent_conversations').select('id', { count: 'exact', head: true })
      .eq('workspace_id', tenant.workspace.id);
    expect(count).toBe(0);

    const first = await runConversationTurn({ context: actor, conversationId: null, store, message: 'Hello', runTurn: replying('Hi.') });
    let release;
    const slow = runConversationTurn({ context: actor, conversationId: first.conversation_id, store, message: 'Slow',
      runTurn: (input) => new Promise((resolve) => { release = () => resolve(replying('Slow.')(input)); }) });
    while (!release) await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(runConversationTurn({ context: actor, conversationId: first.conversation_id, store, message: 'Overlap', runTurn: jest.fn() }))
      .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_BUSY' });
    release();
    await expect(slow).resolves.toMatchObject({ text: 'Slow.' });
  });
});
