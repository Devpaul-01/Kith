jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { runConversationTurn } = require('../../../src/agent/services/conversation.service');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const context = { userId: '33333333-3333-4333-8333-333333333333', requestId: 'r',
  workspace: { id: WORKSPACE }, member: { id: MEMBER, role: 'admin', workspaceId: WORKSPACE, isActive: true } };

// A saved proposal call whose result is not a proposal: valid shape, damaged content.
const damaged = (name) => [[
  { role: 'user', content: 'rename me' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name, arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'a', content: '{"kind":"untrusted_tool_result","data":{}}' },
  { role: 'assistant', content: 'ok' },
]];

describe('V-7: damaged saved history does not lock a conversation', () => {
  it.each([['a damaged approval exchange', 'update_my_profile'], ['a tool that does not exist', 'no_such_tool']])(
    'starts fresh after %s', async (_label, name) => {
      const store = {
        acquire: jest.fn(async () => ({ state: 'ready', conversation_id: '44444444-4444-4444-8444-444444444444',
          mode: 'resume', model_role: 'admin', model_history: damaged(name), last_selection_request: null })),
        commit: jest.fn(async () => ({ state: 'saved', turn_count: 2 })), release: jest.fn(),
      };
      const runTurn = jest.fn(async () => ({ reply: { text: 'Hello', modelCalls: 1, toolCalls: 1 },
        history: [[
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'get_my_context', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c', content: '{"kind":"untrusted_tool_result","data":{}}' },
          { role: 'assistant', content: 'Hello' },
        ]] }));
      await runConversationTurn({ context, conversationId: '44444444-4444-4444-8444-444444444444', message: 'hi', runTurn, store });
      expect(runTurn.mock.calls[0][0].history).toEqual([]);
    });
});
