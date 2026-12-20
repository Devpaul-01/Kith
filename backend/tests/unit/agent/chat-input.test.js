const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { getMyContext } = require('../../../src/agent/services/read-tools.service');
const { context } = require('../../helpers/agent-proposal');

const ID = '11111111-1111-4111-8111-111111111111';

describe('chat input', () => {
  it('accepts a plain message and a conversation id', () => {
    expect(chatInputSchema.safeParse({ message: 'Hi' }).success).toBe(true);
    expect(chatInputSchema.safeParse({ message: 'Hi', conversation_id: ID }).success).toBe(true);
  });

  it.each(['viewed_container_id', 'viewed_container', 'workspace_id', 'member_id', 'role'])(
    'rejects a client-supplied %s, since the page being viewed never steers the agent', (field) => {
      expect(chatInputSchema.safeParse({ message: 'Hi', [field]: ID }).success).toBe(false);
    });
});

describe('get_my_context', () => {
  it('returns only the authenticated identity and workspace, with no page or viewport context', async () => {
    const result = await getMyContext({ context: context() });
    expect(Object.keys(result).sort()).toEqual(['base_currency', 'display_name', 'is_proxy', 'member_id', 'role', 'workspace_id', 'workspace_name']);
  });
});
