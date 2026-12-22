// Actual HTTP/SSE, authentication, proposal storage and audit composition.
// Native resolution eligibility/RPC verification has separate service coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const Redis = require('ioredis-mock');
  const redis = new Redis();
  const client = {
    status: 'ready', get: (...args) => redis.get(...args),
    set: (key, ...args) => key.startsWith('kith:agent-proposal:') ? redis.set(key, ...args) : Promise.resolve(null),
    eval: (script, ...args) => redis.eval(`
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
    ` + script, ...args),
  };
  return { getRedis: () => client, __redis: redis };
});
jest.mock('../../../src/services/invite.service', () => ({
  ...jest.requireActual('../../../src/services/invite.service'),
  getInviteCreationContext: jest.fn(), createReviewedInvite: jest.fn(),
}));
jest.mock('../../../src/services/membership-cache.service', () => ({
  getCachedMembership: jest.fn(), setCachedMembership: jest.fn(), invalidateMembership: jest.fn(), invalidateWorkspace: jest.fn(),
}));
jest.mock('../../../src/services/dashboard-cache.service', () => ({ invalidateDashboard: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn().mockResolvedValue() }));
jest.mock('../../../src/queues', () => ({ getQueue: jest.fn(), getAllQueues: jest.fn(() => []) }));
jest.mock('../../../src/config/firebase', () => require('../../mocks/firebase.mock'));
jest.mock('../../../src/config/resend', () => require('../../mocks/resend.mock'));

const request = require('supertest');
const app = require('../../../src/app');
const db = require('../../../src/config/supabase').__mockInstance;
const { __redis: redis } = require('../../../src/config/redis');
const membershipCache = require('../../../src/services/membership-cache.service');
const invites = require('../../../src/services/invite.service');
const { member } = require('../../helpers/agent-proposal');
const { adminContext, adminMember, createdInviteRow, inviteCreationContext, inviteCreationPlan } = require('../../helpers/agent-invite-group-t4');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const actor = adminContext();
const path = `/v1/workspaces/${actor.workspace.id}/agent`;
const SECRET = 'SECRET_INVITE_TOKEN_route_9f2c';
const URL_ = `https://app.kith.test/invite/${SECRET}`;
const query = (data) => db.mockNextResponse({ data, error: null });
const currentMember = (role) => (role === 'admin' ? adminMember() : { ...member(), role });
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: actor.userId } }, error: null });
  query({ id: actor.userId, deleted_at: null });
  query(currentMember(role));
  query({ id: actor.workspace.id, name: 'Family', base_currency: 'NGN' });
}
const completion = () => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
  tool_calls: [{ id: 'invite_call_1', type: 'function', function: { name: 'create_invite', arguments: '{}' } }] } }] }),
{ headers: { 'Content-Type': 'application/json' } });
const input = () => ({ message: 'Create an invite link.', selected_invite_creation: {} });
const redisDump = async () => (await Promise.all((await redis.keys('*')).map(async (key) => `${key}=${await redis.get(key).catch(() => '')}`))).join('\n');

describe('HTTP create_invite', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  const chat = (role = 'admin', data = input()) => {
    auth(role);
    if (data.selected_invite_creation) query(currentMember(role));
    query(currentMember(role)); query(null);
    return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'invite-create-route-test').send(data);
  };
  const approve = (proposal, { execute = true } = {}) => {
    auth(); query(currentMember('admin'));
    if (execute) { query(null); query(currentMember('admin')); query(null); }
    return request(app).post(`${path}/proposals/${proposal.id}/approve`).set('Authorization', 'Bearer TEST_TOKEN')
      .set('User-Agent', 'invite-create-route-test').send({});
  };
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    invites.getInviteCreationContext.mockReset().mockResolvedValue(inviteCreationContext());
    invites.createReviewedInvite.mockReset().mockImplementation(async ({ inviteId }) => ({
      invite: createdInviteRow({ id: inviteId }), idempotent: false, token: SECRET, invite_url: URL_ }));
    process.env.GEMINI_API_KEY = 'FAKE_INVITE_ROUTE_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('proposes a Tier 3 card, then delivers the link only in the first approval response', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: 'create_invite', tier: 3, parameters: {}, before: inviteCreationContext(), after: inviteCreationPlan() });
    const wire = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(wire.tools.find((tool) => tool.function.name === 'create_invite').function.parameters.properties ?? {}).toEqual({});
    expect(invites.createReviewedInvite).not.toHaveBeenCalled();

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.headers['cache-control']).toMatch(/no-store/);
    expect(approved.body.data).toMatchObject({ proposal_id: proposal.id, status: 'executed',
      one_time: { invite_url: URL_, shown_once: true }, result: { ...inviteCreationPlan(), invite_id: proposal.id } });
    expect(JSON.stringify(approved.body.data.result)).not.toContain(SECRET);
    expect(invites.createReviewedInvite).toHaveBeenCalledTimes(1);

    // Nothing durable carries it, and a repeat or status read never re-delivers it.
    const dump = await redisDump();
    expect(dump).toContain(proposal.id);
    expect(dump).not.toContain(SECRET);
    expect(JSON.stringify(db.builder.upsert.mock.calls)).not.toContain(SECRET);
    db.reset();
    const repeated = await approve(proposal, { execute: false });
    expect(repeated.status).toBe(200);
    expect(JSON.stringify(repeated.body)).not.toContain(SECRET);
    expect(repeated.body.data).not.toHaveProperty('one_time');
  });

  it('does not put the link into the next model turn', async () => {
    const proposal = (await chat()).body.data.proposal;
    db.reset();
    await approve(proposal);
    db.reset();
    fetchSpy.mockReset().mockImplementation(async () => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop',
      message: { role: 'assistant', content: 'Your invite was created.' } }] }), { headers: { 'Content-Type': 'application/json' } }));
    auth(); query(currentMember('admin')); query(null);
    const next = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
      .send({ message: 'What happened to my invite?', conversation_id: proposal.conversation_id ?? null });
    expect(next.status).toBeLessThan(500);
    for (const [, init] of fetchSpy.mock.calls) expect(String(init?.body ?? '')).not.toContain(SECRET);
  });

  it('denies a member selecting invite creation before any read or model call', async () => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(input());
    expect(response.status).toBe(403);
    expect(invites.getInviteCreationContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([['body authority', { ...input(), validity_days: 30 }], ['extra selection field', { message: 'x', selected_invite_creation: { days: 30 } }]])(
    'rejects %s without a read or model call', async (_label, data) => {
      auth();
      const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(data);
      expect(response.status).toBe(400);
      expect(invites.getInviteCreationContext).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

  it('never executes a stale card and never exposes a link', async () => {
    const proposal = (await chat()).body.data.proposal;
    invites.getInviteCreationContext.mockImplementation(async () => inviteCreationContext({ actor_member_id: '00000000-0000-4000-8000-000000000001' }));
    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(409);
    expect(approved.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(JSON.stringify(approved.body)).not.toContain(SECRET);
    expect(invites.createReviewedInvite).not.toHaveBeenCalled();
  });

  it('publishes the persisted card over SSE without creating anything', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([chunk({ role: 'assistant', content: 'Preparing.' }), ...toolChunks('create_invite', '{}')]));
    const response = await chat('admin', { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: 'create_invite', tier: 3 });
    expect(invites.createReviewedInvite).not.toHaveBeenCalled();
    expect(response.text).not.toContain(SECRET);
  });
});
