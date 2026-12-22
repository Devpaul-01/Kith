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
  getInviteRevocationContext: jest.fn(), revokeReviewedInvite: jest.fn(),
}));
jest.mock('../../../src/services/group.service', () => ({
  ...jest.requireActual('../../../src/services/group.service'),
  getGroupContext: jest.fn(), deleteReviewedGroup: jest.fn(),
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
const inviteService = require('../../../src/services/invite.service');
const groupService = require('../../../src/services/group.service');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { member } = require('../../helpers/agent-proposal');
const {
  INVITE_ID, GROUP_ID, adminContext, adminMember, groupContext, groupRow, inviteContext, inviteRow, invitePlan, groupDeletionPlan,
} = require('../../helpers/agent-invite-group-t4');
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
const completion = (name) => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls',
  message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_t4', type: 'function', function: { name, arguments: '{}' } }] } }] }),
{ headers: { 'Content-Type': 'application/json' } });
const auditActions = () => db.builder.upsert.mock.calls.map(([row]) => row.action);

const SPECS = [
  { tool: 'revoke_invite', field: 'selected_invite', selection: { invite_id: INVITE_ID }, read: inviteService.getInviteRevocationContext,
    apply: inviteService.revokeReviewedInvite, ctx: () => inviteContext(), plan: () => invitePlan(), params: { invite_id: INVITE_ID },
    applyOk: () => ({ invite: inviteRow() }), staleCtx: () => inviteContext({ status: 'expired' }), targetType: 'invite_link', targetId: INVITE_ID,
    badApply: () => ({ invite: inviteRow({ created_by: GROUP_ID }) }) },
  { tool: 'delete_group', field: 'selected_group_deletion', selection: { group_id: GROUP_ID }, read: groupService.getGroupContext,
    apply: groupService.deleteReviewedGroup, ctx: () => groupContext(), plan: () => groupDeletionPlan(), params: { group_id: GROUP_ID },
    applyOk: () => ({ group: groupRow() }), staleCtx: () => groupContext({ member_count: 9 }), targetType: 'group', targetId: GROUP_ID,
    badApply: () => ({ group: groupRow({ name: 'Wrong' }) }) },
];

describe.each(SPECS)('HTTP $tool', (spec) => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  const input = () => ({ message: 'Please do that.', [spec.field]: spec.selection });
  const chat = (role = 'admin', data = input(), { propose = true } = {}) => {
    auth(role);
    if (data[spec.field]) query(currentMember(role));
    if (propose) { query(currentMember(role)); query(null); }
    return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'invite-group-route-test').send(data);
  };
  const control = (proposal, action, data = {}) => request(app).post(`${path}/proposals/${proposal.id}/${action}`)
    .set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'invite-group-route-test').send(data);
  const approve = (proposal) => { auth(); query(currentMember('admin')); query(null); query(currentMember('admin')); return control(proposal, 'approve'); };
  const confirm = (proposal, token, { execute = true } = {}) => {
    auth(); query(currentMember('admin'));
    if (execute) { query(null); query(currentMember('admin')); query(null); }
    return control(proposal, 'confirm', { confirmation: 'confirm', confirmation_token: token });
  };
  const tokenOf = async (proposal) => JSON.parse(await redis.get((await redis.keys('kith:agent-proposal:*'))
    .find((key) => key.endsWith(`:${proposal.id}`)))).secondaryConfirmation.token;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    for (const fn of [spec.read, spec.apply]) fn.mockReset();
    spec.read.mockImplementation(async () => spec.ctx());
    spec.apply.mockImplementation(async () => spec.applyOk());
    process.env.GEMINI_API_KEY = 'FAKE_T4_ROUTE_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion(spec.tool));
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('proposes, approves, then acts only after the separate typed confirmation', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: spec.tool, tier: 4, parameters: spec.params, before: spec.ctx(), after: spec.plan(),
      secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    const wire = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wire.tools.find((tool) => tool.function.name === spec.tool);
    expect(definition.function.parameters.properties ?? {}).toEqual({});
    expect(JSON.stringify(wire)).not.toMatch(/invite_url|"token"/);
    expect(spec.apply).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(['agent.action_proposed']);
    const token = await tokenOf(proposal);

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'awaiting_confirmation', confirmation_token: token });
    expect(spec.apply).not.toHaveBeenCalled();

    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toEqual({ proposal_id: proposal.id, status: 'executed', result: spec.plan() });
    expect(JSON.stringify(confirmed.body)).not.toMatch(/invite_url|"token"|confirmation_token/);
    expect(spec.apply).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['agent.action_confirmed', 'agent.action_executed']);
    expect(db.builder.upsert.mock.calls[1][0]).toMatchObject({ target_type: spec.targetType, target_id: spec.targetId });
  });

  it('never acts on a wrong token or before approval', async () => {
    const proposal = (await chat()).body.data.proposal;
    db.reset();
    expect((await confirm(proposal, 'x'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    db.reset(); await approve(proposal);
    db.reset();
    expect((await confirm(proposal, 'y'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('denies a member selecting the target before any read or model call', async () => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(input());
    expect(response.status).toBe(403);
    expect(spec.read).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([['a body-supplied force flag', { force: true }], ['an extra selection field', null]])('rejects %s without a read or model call', async (_label, extra) => {
    auth();
    const data = extra ? { ...input(), ...extra } : { message: 'x', [spec.field]: { ...spec.selection, token: 'x' } };
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(data);
    expect(response.status).toBe(400);
    expect(spec.read).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers no tool when the target is no longer eligible', async () => {
    spec.read.mockRejectedValue(new BusinessRuleError('No longer eligible'));
    const response = await chat('admin', input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to execute when the target changed between approval and confirmation', async () => {
    const proposal = (await chat()).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(proposal);
    spec.read.mockImplementation(async () => spec.staleCtx());
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable result indeterminate and never repeats it', async () => {
    const proposal = (await chat()).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(proposal);
    spec.apply.mockImplementation(async () => spec.badApply());
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    db.reset();
    const repeated = await confirm(proposal, token, { execute: false });
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(spec.apply).not.toHaveBeenCalled(); // reset cleared the first call; none added
  });

  it('publishes the persisted Tier 4 card over SSE without acting', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([chunk({ role: 'assistant', content: 'Preparing.' }), ...toolChunks(spec.tool, '{}')]));
    const response = await chat('admin', { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: spec.tool, tier: 4 });
    expect(spec.apply).not.toHaveBeenCalled();
  });
});
