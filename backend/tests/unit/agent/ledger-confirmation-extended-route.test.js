// Exercise the actual authenticated HTTP/SSE proposal workflow. The ledger
// context and mutation are mocked here; native query/conditional-write guards
// have separate real-service boundary coverage and need live integration too.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const Redis = require('ioredis-mock');
  const redis = new Redis();
  const client = {
    status: 'ready',
    get: (...args) => redis.get(...args),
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
  getEntryConfirmationContext: jest.fn(), confirmEntry: jest.fn(),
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
const { AppError, ConflictError } = require('../../../src/utils/errors');
const { context, member } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, adminMember, storedProofs, extendedContext, extendedAfter, extendedConfirmedRow,
} = require('../../helpers/agent-ledger-confirmation');
const { chunk, toolChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const path = `/v1/workspaces/${context().workspace.id}/agent`;
const selectedEntry = () => ({ container_id: CONTAINER_ID, entry_id: ENTRY_ID });
const toolCall = (args = {}) => ({
  id: 'confirmation_call_1', type: 'function', function: { name: 'confirm_ledger_entry', arguments: JSON.stringify(args) },
});
const completion = (args = {}) => new Response(JSON.stringify({
  choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [toolCall(args)] } }],
}), { headers: { 'Content-Type': 'application/json' } });

function query(data) { db.mockNextResponse({ data, error: null }); }
function currentMember(role = 'admin') { return role === 'admin' ? adminMember() : member(); }
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: context().userId } }, error: null });
  query({ id: context().userId, deleted_at: null });
  query({ ...currentMember(role), display_name: 'Adaeze' });
  query({ id: context().workspace.id, name: 'Family', base_currency: 'NGN' });
}
function chat(data = { message: 'Confirm the selected contribution.', selected_ledger_entry: selectedEntry() }, { role = 'admin' } = {}) {
  auth(role);
  if (data.selected_ledger_entry) query(currentMember(role));
  query(currentMember(role)); query(null);
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-confirmation-extended-route-test').send(data);
}
function approve(proposal, { role = 'admin', execute = true } = {}) {
  auth(role); query(currentMember(role));
  if (execute) { query(null); query(currentMember(role)); query(null); }
  return request(app).post(`${path}/proposals/${proposal.id}/approve`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-confirmation-extended-route-test').send({});
}
const wire = (fetchSpy) => JSON.parse(fetchSpy.mock.calls[0][1].body);

describe.each([
  ['an attached proof in an event', { raw: storedProofs(2), recurring: false }],
  ['a recurring cycle', { raw: [], recurring: true }],
  ['both a proof and a recurring cycle', { raw: storedProofs(1), recurring: true }],
])('HTTP extended ledger confirmation with %s', (_label, options) => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  const selection = () => extendedContext(options);
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    ledger.getEntryConfirmationContext.mockReset().mockResolvedValue(selection());
    ledger.confirmEntry.mockReset().mockResolvedValue(extendedConfirmedRow({
      ...options, overrides: { idempotency_key: 'PRIVATE_LEDGER_KEY', private_metadata: 'PRIVATE_LEDGER_METADATA' },
    }));
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_CONFIRMATION_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('shows the reviewed proofs and cycle without storage paths, then confirms only through approval', async () => {
    const response = await chat();
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({
      tool: 'confirm_ledger_entry', tier: 3, parameters: selectedEntry(), before: selection(), after: extendedAfter(options),
    });
    expect(JSON.stringify(response.body)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.stringify(wire(fetchSpy))).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.parse(wire(fetchSpy).messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_entry: selection() },
    });
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
    expect(db.builder.update).not.toHaveBeenCalled();

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ proposal_id: proposal.id, status: 'executed' });
    expect(approved.body.data.result).toMatchObject({
      entry_id: ENTRY_ID, status: 'confirmed', proofs: proposal.before.proofs,
      proofs_digest: proposal.before.proofs_digest, cycle_id: proposal.before.cycle_id,
    });
    const serialized = JSON.stringify(approved.body);
    for (const secret of ['PRIVATE_PROOF_PATH', 'PRIVATE_LEDGER_KEY', 'PRIVATE_LEDGER_METADATA']) {
      expect(serialized).not.toContain(secret);
    }
    expect(ledger.confirmEntry).toHaveBeenCalledTimes(1);
    expect(ledger.confirmEntry).toHaveBeenCalledWith(expect.objectContaining({
      reviewedConfirmation: { userId: context().userId, isAdmin: true, expected: proposal.before },
    }));

    db.reset();
    const repeated = await approve(proposal, { execute: false });
    expect(repeated.body).toEqual(approved.body);
    expect(ledger.confirmEntry).not.toHaveBeenCalled(); // db.reset() cleared the first call; a repeat adds none
  });

  it('refuses to execute a card whose proofs changed since review', async () => {
    const response = await chat();
    const proposal = response.body.data.proposal;
    db.reset();
    ledger.getEntryConfirmationContext.mockResolvedValue(extendedContext({ ...options, raw: storedProofs(options.raw.length + 1) }));
    const approved = await approve(proposal, { execute: true });
    expect(approved.status).toBe(409);
    expect(approved.body.error.code).toBe('AGENT_PROPOSAL_STALE');
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });

  it('keeps an executed-but-unverifiable result indeterminate and never repeats it', async () => {
    const response = await chat();
    const proposal = response.body.data.proposal;
    ledger.confirmEntry.mockResolvedValue(extendedConfirmedRow({ ...options, raw: storedProofs(options.raw.length + 1) }));
    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(409);
    expect(approved.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.confirmEntry).toHaveBeenCalledTimes(1);
    db.reset();
    const repeated = await approve(proposal, { execute: false });
    expect(repeated.status).toBe(409);
    expect(repeated.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });

  it('publishes the persisted card over SSE without confirming', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'Confirming now.' }),
      ...toolChunks('confirm_ledger_entry', '{}'),
    ]));
    const response = await chat({ message: 'Confirm it.', selected_ledger_entry: selectedEntry(), conversation_id: null })
      .set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    const events = parseEvents(response.text);
    expect(events.at(-1).data.data.proposal).toMatchObject({ tool: 'confirm_ledger_entry', before: selection() });
    expect(response.text).not.toContain('PRIVATE_PROOF_PATH');
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });
});

describe('HTTP extended ledger confirmation eligibility errors', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_CONFIRMATION_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('offers no confirmation when the selection is no longer eligible (closed cycle, unreviewable proof)', async () => {
    ledger.getEntryConfirmationContext.mockReset().mockRejectedValue(
      new (require('../../../src/utils/errors').BusinessRuleError)('Only contributions in an open cycle can be confirmed by this tool'));
    const response = await chat(undefined, {}).catch((err) => err);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });
});
