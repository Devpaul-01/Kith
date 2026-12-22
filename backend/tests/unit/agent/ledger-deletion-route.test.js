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
  getDeletionContext: jest.fn(), deleteReviewedEntry: jest.fn(),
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
const { member } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, adminMember, actorFor, storedProofs, deletionContext, deletionPlan, entryRow,
} = require('../../helpers/agent-ledger-deletion');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const path = `/v1/workspaces/${actorFor('member').workspace.id}/agent`;
const selected = () => ({ container_id: CONTAINER_ID, entry_id: ENTRY_ID });
const input = () => ({ message: 'Delete this pending contribution.', selected_ledger_deletion: selected() });
const completion = () => new Response(JSON.stringify({ choices: [{
  index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: [{ id: 'deletion_call_1', type: 'function', function: { name: 'delete_ledger_entry', arguments: '{}' } }] },
}] }), { headers: { 'Content-Type': 'application/json' } });
const query = (data) => db.mockNextResponse({ data, error: null });
const currentMember = (role) => (role === 'admin' ? adminMember() : { ...member(), role });
function auth(role) {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: actorFor(role).userId } }, error: null });
  query({ id: actorFor(role).userId, deleted_at: null });
  query(currentMember(role));
  query({ id: actorFor(role).workspace.id, name: 'Family', base_currency: 'NGN' });
}
function chat(role, data = input(), { propose = true } = {}) {
  auth(role);
  if (data.selected_ledger_deletion) query(currentMember(role));
  if (propose) { query(currentMember(role)); query(null); }
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-deletion-route-test').send(data);
}
function sendControl(proposal, action, data = {}) {
  return request(app).post(`${path}/proposals/${proposal.id}/${action}`)
    .set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'ledger-deletion-route-test').send(data);
}
function approve(role, proposal) { auth(role); query(currentMember(role)); query(null); query(currentMember(role)); return sendControl(proposal, 'approve'); }
function confirm(role, proposal, token, { execute = true } = {}) {
  auth(role); query(currentMember(role));
  if (execute) { query(null); query(currentMember(role)); query(null); }
  return sendControl(proposal, 'confirm', { confirmation: 'confirm', confirmation_token: token });
}
const auditActions = () => db.builder.upsert.mock.calls.map(([row]) => row.action);
const tokenOf = async (proposal) => JSON.parse(await redis.get((await redis.keys('kith:agent-proposal:*'))
  .find((key) => key.endsWith(`:${proposal.id}`)))).secondaryConfirmation.token;

describe('HTTP delete_ledger_entry', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  let raw = [];
  let role = 'member';
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    raw = []; role = 'member';
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    ledger.getDeletionContext.mockReset().mockImplementation(async () => deletionContext({ role, raw }));
    ledger.deleteReviewedEntry.mockReset().mockImplementation(async () => ({
      entry: { ...entryRow({ raw: storedProofs(raw.length), role }), private_metadata: 'PRIVATE_LEDGER_DATA' },
    }));
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_DELETION_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it.each([
    ['member', 0], ['member', 2], ['admin', 0], ['admin', 1],
  ])('proposes, approves, then deletes only after typed confirmation (%s, %i proofs)', async (asRole, proofCount) => {
    role = asRole; raw = storedProofs(proofCount);
    const response = await chat(role);
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: 'delete_ledger_entry', tier: 4, parameters: selected(),
      before: deletionContext({ role, raw }), after: deletionPlan({ raw, role }),
      secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    const wireBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wireBody.tools.find((tool) => tool.function.name === 'delete_ledger_entry');
    expect(definition.function.parameters.properties ?? {}).toEqual({});
    expect(JSON.stringify(wireBody)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.parse(wireBody.messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_deletion: deletionContext({ role, raw }) },
    });
    expect(JSON.stringify(response.body)).not.toContain('PRIVATE_PROOF_PATH');
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
    const token = await tokenOf(proposal);

    db.reset();
    const approved = await approve(role, proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'awaiting_confirmation', confirmation_token: token });
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();

    db.reset();
    const confirmed = await confirm(role, proposal, token);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toEqual({ proposal_id: proposal.id, status: 'executed', result: deletionPlan({ raw, role }) });
    expect(JSON.stringify(confirmed.body)).not.toMatch(/PRIVATE_|confirmation_token/);
    expect(ledger.deleteReviewedEntry).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['agent.action_confirmed', 'agent.action_executed']);
    expect(db.builder.upsert.mock.calls[1][0]).toMatchObject({ target_type: 'ledger_entry', target_id: ENTRY_ID });
  });

  it('never deletes on a wrong token or before approval', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    db.reset();
    expect((await confirm(role, proposal, 'x'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    db.reset(); await approve(role, proposal);
    db.reset();
    expect((await confirm(role, proposal, 'y'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['a body-supplied force flag', { ...input(), force: true }],
    ['a malformed selection', { message: 'x', selected_ledger_deletion: { container_id: CONTAINER_ID } }],
    ['an extra selection field', { message: 'x', selected_ledger_deletion: { ...selected(), hard: true } }],
  ])('rejects %s without a ledger read or model call', async (_label, data) => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(data);
    expect(response.status).toBe(400);
    expect(ledger.getDeletionContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers no deletion tool when the entry is no longer eligible', async () => {
    ledger.getDeletionContext.mockRejectedValue(new BusinessRuleError('Only pending or proof-uploaded contributions can be deleted'));
    const response = await chat(role, input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

  it('refuses to execute when a proof was added between approval and confirmation', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(role, proposal);
    raw = storedProofs(1);
    db.reset();
    const confirmed = await confirm(role, proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable deletion indeterminate and never repeats it', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(role, proposal);
    ledger.deleteReviewedEntry.mockImplementation(async () => ({ entry: entryRow({ role, overrides: { base_amount: 1 } }) }));
    db.reset();
    const confirmed = await confirm(role, proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    db.reset();
    const repeated = await confirm(role, proposal, token, { execute: false });
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled(); // reset cleared the first call; none added
  });

  it('publishes the persisted Tier 4 card over SSE without deleting anything', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'Preparing the deletion.' }), ...toolChunks('delete_ledger_entry', '{}'),
    ]));
    const response = await chat(role, { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: 'delete_ledger_entry', tier: 4 });
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });
});
