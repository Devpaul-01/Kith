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
jest.mock('../../../src/services/ledger.service', () => ({
  ...jest.requireActual('../../../src/services/ledger.service'),
  getOnBehalfContext: jest.fn(), createReviewedOnBehalfEntry: jest.fn(),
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
const ledger = require('../../../src/services/ledger.service');
const { BusinessRuleError } = require('../../../src/utils/errors');
const {
  CONTAINER_ID, PROXY_ID, OTHER_ID, adminContext, adminMember, onBehalfContext, onBehalfArguments, onBehalfParameters,
  onBehalfPlan, onBehalfResult, entryRow,
} = require('../../helpers/agent-on-behalf');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const actor = adminContext();
const path = `/v1/workspaces/${actor.workspace.id}/agent`;
const query = (data) => db.mockNextResponse({ data, error: null });
const currentMember = (role) => (role === 'admin' ? adminMember() : { ...require('../../helpers/agent-proposal').member(), role });
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: actor.userId } }, error: null });
  query({ id: actor.userId, deleted_at: null });
  query(currentMember(role));
  query({ id: actor.workspace.id, name: 'Family', base_currency: 'NGN' });
}
const completion = (args) => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
  tool_calls: [{ id: 'ob_call_1', type: 'function', function: { name: 'record_contribution_for_member', arguments: JSON.stringify(args) } }] } }] }),
{ headers: { 'Content-Type': 'application/json' } });
const auditActions = () => db.builder.upsert.mock.calls.map(([row]) => row.action);

describe.each([[false], [true]])('HTTP record_contribution_for_member (proxy=%s)', (proxy) => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  const selection = () => ({ container_id: CONTAINER_ID, contributor_id: proxy ? PROXY_ID : OTHER_ID });
  const input = () => ({ message: 'Record 2500 cash for them.', selected_ledger_on_behalf: selection() });
  const chat = (role = 'admin', data = input(), { propose = true } = {}) => {
    auth(role);
    if (data.selected_ledger_on_behalf) query(currentMember(role));
    if (propose) { query(currentMember(role)); query(null); }
    return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'on-behalf-route-test').send(data);
  };
  const control = (proposal, action, data = {}) => request(app).post(`${path}/proposals/${proposal.id}/${action}`)
    .set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'on-behalf-route-test').send(data);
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
    ledger.getOnBehalfContext.mockReset().mockImplementation(async () => onBehalfContext({ proxy }));
    ledger.createReviewedOnBehalfEntry.mockReset().mockImplementation(async ({ entryId }) => ({
      entry: { ...entryRow({ entryId, proxy }), private_metadata: 'PRIVATE_LEDGER_DATA' }, idempotent: false }));
    process.env.GEMINI_API_KEY = 'FAKE_ON_BEHALF_ROUTE_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion(onBehalfArguments()));
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('proposes, approves, then records only after the separate typed confirmation', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: 'record_contribution_for_member', tier: 4, parameters: onBehalfParameters({ proxy }),
      before: onBehalfContext({ proxy }), after: onBehalfPlan({ proxy }), secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    const wire = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wire.tools.find((tool) => tool.function.name === 'record_contribution_for_member');
    expect(Object.keys(definition.function.parameters.properties).sort()).toEqual(['amount', 'currency', 'note', 'payment_method']);
    expect(JSON.parse(wire.messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result',
      data: { selected_ledger_on_behalf: onBehalfContext({ proxy }) } });
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(['agent.action_proposed']);
    const token = await tokenOf(proposal);

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'awaiting_confirmation', confirmation_token: token });
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();

    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toEqual({ proposal_id: proposal.id, status: 'executed', result: onBehalfResult({ proxy, entryId: proposal.id }) });
    expect(JSON.stringify(confirmed.body)).not.toMatch(/PRIVATE_|idempotency_key|confirmation_token/);
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledTimes(1);
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledWith(expect.objectContaining({ entryId: proposal.id, data: proposal.parameters }));
    expect(auditActions()).toEqual(['agent.action_confirmed', 'agent.action_executed']);
    expect(db.builder.upsert.mock.calls[1][0]).toMatchObject({ target_type: 'ledger_entry', target_id: proposal.id });
  });

  it('never records on a wrong token or before approval', async () => {
    const proposal = (await chat()).body.data.proposal;
    db.reset();
    expect((await confirm(proposal, 'x'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    db.reset(); await approve(proposal);
    db.reset();
    expect((await confirm(proposal, 'y'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });

  it('denies a member selecting an on-behalf target before any read or model call', async () => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(input());
    expect(response.status).toBe(403);
    expect(ledger.getOnBehalfContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a body-supplied authority field', { force: true }], ['a body-supplied currency', { currency: 'USD' }],
  ])('rejects %s without a read or model call', async (_label, extra) => {
    auth();
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send({ ...input(), ...extra });
    expect(response.status).toBe(400);
    expect(ledger.getOnBehalfContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a selection with an extra field or a malformed contributor', async () => {
    for (const selected of [{ ...selection(), amount: '5' }, { container_id: CONTAINER_ID }, { ...selection(), contributor_id: 'nope' }]) {
      db.reset(); auth();
      const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
        .send({ message: 'x', selected_ledger_on_behalf: selected });
      expect(response.status).toBe(400);
    }
    expect(ledger.getOnBehalfContext).not.toHaveBeenCalled();
  });

  it('offers no tool when the member is no longer eligible', async () => {
    ledger.getOnBehalfContext.mockRejectedValue(new BusinessRuleError('The contributor must be an active member of this workspace'));
    const response = await chat('admin', input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a foreign-currency or malformed request from the model before any card', async () => {
    fetchSpy.mockImplementation(async () => completion(onBehalfArguments({ currency: 'USD' })));
    const response = await chat('admin', input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  });

  it('refuses to execute when the member changed between approval and confirmation', async () => {
    const proposal = (await chat()).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(proposal);
    ledger.getOnBehalfContext.mockImplementation(async () => onBehalfContext({ proxy, overrides: { contributor_display_name: 'Changed' } }));
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable result indeterminate and never repeats it', async () => {
    const proposal = (await chat()).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(proposal);
    ledger.createReviewedOnBehalfEntry.mockImplementation(async ({ entryId }) => ({ entry: entryRow({ entryId, proxy, overrides: { original_amount: 1, base_amount: 1 } }) }));
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    db.reset();
    const repeated = await confirm(proposal, token, { execute: false });
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled(); // reset cleared the first call; none added
  });

  it('publishes the persisted Tier 4 card over SSE without recording anything', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([chunk({ role: 'assistant', content: 'Preparing.' }),
      ...toolChunks('record_contribution_for_member', JSON.stringify(onBehalfArguments()))]));
    const response = await chat('admin', { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: 'record_contribution_for_member', tier: 4 });
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });
});
