// Retrying a saved selection turn replays it even after the chosen record has
// changed. Real HTTP, auth, conversation, budget and Gemini adapter; the target
// selector, Supabase, Redis and model transport are local test doubles.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const Redis = require('ioredis-mock');
  const redis = new Redis();
  const client = {
    status: 'ready',
    set: jest.fn().mockResolvedValue(null),
    eval: jest.fn((script, ...args) => redis.eval(`
      local original_call = redis.call
      redis.call = function(command, ...)
        if command == 'HMGET' then
          local args = {...}
          local result = {}
          for i = 2, #args do result[i - 1] = original_call('HGET', args[1], args[i]) end
          return result
        end
        return original_call(command, ...)
      end
    ` + script, ...args)),
  };
  return { getRedis: () => client, __client: client, __redis: redis };
});
jest.mock('../../../src/agent/services/task-proposal.service', () => {
  const actual = jest.requireActual('../../../src/agent/services/task-proposal.service');
  return { ...actual, selectTask: jest.fn() };
});
jest.mock('../../../src/services/membership-cache.service', () => ({
  getCachedMembership: jest.fn(), setCachedMembership: jest.fn(), invalidateMembership: jest.fn(), invalidateWorkspace: jest.fn(),
}));
jest.mock('../../../src/queues', () => ({ getQueue: jest.fn(), getAllQueues: jest.fn(() => []) }));
jest.mock('../../../src/config/firebase', () => require('../../mocks/firebase.mock'));
jest.mock('../../../src/config/resend', () => require('../../mocks/resend.mock'));

const request = require('supertest');
const app = require('../../../src/app');
const db = require('../../../src/config/supabase').__mockInstance;
const { __client: client, __redis: redis } = require('../../../src/config/redis');
const membershipCache = require('../../../src/services/membership-cache.service');
const { selectTask } = require('../../../src/agent/services/task-proposal.service');
const { __memory: memory } = require('../../../src/agent/services/conversation-store');
const { AppError, NotFoundError } = require('../../../src/utils/errors');
const { context, member } = require('../../helpers/agent-proposal');
const { selectedTask, taskSnapshot } = require('../../helpers/agent-task-proposal');
const { textChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const CLIENT_TURN_ID = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const NEXT_TURN_ID = 'bbcdefab-cdef-4abc-8def-abcdefabcdef';
const completion = (text) => new Response(JSON.stringify({
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
}), { headers: { 'Content-Type': 'application/json' } });
const stale = () => new AppError('The selected task changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');

function post(data, { stream = false } = {}) {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: context().userId } }, error: null });
  db.mockResponses(
    { data: { id: context().userId, deleted_at: null }, error: null },
    { data: { ...member(), role: 'member', display_name: 'Adaeze' }, error: null },
    { data: { id: context().workspace.id, name: 'Family', base_currency: 'NGN' }, error: null },
  );
  const pending = request(app).post(`/v1/workspaces/${context().workspace.id}/agent/chat`).set('Authorization', 'Bearer TEST_TOKEN');
  if (stream) pending.set('Accept', 'text/event-stream');
  return pending.send(data);
}
const selectionTurn = (extra = {}) => ({
  message: 'That one.', conversation_id: null, client_turn_id: CLIENT_TURN_ID, selected_task: selectedTask(), ...extra,
});

describe('replaying a saved selection turn', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); memory.reset(); await redis.flushall();
    client.eval.mockClear();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    selectTask.mockReset().mockResolvedValue(taskSnapshot());
    process.env.GEMINI_API_KEY = 'FAKE_REPLAY_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion('Saved reply.'));
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  async function saveSelectionTurn() {
    const first = await post(selectionTurn());
    expect(first.status).toBe(200);
    expect(selectTask).toHaveBeenCalledTimes(1);
    // The saved turn was budgeted, so the replay assertions below are meaningful.
    expect(client.eval).toHaveBeenCalled();
    selectTask.mockClear().mockRejectedValue(stale());
    fetchSpy.mockClear();
    client.eval.mockClear();
    return first.body.data;
  }

  it.each([['a new conversation', false], ['an existing conversation', true]])(
    'streams the saved reply for %s without resolving the selection, calling the model or using budget',
    async (_label, withId) => {
      const saved = await saveSelectionTurn();
      const response = await post(selectionTurn(withId ? { conversation_id: saved.conversation_id } : {}), { stream: true });
      const events = parseEvents(response.text);

      expect(events.map((event) => event.type)).toEqual(['turn_started', 'done']);
      expect(events[0].data).toEqual({
        conversation_id: saved.conversation_id, turn_id: saved.turn_id, client_turn_id: CLIENT_TURN_ID, replayed: true,
      });
      expect(events[1].data.data).toEqual({ ...saved, replayed: true });
      expect(selectTask).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.eval).not.toHaveBeenCalled();
      expect(memory.messages()).toHaveLength(2);
    });

  it('still reports a reused client_turn_id with a different message as a conflict', async () => {
    const saved = await saveSelectionTurn();
    const response = await post(selectionTurn({ message: 'Something else.', conversation_id: saved.conversation_id }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('AGENT_TURN_CONFLICT');
    expect(selectTask).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['AGENT_PROPOSAL_STALE', 409, stale()],
    ['NOT_FOUND', 404, new NotFoundError('Task not found')],
  ])('fails a new selection turn with %s before the stream opens and releases the lease', async (code, httpStatus, error) => {
    const saved = await saveSelectionTurn();
    selectTask.mockRejectedValue(error);
    const response = await post(selectionTurn({ client_turn_id: NEXT_TURN_ID, conversation_id: saved.conversation_id }), { stream: true });
    expect(response.status).toBe(httpStatus);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body.error.code).toBe(code);
    expect(selectTask).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(client.eval).not.toHaveBeenCalled();
    expect(memory.row(saved.conversation_id)).toMatchObject({ turn_count: 1, lease_token: null });
    expect(memory.messages()).toHaveLength(2);
  });

  it('leaves no conversation behind when the first selection turn is ineligible', async () => {
    selectTask.mockRejectedValue(stale());
    const response = await post(selectionTurn(), { stream: true });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(memory.rows()).toEqual([]);
  });

  it.each([['stateless', {}], ['a conversation turn without a client_turn_id', { conversation_id: null }]])(
    'checks the selection before anything else for %s requests', async (_label, extra) => {
      selectTask.mockRejectedValue(stale());
      const response = await post({ message: 'That one.', selected_task: selectedTask(), ...extra });
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('AGENT_PROPOSAL_STALE');
      expect(memory.calls).toHaveLength(0);
    });
});
