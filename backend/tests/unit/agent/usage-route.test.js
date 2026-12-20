// Real HTTP, auth, membership and usage service against the real Lua scripts (ioredis-mock).
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const RedisMock = require('ioredis-mock');
  const client = new RedisMock();
  client.status = 'ready';
  // ioredis-mock exposes missing HMGET fields as userdata; real Redis returns false.
  const evaluate = client.eval.bind(client);
  client.eval = (script, ...args) => evaluate(`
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
  ` + script, ...args);
  // A claimed last-seen debounce would add a database write; the budget scripts are what is under test.
  client.set = jest.fn().mockResolvedValue(null);
  return { getRedis: () => client };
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
const membership = require('../../../src/services/membership-cache.service');
const { getRedis } = require('../../../src/config/redis');
const { createWorkspaceBudget } = require('../../../src/agent/services/budget.service');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const BOLA_ID = '55555555-5555-4555-8555-555555555555';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const PATH = `/v1/workspaces/${WORKSPACE_ID}/agent/usage`;

function as({ role = 'member', memberId = MEMBER_ID, names = [] } = {}) {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  db.mockResponses(
    { data: { id: USER_ID, deleted_at: null }, error: null },
    { data: { id: memberId, role, workspace_id: WORKSPACE_ID, is_active: true, display_name: 'Adaeze' }, error: null },
    { data: { id: WORKSPACE_ID, name: 'Family', base_currency: 'NGN' }, error: null },
    { data: names, error: null },
  );
  return request(app).get(PATH).set('Authorization', 'Bearer TEST_TOKEN');
}

async function spend(memberId, tokens) {
  const budget = createWorkspaceBudget({
    context: { userId: `user-${memberId}`, member: { id: memberId, workspaceId: WORKSPACE_ID, role: 'member', isActive: true }, workspace: { id: WORKSPACE_ID } },
    limit: 1000, period: 'day', memberShare: 0.5, redisFactory: getRedis,
  });
  return budget.reserve({ tokens });
}

beforeEach(async () => {
  db.reset();
  membership.getCachedMembership.mockReset().mockResolvedValue(null);
  process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000';
  process.env.AGENT_MEMBER_SHARE = '0.5';
  await getRedis().flushall();
});
afterAll(() => {
  delete process.env.AGENT_WORKSPACE_TOKEN_LIMIT;
  delete process.env.AGENT_MEMBER_SHARE;
});

describe('GET /agent/usage', () => {
  it('shows a member the workspace total and their own share as percentages, when it resets and nothing else', async () => {
    await spend(MEMBER_ID, 250);
    await spend(BOLA_ID, 100);
    const res = await as();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      available: true,
      resets_at: expect.stringMatching(/T00:00:00\.000Z$/),
      workspace: { used_pct: 35 },
      you: { used_pct: 50, share_pct: 50 },
    });
    expect(JSON.stringify(res.body)).not.toContain(BOLA_ID);
  });

  it('never gives a member the per-member list, whatever they ask for', async () => {
    await spend(BOLA_ID, 100);
    const res = await as({ names: [{ id: BOLA_ID, display_name: 'Bola' }] }).query({ members: 'true', everyone: 'true' });
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('members');
    expect(JSON.stringify(res.body)).not.toContain('Bola');
  });

  it('shows an admin each member\'s use, busiest first, with names read inside this workspace', async () => {
    await spend(MEMBER_ID, 100);
    await spend(BOLA_ID, 300);
    const res = await as({ role: 'admin', names: [{ id: MEMBER_ID, display_name: 'Adaeze' }, { id: BOLA_ID, display_name: 'Bola' }] });
    expect(res.status).toBe(200);
    expect(res.body.data.members).toEqual([
      { member_id: BOLA_ID, display_name: 'Bola', used_pct: 30, share_used_pct: 60 },
      { member_id: MEMBER_ID, display_name: 'Adaeze', used_pct: 10, share_used_pct: 20 },
    ]);
    // Names are read only inside this workspace, and only for the members with counters.
    const calls = db.getCalls();
    const lookupAt = calls.map((call, index) => (call.method === 'in' && call.args[0] === 'id' ? index : -1)).filter((index) => index >= 0).at(-1);
    expect(calls[lookupAt].args[1].sort()).toEqual([MEMBER_ID, BOLA_ID].sort());
    expect(calls.slice(lookupAt - 4, lookupAt + 1)).toEqual(expect.arrayContaining([{ method: 'eq', args: ['workspace_id', WORKSPACE_ID] }]));
  });

  it('skips a counter whose member is not in this workspace', async () => {
    await spend(BOLA_ID, 300);
    const res = await as({ role: 'admin', names: [] });
    expect(res.body.data.members).toEqual([]);
  });

  it('reports an empty window as zero', async () => {
    const res = await as({ role: 'admin' });
    expect(res.body.data).toMatchObject({ available: true, workspace: { used_pct: 0 }, you: { used_pct: 0, share_pct: 50 }, members: [] });
  });

  it('caps a figure at 100 and uses the stored allowance after the setting is lowered', async () => {
    await spend(MEMBER_ID, 500);
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '400';
    const res = await as();
    expect(res.body.data.workspace.used_pct).toBe(100);
    expect(res.body.data.you.used_pct).toBe(100);
  });

  it('says metering is unavailable instead of showing zero when Redis is down', async () => {
    const redis = getRedis();
    redis.status = 'end';
    try {
      const res = await as();
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ available: false });
    } finally { redis.status = 'ready'; }
  });

  it('requires an authenticated active member', async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
    db.reset();
    db.client.auth.getUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
    db.mockResponses({ data: { id: USER_ID, deleted_at: null }, error: null }, { data: null, error: null });
    const outsider = await request(app).get(PATH).set('Authorization', 'Bearer TEST_TOKEN');
    expect([403, 404]).toContain(outsider.status);
  });
});
