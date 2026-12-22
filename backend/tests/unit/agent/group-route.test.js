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
jest.mock('../../../src/services/group.service', () => ({
  ...jest.requireActual('../../../src/services/group.service'),
  getGroupCreationContext: jest.fn(), createReviewedGroup: jest.fn(), getGroupContext: jest.fn(), updateReviewedGroup: jest.fn(), getGroupMembersContext: jest.fn(), addReviewedGroupMembers: jest.fn(),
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
const groups = require('../../../src/services/group.service');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { member } = require('../../helpers/agent-proposal');
const {
  GROUP_ID, M1, M2, NEW_AT, adminContext, adminMember, creationContext, groupContext, membersContext, creationParameters,
  creationPlan, creationResult, updateParameters, updatePlan, updateResult, membersParameters, membersPlan, membersResult,
} = require('../../helpers/agent-group');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const actor = adminContext();
const path = `/v1/workspaces/${actor.workspace.id}/agent`;
const query = (data) => db.mockNextResponse({ data, error: null });
const currentMember = (role) => (role === 'admin' ? adminMember() : { ...member(), role });
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: actor.userId } }, error: null });
  query({ id: actor.userId, deleted_at: null });
  query(currentMember(role));
  query({ id: actor.workspace.id, name: 'Family', base_currency: 'NGN' });
}
const completion = (name, args) => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls',
  message: { role: 'assistant', content: null, tool_calls: [{ id: 'group_call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }),
{ headers: { 'Content-Type': 'application/json' } });

const CASES = [
  { tool: 'create_group', field: 'selected_group_creation', selection: { member_ids: [M1, M2] }, args: { name: 'Cousins', description: 'Cousins in Lagos' },
    ctx: () => creationContext(), getCtx: groups.getGroupCreationContext, apply: groups.createReviewedGroup,
    parameters: () => creationParameters(), plan: () => creationPlan(), result: (id) => creationResult(id) },
  { tool: 'update_group', field: 'selected_group', selection: { group_id: GROUP_ID }, args: { name: 'Elders Council' },
    ctx: () => groupContext(), getCtx: groups.getGroupContext, apply: groups.updateReviewedGroup,
    parameters: () => updateParameters(), plan: () => updatePlan(), result: () => updateResult() },
  { tool: 'add_group_members', field: 'selected_group_members', selection: { group_id: GROUP_ID, member_ids: [M1, M2] }, args: {},
    ctx: () => membersContext({ already: [M2] }), getCtx: groups.getGroupMembersContext, apply: groups.addReviewedGroupMembers,
    parameters: () => membersParameters(), plan: () => membersPlan({ already: 1 }), result: () => membersResult({ added: 1 }) },
];

describe.each(CASES)('HTTP $tool', (spec) => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  const input = () => ({ message: 'Please do that.', [spec.field]: spec.selection });
  const chat = (role = 'admin', data = input(), { propose = true } = {}) => {
    auth(role);
    if (data[spec.field]) query(currentMember(role));
    if (propose) { query(currentMember(role)); query(null); }
    return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'group-route-test').send(data);
  };
  const approve = (proposal, { execute = true } = {}) => {
    auth(); query(currentMember('admin'));
    if (execute) { query(null); query(currentMember('admin')); query(null); }
    return request(app).post(`${path}/proposals/${proposal.id}/approve`).set('Authorization', 'Bearer TEST_TOKEN')
      .set('User-Agent', 'group-route-test').send({});
  };
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    for (const fn of Object.values(groups)) if (jest.isMockFunction(fn)) fn.mockReset();
    spec.getCtx.mockImplementation(async () => spec.ctx());
    process.env.GEMINI_API_KEY = 'FAKE_GROUP_ROUTE_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion(spec.tool, spec.args));
    spec.apply.mockImplementation(async (input) => {
      if (spec.tool === 'create_group') {
        return { group: { id: input.groupId, workspace_id: actor.workspace.id, name: 'Cousins', description: 'Cousins in Lagos',
          created_by: actor.member.id, created_at: NEW_AT, updated_at: NEW_AT, private_note: 'PRIVATE_GROUP_DATA' }, member_ids: [M1, M2] };
      }
      if (spec.tool === 'update_group') {
        return { group: { id: GROUP_ID, workspace_id: actor.workspace.id, name: 'Elders Council', description: 'Senior family members',
          created_by: actor.member.id, created_at: NEW_AT, updated_at: NEW_AT, private_note: 'PRIVATE_GROUP_DATA' } };
      }
      return membersResult({ added: 1 }); // strict result: any extra key would be rejected
    });
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('proposes a Tier 3 card from the explicit selection and changes nothing', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: spec.tool, tier: 3, parameters: spec.parameters(), before: spec.ctx(), after: spec.plan() });
    expect(proposal).not.toHaveProperty('secondary_confirmation');
    const wire = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wire.tools.find((tool) => tool.function.name === spec.tool);
    expect(Object.keys(definition.function.parameters.properties ?? {})).not.toContain('member_ids');
    expect(JSON.parse(wire.messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result' });
    expect(spec.apply).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('executes once on approval, returns a verified result and repeats idempotently', async () => {
    const proposal = (await chat()).body.data.proposal;
    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ proposal_id: proposal.id, status: 'executed', result: spec.result(proposal.id) });
    expect(JSON.stringify(approved.body)).not.toContain('PRIVATE_GROUP_DATA');
    expect(spec.apply).toHaveBeenCalledTimes(1);
    db.reset();
    const repeated = await approve(proposal, { execute: false });
    expect(repeated.body).toEqual(approved.body);
    expect(spec.apply).not.toHaveBeenCalled(); // db.reset() cleared the first call; a repeat adds none
  });

  it('refuses to execute a stale card', async () => {
    const proposal = (await chat()).body.data.proposal;
    spec.getCtx.mockRejectedValue(new BusinessRuleError('One or more selected members are not valid members of this workspace'));
    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(409);
    expect(approved.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable result indeterminate and never repeats it', async () => {
    const proposal = (await chat()).body.data.proposal;
    spec.apply.mockImplementation(async () => ({ group: { id: '00000000-0000-4000-8000-000000000000' }, group_id: 'x' }));
    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBeGreaterThanOrEqual(400);
    expect(approved.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(spec.apply).toHaveBeenCalledTimes(1);
  });

  it('denies a member selecting a group target before any group read or model call', async () => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(input());
    expect(response.status).toBe(403);
    expect(spec.getCtx).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects unknown selection fields and body authority without a group read or model call', async () => {
    auth();
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
      .send({ message: 'x', [spec.field]: { ...spec.selection, workspace_id: 'x' } });
    expect(response.status).toBe(400);
    expect(spec.getCtx).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('publishes the persisted card over SSE without executing', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([chunk({ role: 'assistant', content: 'Preparing.' }),
      ...toolChunks(spec.tool, JSON.stringify(spec.args))]));
    const response = await chat('admin', { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: spec.tool, tier: 3 });
    expect(spec.apply).not.toHaveBeenCalled();
  });
});

it('rejects invalid member sets in a group selection before any read', async () => {
  auth();
  const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .send({ message: 'x', selected_group_creation: { member_ids: [M1, M1] } });
  expect(response.status).toBe(400);
  expect(groups.getGroupCreationContext).not.toHaveBeenCalled();
});
