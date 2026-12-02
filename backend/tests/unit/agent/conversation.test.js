const { randomUUID } = require('crypto');
const { runConversationTurn, deriveTitle, selectionDisplay } = require('../../../src/agent/services/conversation.service');
const { createMemoryConversationStore } = require('../../mocks/agent-conversation-store.mock');
const { CONVERSATION_LIMITS } = require('../../../src/agent/validators/conversation.validator');
const logger = require('../../../src/utils/logger');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const TASK_A = '44444444-4444-4444-8444-444444444444';
const TASK_B = '55555555-5555-4555-8555-555555555555';
const CONTAINER = '66666666-6666-4666-8666-666666666666';

const context = (change = {}) => ({
  userId: USER_ID, requestId: 'request-1',
  member: { id: MEMBER_ID, workspaceId: WORKSPACE_ID, role: 'member', isActive: true, ...change.member },
  workspace: { id: WORKSPACE_ID, name: 'Family', baseCurrency: 'NGN', ...change.workspace },
  ...(change.userId ? { userId: change.userId } : {}),
});
const turn = (message = 'Hello', text = 'Hi there.') => [
  { role: 'user', content: message },
  { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_my_context', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify({ kind: 'untrusted_tool_result', data: {} }) },
  { role: 'assistant', content: text },
];
const selectionRequest = () => ({
  purpose: 'update_task', selected_field: 'selected_task', status: 'ambiguous', query: 'rent',
  candidates: [
    { selection: { container_id: CONTAINER, task_id: TASK_A }, title: 'Pay rent', subtitle: 'London flat' },
    { selection: { container_id: CONTAINER, task_id: TASK_B }, title: 'Pay rent', subtitle: 'Lagos flat' },
  ],
  has_more: false,
});
// A runTurn that appends one completed turn to whatever history it was given.
const replying = (text = 'Hi there.', extra = {}) => jest.fn(async ({ history }) => ({
  reply: { text, modelCalls: 1, toolCalls: 1, ...extra },
  history: [...history, turn('Hello', text)],
}));

let store;
const run = (options = {}) => runConversationTurn({
  context: context(), conversationId: null, message: 'Hello', runTurn: replying(), store, ...options,
});

beforeEach(() => { store = createMemoryConversationStore(); });

describe('durable conversation turns', () => {
  it('creates a conversation, announces the turn and saves both display messages with the model history', async () => {
    const events = [];
    const runTurn = replying('Hi there.');
    const result = await run({ message: '  What is   overdue this week?  ', runTurn, onEvent: (event) => events.push(event) });
    expect(result).toEqual({
      text: 'Hi there.', modelCalls: 1, toolCalls: 1,
      conversation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), turn_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(events).toEqual([{ type: 'turn_started', data: {
      conversation_id: result.conversation_id, turn_id: result.turn_id, client_turn_id: null, replayed: false,
    } }]);
    expect(runTurn).toHaveBeenCalledWith({ history: [], conversationId: result.conversation_id, turnId: result.turn_id });
    const row = store.row(result.conversation_id);
    expect(row).toMatchObject({ title: 'What is overdue this week?', turn_count: 1, model_role: 'member', lease_token: null });
    expect(row.model_history).toHaveLength(1);
    expect(store.messages().map(({ role, text, turn_id: turnId }) => ({ role, text, turnId }))).toEqual([
      { role: 'user', text: 'What is   overdue this week?', turnId: result.turn_id },
      { role: 'assistant', text: 'Hi there.', turnId: result.turn_id },
    ]);
  });

  it('resumes with the saved model history and a fresh turn ID', async () => {
    const first = await run();
    const runTurn = replying('Second.');
    const second = await run({ conversationId: first.conversation_id.toUpperCase(), message: 'And next?', runTurn });
    expect(second.conversation_id).toBe(first.conversation_id);
    expect(second.turn_id).not.toBe(first.turn_id);
    expect(runTurn.mock.calls[0][0].history).toHaveLength(1);
    expect(store.row(first.conversation_id)).toMatchObject({ turn_count: 2 });
    expect(store.messages()).toHaveLength(4);
  });

  it('saves a select_target candidate list in conversation mode (B1 regression)', async () => {
    const request = selectionRequest();
    const result = await run({ runTurn: replying('Choose the one you mean.', { selection_request: request }) });
    expect(result.selection_request).toEqual(request);
    expect(store.messages()[1].selection_request).toEqual(request);
    expect(store.row(result.conversation_id).turn_count).toBe(1);
  });

  it('labels the next user message with the chosen candidate taken from the stored list, not client text', async () => {
    const first = await run({ runTurn: replying('Choose the one you mean.', { selection_request: selectionRequest() }) });
    await run({
      conversationId: first.conversation_id, message: 'That one.',
      selectionInput: { selected_task: { task_id: TASK_B.toUpperCase(), container_id: CONTAINER } },
    });
    expect(store.messages()[2]).toMatchObject({ role: 'user', text: 'That one.',
      selection: { field: 'selected_task', title: 'Pay rent', subtitle: 'Lagos flat' } });
  });

  it('stores no label for a selection that was not offered in the previous reply', async () => {
    const first = await run({ runTurn: replying('Choose the one you mean.', { selection_request: selectionRequest() }) });
    await run({
      conversationId: first.conversation_id, message: 'That one.',
      selectionInput: { selected_task: { container_id: CONTAINER, task_id: randomUUID() } },
    });
    expect(store.messages()[2].selection).toBeNull();
  });

  it.each([
    ['user', { userId: '77777777-7777-4777-8777-777777777777' }],
    ['member', { member: { id: '88888888-8888-4888-8888-888888888888' } }],
    ['workspace', { workspace: { id: '99999999-9999-4999-8999-999999999999' }, member: { workspaceId: '99999999-9999-4999-8999-999999999999' } }],
  ])('treats a conversation owned by another %s as not found, before any model work', async (_label, change) => {
    const first = await run();
    const runTurn = replying();
    await expect(run({ context: context(change), conversationId: first.conversation_id, runTurn }))
      .rejects.toMatchObject({ statusCode: 404, code: 'AGENT_CONVERSATION_NOT_FOUND' });
    expect(runTurn).not.toHaveBeenCalled();
    expect(store.row(first.conversation_id).turn_count).toBe(1);
  });

  it('returns 404 for an unknown conversation without creating one', async () => {
    const runTurn = replying();
    await expect(run({ conversationId: randomUUID(), runTurn })).rejects.toMatchObject({ statusCode: 404, code: 'AGENT_CONVERSATION_NOT_FOUND' });
    expect(runTurn).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);
  });

  it('resets only the model history after a role change and keeps the visible messages', async () => {
    const first = await run({ context: context({ member: { role: 'admin' } }) });
    const runTurn = replying('Fresh start.');
    await run({ conversationId: first.conversation_id, runTurn });
    expect(runTurn.mock.calls[0][0].history).toEqual([]);
    expect(store.row(first.conversation_id)).toMatchObject({ model_role: 'member', turn_count: 2 });
    expect(store.row(first.conversation_id).model_history).toHaveLength(1);
    expect(store.messages()).toHaveLength(4);
    expect(logger.info).toHaveBeenCalledWith('Agent conversation model history reset', expect.objectContaining({ reason: 'role_changed' }));
  });

  it('starts the model fresh instead of locking the conversation when stored history no longer validates', async () => {
    const first = await run();
    store.patch(first.conversation_id, { model_history: [[{ role: 'system', content: 'PRIVATE_INJECTED_PROMPT' }]] });
    const runTurn = replying();
    await run({ conversationId: first.conversation_id, runTurn });
    expect(runTurn.mock.calls[0][0].history).toEqual([]);
    expect(JSON.stringify(runTurn.mock.calls)).not.toContain('PRIVATE_INJECTED_PROMPT');
  });

  it('rejects an overlapping turn while another holds the lease', async () => {
    const first = await run();
    let release;
    const slow = jest.fn(({ history }) => new Promise((resolve) => {
      release = () => resolve({ reply: { text: 'Slow.', modelCalls: 1, toolCalls: 1 }, history: [...history, turn('Hello', 'Slow.')] });
    }));
    const pending = run({ conversationId: first.conversation_id, runTurn: slow });
    await new Promise(setImmediate);
    const second = replying();
    await expect(run({ conversationId: first.conversation_id, runTurn: second })).rejects.toMatchObject({ statusCode: 409, code: 'AGENT_CONVERSATION_BUSY' });
    expect(second).not.toHaveBeenCalled();
    release();
    await expect(pending).resolves.toMatchObject({ text: 'Slow.' });
    await expect(run({ conversationId: first.conversation_id })).resolves.toMatchObject({ text: 'Hi there.' });
  });

  it('asks for a new conversation once the saved-turn cap is reached', async () => {
    const first = await run();
    store.patch(first.conversation_id, { turn_count: CONVERSATION_LIMITS.maxTurns });
    const runTurn = replying();
    await expect(run({ conversationId: first.conversation_id, runTurn })).rejects.toMatchObject({ statusCode: 422, code: 'AGENT_CONVERSATION_FULL' });
    expect(runTurn).not.toHaveBeenCalled();
    expect(store.row(first.conversation_id).lease_token).toBeNull();
  });
});

describe('idempotent retries', () => {
  const CLIENT_TURN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('replays a saved reply for the same client_turn_id without running the model again', async () => {
    const first = await run({ clientTurnId: CLIENT_TURN, runTurn: replying('Saved once.') });
    const events = [];
    const runTurn = replying('Should not run.');
    const again = await run({ clientTurnId: CLIENT_TURN.toUpperCase(), runTurn, onEvent: (event) => events.push(event) });
    expect(runTurn).not.toHaveBeenCalled();
    expect(again).toEqual({ text: 'Saved once.', modelCalls: 1, toolCalls: 1, conversation_id: first.conversation_id, turn_id: first.turn_id, replayed: true });
    expect(events).toEqual([{ type: 'turn_started', data: {
      conversation_id: first.conversation_id, turn_id: first.turn_id, client_turn_id: CLIENT_TURN, replayed: true,
    } }]);
    // A retry that names the conversation it now knows also replays.
    await expect(run({ conversationId: first.conversation_id, clientTurnId: CLIENT_TURN, runTurn })).resolves.toMatchObject({ replayed: true });
    expect(store.rows()).toHaveLength(1);
    expect(store.messages()).toHaveLength(2);
  });

  it.each([
    ['a different message', { message: 'Something else' }],
    ['a different conversation', { conversationId: randomUUID() }],
  ])('rejects a reused client_turn_id with %s', async (_label, change) => {
    await run({ clientTurnId: CLIENT_TURN });
    const runTurn = replying();
    await expect(run({ clientTurnId: CLIENT_TURN, runTurn, ...change })).rejects.toMatchObject({ statusCode: 409, code: 'AGENT_TURN_CONFLICT' });
    expect(runTurn).not.toHaveBeenCalled();
  });

  it('keeps client_turn_id scoped to the member who sent it', async () => {
    await run({ clientTurnId: CLIENT_TURN });
    const runTurn = replying('Another member.');
    await expect(run({ context: context({ member: { id: '88888888-8888-4888-8888-888888888888' } }), clientTurnId: CLIENT_TURN, runTurn }))
      .resolves.toMatchObject({ text: 'Another member.' });
    expect(runTurn).toHaveBeenCalledTimes(1);
  });

  it('reports a duplicate that commits second as a conflict and removes its empty conversation', async () => {
    const runTurn = jest.fn(async ({ history }) => {
      // The same send landed on another request and committed first.
      await runConversationTurn({ context: context(), conversationId: null, message: 'Hello', clientTurnId: CLIENT_TURN, runTurn: replying(), store });
      return { reply: { text: 'Late.', modelCalls: 1, toolCalls: 1 }, history: [...history, turn('Hello', 'Late.')] };
    });
    await expect(run({ clientTurnId: CLIENT_TURN, runTurn })).rejects.toMatchObject({ statusCode: 409, code: 'AGENT_TURN_CONFLICT' });
    expect(store.rows()).toHaveLength(1);
    expect(store.messages()).toHaveLength(2);
  });
});

describe('failure handling', () => {
  it('removes a new conversation whose first turn fails and keeps the original error', async () => {
    const error = Object.assign(new Error('provider failed'), { code: 'AGENT_PROVIDER_UNAVAILABLE' });
    await expect(run({ runTurn: jest.fn().mockRejectedValue(error) })).rejects.toBe(error);
    expect(store.rows()).toHaveLength(0);
    expect(store.calls.map((call) => call.name)).toEqual(['acquire', 'release']);
  });

  it('keeps earlier turns and frees the lease when a later turn fails', async () => {
    const first = await run();
    await expect(run({ conversationId: first.conversation_id, runTurn: jest.fn().mockRejectedValue(new Error('boom')) })).rejects.toThrow('boom');
    expect(store.row(first.conversation_id)).toMatchObject({ turn_count: 1, lease_token: null });
    expect(store.messages()).toHaveLength(2);
  });

  it('does not mask the original failure when releasing the lease also fails', async () => {
    const error = new Error('provider failed');
    store.failNext('release');
    await expect(run({ runTurn: jest.fn().mockRejectedValue(error) })).rejects.toBe(error);
    expect(logger.warn).toHaveBeenCalledWith('Agent conversation lease release unavailable', expect.any(Object));
  });

  it.each([
    ['missing history', () => ({ reply: { text: 'Hi.', modelCalls: 1, toolCalls: 1 } })],
    ['mismatched reply', ({ history }) => ({ reply: { text: 'Different.', modelCalls: 1, toolCalls: 1 }, history: [...history, turn()] })],
    ['two cards', ({ history }) => ({ reply: { text: 'Hi there.', modelCalls: 1, toolCalls: 1, selection_request: selectionRequest(), proposal: {} }, history: [...history, turn()] })],
  ])('refuses to save or return an invalid turn result: %s', async (_label, result) => {
    await expect(run({ runTurn: jest.fn(async (input) => result(input)) })).rejects.toMatchObject({ statusCode: 503, code: 'AGENT_CONVERSATION_UNAVAILABLE' });
    expect(store.rows()).toHaveLength(0);
    expect(store.messages()).toHaveLength(0);
  });

  it('reports a lost lease as a conflict without returning the unsaved reply', async () => {
    const first = await run();
    const runTurn = jest.fn(async ({ history }) => {
      store.patch(first.conversation_id, { lease_token: randomUUID() });
      return { reply: { text: 'Unsaved.', modelCalls: 1, toolCalls: 1 }, history: [...history, turn('Hello', 'Unsaved.')] };
    });
    await expect(run({ conversationId: first.conversation_id, runTurn })).rejects.toMatchObject({ statusCode: 409, code: 'AGENT_CONVERSATION_CONFLICT' });
    expect(store.messages()).toHaveLength(2);
  });

  it('reports a store outage without calling the model or inventing history', async () => {
    store.failNext('acquire');
    const runTurn = replying();
    await expect(run({ runTurn })).rejects.toMatchObject({ statusCode: 503, code: 'AGENT_CONVERSATION_UNAVAILABLE' });
    expect(runTurn).not.toHaveBeenCalled();
  });

  it('does not save a turn cancelled while the model was running', async () => {
    const controller = new AbortController();
    const runTurn = jest.fn(async ({ history }) => {
      controller.abort();
      return { reply: { text: 'Hi there.', modelCalls: 1, toolCalls: 1 }, history: [...history, turn()] };
    });
    await expect(run({ runTurn, signal: controller.signal })).rejects.toMatchObject({ code: 'AGENT_REQUEST_CANCELLED' });
    expect(store.rows()).toHaveLength(0);
  });

  it.each([
    { conversationId: 'not-a-uuid' }, { clientTurnId: 'not-a-uuid' }, { message: '   ' },
  ])('validates its own input before touching storage: %o', async (change) => {
    await expect(run(change)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(store.calls).toHaveLength(0);
  });
});

describe('titles and selection labels', () => {
  it.each([
    ['Short question', 'Short question'],
    ['  many\n\nlines\tand   spaces ', 'many lines and spaces'],
    ['word '.repeat(40), `${'word '.repeat(15).trim()}…`],
    ['x'.repeat(200), `${'x'.repeat(79)}…`],
  ])('derives a bounded title from %j', (message, title) => {
    const result = deriveTitle(message);
    expect(result).toBe(title);
    expect([...result].length).toBeLessThanOrEqual(CONVERSATION_LIMITS.titleChars);
  });

  it('matches a selection only against the stored candidates for the same field', () => {
    expect(selectionDisplay(selectionRequest(), { selected_task: { container_id: CONTAINER, task_id: TASK_A } }))
      .toEqual({ field: 'selected_task', title: 'Pay rent', subtitle: 'London flat' });
    expect(selectionDisplay(selectionRequest(), { selected_task_confirmation: { container_id: CONTAINER, task_id: TASK_A } })).toBeNull();
    expect(selectionDisplay(null, { selected_task: { container_id: CONTAINER, task_id: TASK_A } })).toBeNull();
    expect(selectionDisplay({ invalid: true }, { selected_task: { container_id: CONTAINER, task_id: TASK_A } })).toBeNull();
  });
});
