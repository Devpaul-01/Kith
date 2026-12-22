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
  getCorrectionContext: jest.fn(), addReviewedCorrection: jest.fn(),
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
const { OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, CORRECTION_ID, adminContext, adminMember, correctionContext, correctionArguments,
  correctionParameters, correctionAfter, correctionResult, correctionRow,
} = require('../../helpers/agent-ledger-correction');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const path = `/v1/workspaces/${adminContext().workspace.id}/agent`;
const selected = () => ({ container_id: CONTAINER_ID, entry_id: ENTRY_ID });
const input = () => ({ message: 'Add a correction of 1500 to this contribution.', selected_ledger_correction: selected() });
const completion = (args = correctionArguments()) => new Response(JSON.stringify({ choices: [{
  index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: [{ id: 'correction_call_1', type: 'function', function: { name: 'add_correction', arguments: JSON.stringify(args) } }] },
}] }), { headers: { 'Content-Type': 'application/json' } });
const query = (data) => db.mockNextResponse({ data, error: null });
const currentMember = (role = 'admin') => adminMember({ role });
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: adminContext().userId } }, error: null });
  query({ id: adminContext().userId, deleted_at: null });
  query(currentMember(role));
  query({ id: adminContext().workspace.id, name: 'Family', base_currency: 'NGN' });
}
function chat(data = input(), { role = 'admin', propose = true } = {}) {
  auth(role);
  if (data.selected_ledger_correction) query(currentMember(role));
  if (propose) { query(currentMember(role)); query(null); }
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-correction-route-test').send(data);
}
function sendControl(proposal, action, data = {}) {
  return request(app).post(`${path}/proposals/${proposal.id}/${action}`)
    .set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'ledger-correction-route-test').send(data);
}
function approve(proposal, { role = 'admin', revalidate = true } = {}) {
  auth(role); query(currentMember(role));
  if (revalidate) { query(null); query(currentMember(role)); }
  return sendControl(proposal, 'approve');
}
function confirm(proposal, token, { role = 'admin', execute = true } = {}) {
  auth(role); query(currentMember(role));
  if (execute) { query(null); query(currentMember(role)); query(null); }
  return sendControl(proposal, 'confirm', { confirmation: 'confirm', confirmation_token: token });
}
const auditActions = () => db.builder.upsert.mock.calls.map(([row]) => row.action);
const wire = (fetchSpy) => JSON.parse(fetchSpy.mock.calls[0][1].body);

describe('HTTP add_correction', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    ledger.getCorrectionContext.mockReset().mockResolvedValue(correctionContext());
    ledger.addReviewedCorrection.mockReset().mockImplementation(async ({ idempotencyKey }) => ({
      entry: { ...correctionRow({ idempotency_key: idempotencyKey }), private_metadata: 'PRIVATE_LEDGER_DATA' }, idempotent: false,
    }));
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_CORRECTION_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('proposes, approves, then records only after the separate typed confirmation', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: 'add_correction', tier: 4, parameters: correctionParameters(),
      before: correctionContext(), after: correctionAfter(), secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    const request1 = wire(fetchSpy);
    const definition = request1.tools.find((tool) => tool.function.name === 'add_correction');
    expect(Object.keys(definition.function.parameters.properties).sort()).toEqual(['amount', 'note']);
    expect(JSON.parse(request1.messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_correction: correctionContext() },
    });
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(['agent.action_proposed']);
    const token = JSON.parse(await redis.get((await redis.keys('kith:agent-proposal:*')).find((key) => key.endsWith(`:${proposal.id}`))))
      .secondaryConfirmation.token;

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'awaiting_confirmation', confirmation_token: token });
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();

    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toEqual({ proposal_id: proposal.id, status: 'executed', result: correctionResult() });
    expect(JSON.stringify(confirmed.body)).not.toMatch(/PRIVATE_|idempotency_key|confirmation_token/);
    expect(ledger.addReviewedCorrection).toHaveBeenCalledTimes(1);
    expect(ledger.addReviewedCorrection).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: adminContext().workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
      data: { amount: '1500.00', note: correctionArguments().note }, actorMemberId: adminContext().member.id,
      idempotencyKey: `agent:${proposal.id}`,
      reviewedCorrection: { userId: adminContext().userId, isAdmin: true, expected: correctionContext() },
    }));
    expect(auditActions()).toEqual(['agent.action_confirmed', 'agent.action_executed']);
    expect(db.builder.upsert.mock.calls[1][0]).toMatchObject({ target_type: 'ledger_entry', target_id: CORRECTION_ID });
  });

  it('never executes on a wrong confirmation token or without approval', async () => {
    const response = await chat();
    const proposal = response.body.data.proposal;
    db.reset();
    const early = await confirm(proposal, 'x'.repeat(43), { execute: false });
    expect(early.status).toBeGreaterThanOrEqual(400);
    db.reset();
    await approve(proposal);
    db.reset();
    const wrong = await confirm(proposal, 'y'.repeat(43), { execute: false });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });

  it('denies a member selecting a correction target before any ledger read or model call', async () => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(input());
    expect(response.status).toBe(403);
    expect(ledger.getCorrectionContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a body-supplied currency or authority field', { ...input(), currency: 'USD' }],
    ['a malformed selection', { message: 'x', selected_ledger_correction: { container_id: CONTAINER_ID } }],
    ['an extra selection field', { message: 'x', selected_ledger_correction: { ...selected(), amount: '1.00' } }],
  ])('rejects %s without a ledger read or model call', async (_label, data) => {
    auth();
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(data);
    expect(response.status).toBe(400);
    expect(ledger.getCorrectionContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers no correction tool when the selected contribution is no longer eligible', async () => {
    ledger.getCorrectionContext.mockRejectedValue(new BusinessRuleError('Only confirmed, non-crypto base-currency contributions can be corrected'));
    const response = await chat(input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });

  it('refuses to execute when the source changed between approval and confirmation', async () => {
    const response = await chat();
    const proposal = response.body.data.proposal;
    const token = JSON.parse(await redis.get((await redis.keys('kith:agent-proposal:*')).find((key) => key.endsWith(`:${proposal.id}`))))
      .secondaryConfirmation.token;
    db.reset();
    await approve(proposal);
    ledger.getCorrectionContext.mockResolvedValue(correctionContext({ contributor_display_name: 'Changed' }));
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable executed result indeterminate and never repeats it', async () => {
    const response = await chat();
    const proposal = response.body.data.proposal;
    const token = JSON.parse(await redis.get((await redis.keys('kith:agent-proposal:*')).find((key) => key.endsWith(`:${proposal.id}`))))
      .secondaryConfirmation.token;
    db.reset();
    await approve(proposal);
    ledger.addReviewedCorrection.mockImplementation(async ({ idempotencyKey }) => ({
      entry: correctionRow({ idempotency_key: idempotencyKey, original_amount: 99, base_amount: 99 }),
    }));
    db.reset();
    const confirmed = await confirm(proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.addReviewedCorrection).toHaveBeenCalledTimes(1);
    db.reset();
    const repeated = await confirm(proposal, token, { execute: false });
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });

  it('publishes the persisted Tier 4 card over SSE without recording anything', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'Preparing the correction.' }),
      ...toolChunks('add_correction', JSON.stringify(correctionArguments())),
    ]));
    const response = await chat({ ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    const events = parseEvents(response.text);
    expect(events.at(-1).data.data.proposal).toMatchObject({ tool: 'add_correction', tier: 4, before: correctionContext() });
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });
});
