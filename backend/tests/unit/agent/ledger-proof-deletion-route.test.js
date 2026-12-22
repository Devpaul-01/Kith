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
  getProofDeletionContext: jest.fn(), deleteReviewedProof: jest.fn(),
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
  CONTAINER_ID, ENTRY_ID, adminMember, actorFor, storedProofs, without, proofContext, proofPlan, proofEntryRow,
} = require('../../helpers/agent-ledger-proof-deletion');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const path = `/v1/workspaces/${actorFor('member').workspace.id}/agent`;
const selected = (index = 0) => ({ container_id: CONTAINER_ID, entry_id: ENTRY_ID, proof_index: index });
const input = () => ({ message: 'Remove this proof.', selected_ledger_proof: selected() });
const completion = () => new Response(JSON.stringify({ choices: [{
  index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: [{ id: 'proof_call_1', type: 'function', function: { name: 'delete_proof', arguments: '{}' } }] },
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
  if (data.selected_ledger_proof) query(currentMember(role));
  if (propose) { query(currentMember(role)); query(null); }
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-proof-deletion-route-test').send(data);
}
function sendControl(proposal, action, data = {}) {
  return request(app).post(`${path}/proposals/${proposal.id}/${action}`)
    .set('Authorization', 'Bearer TEST_TOKEN').set('User-Agent', 'ledger-proof-deletion-route-test').send(data);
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

describe('HTTP delete_proof', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  let raw = storedProofs(2);
  let role = 'member';
  let confirmed = false;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    raw = storedProofs(2); role = 'member'; confirmed = false;
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    ledger.getProofDeletionContext.mockReset().mockImplementation(async () => proofContext({ role, raw, index: 0, confirmed }));
    ledger.deleteReviewedProof.mockReset().mockImplementation(async () => ({
      entry: { ...proofEntryRow({ raw: without(storedProofs(raw.length), 0), role, confirmed }), private_metadata: 'PRIVATE_LEDGER_DATA' },
    }));
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_PROOF_DELETION_TEST_KEY';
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
    ['member', 1, false], ['member', 2, false], ['admin', 2, false], ['admin', 3, true],
  ])('proposes, approves, then removes the proof only after typed confirmation (%s, %i proofs, confirmed=%s)', async (asRole, proofCount, isConfirmed) => {
    role = asRole; raw = storedProofs(proofCount); confirmed = isConfirmed;
    const response = await chat(role);
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({ tool: 'delete_proof', tier: 4, parameters: selected(),
      before: proofContext({ role, raw, index: 0, confirmed }), after: proofPlan({ raw, role, index: 0, confirmed }),
      secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    const wireBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wireBody.tools.find((tool) => tool.function.name === 'delete_proof');
    expect(definition.function.parameters.properties ?? {}).toEqual({});
    expect(JSON.stringify(wireBody)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.parse(wireBody.messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_proof: proofContext({ role, raw, index: 0, confirmed }) },
    });
    expect(JSON.stringify(response.body)).not.toContain('PRIVATE_PROOF_PATH');
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
    const token = await tokenOf(proposal);

    db.reset();
    const approved = await approve(role, proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'awaiting_confirmation', confirmation_token: token });
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();

    db.reset();
    const confirmed1 = await confirm(role, proposal, token);
    expect(confirmed1.status).toBe(200);
    expect(confirmed1.body.data).toEqual({ proposal_id: proposal.id, status: 'executed', result: proofPlan({ raw, role, index: 0, confirmed }) });
    expect(JSON.stringify(confirmed1.body)).not.toMatch(/PRIVATE_|confirmation_token/);
    expect(ledger.deleteReviewedProof).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['agent.action_confirmed', 'agent.action_executed']);
    expect(db.builder.upsert.mock.calls[1][0]).toMatchObject({ target_type: 'ledger_entry', target_id: ENTRY_ID });
  });

  it('never removes on a wrong token or before approval', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    db.reset();
    expect((await confirm(role, proposal, 'x'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    db.reset(); await approve(role, proposal);
    db.reset();
    expect((await confirm(role, proposal, 'y'.repeat(43), { execute: false })).status).toBeGreaterThanOrEqual(400);
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

  it.each([
    ['a body-supplied force flag', { ...input(), force: true }],
    ['a malformed selection', { message: 'x', selected_ledger_proof: { container_id: CONTAINER_ID, entry_id: ENTRY_ID } }],
    ['an out-of-range position', { message: 'x', selected_ledger_proof: selected(10) }],
    ['a string position', { message: 'x', selected_ledger_proof: { ...selected(), proof_index: '0' } }],
    ['an extra selection field', { message: 'x', selected_ledger_proof: { ...selected(), delete_file: true } }],
  ])('rejects %s without a ledger read or model call', async (_label, data) => {
    auth('member');
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN').send(data);
    expect(response.status).toBe(400);
    expect(ledger.getProofDeletionContext).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers no proof tool when the entry is no longer eligible', async () => {
    ledger.getProofDeletionContext.mockRejectedValue(new BusinessRuleError('Only pending, proof-uploaded or confirmed contribution proofs can be removed'));
    const response = await chat(role, input(), { propose: false });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

  it('refuses to execute when the proofs changed between approval and confirmation', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(role, proposal);
    raw = storedProofs(3);
    db.reset();
    const confirmed = await confirm(role, proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

  it('keeps an unverifiable removal indeterminate and never repeats it', async () => {
    const proposal = (await chat(role)).body.data.proposal;
    const token = await tokenOf(proposal);
    db.reset(); await approve(role, proposal);
    ledger.deleteReviewedProof.mockImplementation(async () => ({ entry: proofEntryRow({ raw: storedProofs(2), role }) }));
    db.reset();
    const confirmed = await confirm(role, proposal, token);
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    db.reset();
    const repeated = await confirm(role, proposal, token, { execute: false });
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled(); // reset cleared the first call; none added
  });

  it('publishes the persisted Tier 4 card over SSE without removing anything', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'Preparing the removal.' }), ...toolChunks('delete_proof', '{}'),
    ]));
    const response = await chat(role, { ...input(), conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1).data.data.proposal).toMatchObject({ tool: 'delete_proof', tier: 4 });
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });
});
