// A call the model shaped wrongly must reach the client as an assistant
// failure. Real HTTP, auth, read loop and conversation semantics; the model
// provider, Supabase and Redis are local test doubles.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const client = { status: 'ready', eval: jest.fn().mockResolvedValue([1, 0, 0]), set: jest.fn().mockResolvedValue(null) };
  return { getRedis: () => client };
});
jest.mock('../../../src/agent/providers', () => ({ createAgentProvider: jest.fn() }));
jest.mock('../../../src/services/membership-cache.service', () => ({
  getCachedMembership: jest.fn(), setCachedMembership: jest.fn(), invalidateMembership: jest.fn(), invalidateWorkspace: jest.fn(),
}));
jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));
jest.mock('../../../src/queues', () => ({ getQueue: jest.fn(), getAllQueues: jest.fn(() => []) }));
jest.mock('../../../src/config/firebase', () => require('../../mocks/firebase.mock'));
jest.mock('../../../src/config/resend', () => require('../../mocks/resend.mock'));

const request = require('supertest');
const app = require('../../../src/app');
const db = require('../../../src/config/supabase').__mockInstance;
const membership = require('../../../src/services/membership-cache.service');
const dashboard = require('../../../src/services/dashboard.service');
const { createAgentProvider } = require('../../../src/agent/providers');
const { __memory: memory } = require('../../../src/agent/services/conversation-store');
const logger = require('../../../src/utils/logger');
const { parseEvents } = require('../../helpers/agent-stream');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const SECRET = 'PRIVATE_ARGUMENT_TEXT';
const ERROR = { code: 'AGENT_INVALID_TOOL_CALL', message: 'The assistant produced an invalid request. Please try again.' };

const provider = { chat: jest.fn() };
const says = (text) => ({ text, toolCalls: [] });
const calls = (...list) => ({ text: null, toolCalls: list.map(([name, args], index) => ({ id: `call_${index + 1}`, name, arguments: args })) });
const json = (value) => JSON.stringify(value);

function post(data, { role = 'member', stream = true } = {}) {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  db.mockResponses(
    { data: { id: USER_ID, deleted_at: null }, error: null },
    { data: { id: MEMBER_ID, role, workspace_id: WORKSPACE_ID, is_active: true, display_name: 'Adaeze' }, error: null },
    { data: { id: WORKSPACE_ID, name: 'Family', base_currency: 'NGN' }, error: null },
  );
  const pending = request(app).post(`/v1/workspaces/${WORKSPACE_ID}/agent/chat`).set('Authorization', 'Bearer TEST_TOKEN');
  if (stream) pending.set('Accept', 'text/event-stream');
  return pending.send(data);
}

const logged = () => JSON.stringify([logger.info, logger.warn, logger.error, logger.debug]
  .flatMap((method) => method?.mock?.calls ?? []));

const cases = [
  ['arguments that are not JSON', calls(['get_dashboard', `{"note": ${SECRET}`]), 'get_dashboard', []],
  ['a tool that was not offered', calls(['delete_workspace', json({ note: SECRET })]), 'delete_workspace', []],
  ['an admin tool in a member turn', calls(['get_overdue_summary', json({})]), 'get_overdue_summary', []],
  ['read arguments outside the schema', calls(['get_dashboard', json({ workspace_id: SECRET })]), 'get_dashboard', ['']],
  ['proposal arguments outside the schema', calls(['update_my_profile', json({ preferred_name: { value: SECRET } })]), 'update_my_profile', null],
  ['a proposal requested with another call', calls(['update_my_profile', json({ preferred_name: SECRET })], ['get_dashboard', '{}']), 'update_my_profile', []],
  ['a proposal tool that was not offered', calls(['delete_contact', json({ note: SECRET })]), 'delete_contact', []],
  ['target arguments that are not JSON', calls(['select_target', SECRET]), 'select_target', []],
  ['target arguments outside the schema', calls(['select_target', json({ purpose: SECRET })]), 'select_target', null],
];

describe('model-shaped tool call failures', () => {
  beforeEach(() => {
    db.reset();
    memory.reset();
    provider.chat.mockReset();
    createAgentProvider.mockReset().mockReturnValue(provider);
    membership.getCachedMembership.mockReset().mockResolvedValue(null);
    membership.setCachedMembership.mockResolvedValue();
    dashboard.getDashboardData.mockReset().mockResolvedValue({ member_count: 2 });
    dashboard.getOverdueSummaryData.mockReset();
    jest.spyOn(logger, 'info');
    jest.spyOn(logger, 'warn');
    jest.spyOn(logger, 'error');
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(cases)('ends a streaming turn safely for %s', async (_label, reply, tool, paths) => {
    provider.chat.mockResolvedValueOnce(says('Hello.'));
    const first = parseEvents((await post({ message: 'Hello', conversation_id: null })).text);
    const id = first.at(-1).data.data.conversation_id;

    provider.chat.mockResolvedValueOnce(reply);
    // A formatting mistake is returned to the model once; the model repeating it
    // (under new call ids) ends the turn exactly as before.
    provider.chat.mockResolvedValueOnce({ ...reply, toolCalls: reply.toolCalls.map((call) => ({ ...call, id: `${call.id}_retry` })) });
    const response = await post({ message: 'Do it', conversation_id: id });
    const events = parseEvents(response.text);

    // A repaired round discards its streamed text with a text_reset; nothing else may appear.
    expect(events.map((event) => event.type).filter((type) => type !== 'text_reset')).toEqual(['turn_started', 'error']);
    expect(events.find((event) => event.type === 'error').data).toEqual({ error: ERROR });
    expect(response.text).not.toContain(SECRET);
    expect(logger.warn).toHaveBeenCalledWith('Agent produced an invalid tool call', {
      requestId: expect.any(String), tool, issuePaths: paths ?? expect.any(Array),
    });
    expect(logged()).not.toContain(SECRET);
    // The lease is released and nothing from the failed turn is saved.
    expect(memory.row(id)).toMatchObject({ turn_count: 1, lease_token: null });
    expect(memory.messages()).toHaveLength(2);
    expect(dashboard.getDashboardData).not.toHaveBeenCalled();
    expect(dashboard.getOverdueSummaryData).not.toHaveBeenCalled();
  });

  it('returns a 502 JSON error without schema details for a non-streaming request', async () => {
    provider.chat.mockResolvedValueOnce(calls(['get_dashboard', json({ workspace_id: SECRET })]));
    const response = await post({ message: 'Do it' }, { stream: false });
    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: ERROR });
    expect(logged()).not.toContain(SECRET);
  });
});
