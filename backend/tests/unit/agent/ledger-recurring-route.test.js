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
const notification = require('../../../src/services/notification.service');
const ledger = require('../../../src/services/ledger.service');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, ledgerContext, workspaceRow, ledgerMember,
  containerRow, participantRow, ledgerArguments, submittedEntry,
} = require('../../helpers/agent-ledger-proposal');
const { chunk, toolChunks, textChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const {
  CYCLE_ID, recurringLedgerContext, recurringContainerRow, cycleRow, recurringSubmittedEntry,
} = require('../../helpers/agent-ledger-proposal');

const path = `/v1/workspaces/${context().workspace.id}/agent`;
const SELECTION = { message: 'Record my 5000 NGN contribution.', selected_container_id: CONTAINER_ID, selected_cycle_id: CYCLE_ID };
const toolCall = (args = ledgerArguments()) => ({
  id: 'call_1', type: 'function', function: { name: 'create_ledger_entry', arguments: JSON.stringify(args) },
});
const completion = (args = ledgerArguments()) => new Response(JSON.stringify({
  choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [toolCall(args)] } }],
}), { headers: { 'Content-Type': 'application/json' } });

function query(data) { db.mockNextResponse({ data, error: null }); }
function currentMember(role = 'member') { return { ...member(), role }; }
function auth(role = 'member') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: context().userId } }, error: null });
  query({ id: context().userId, deleted_at: null });
  query({ ...currentMember(role), display_name: 'Adaeze' });
  query({ id: context().workspace.id, name: 'Family', base_currency: 'NGN' });
}
// Read order: workspace, member, container, participant, cycle.
function freshContext({ role = 'member', cycle = cycleRow() } = {}) {
  query(workspaceRow()); query(ledgerMember({ role })); query(recurringContainerRow()); query(participantRow()); query(cycle);
}
function chat(data = SELECTION, { role = 'member', propose = true, cycle } = {}) {
  auth(role);
  if (data.selected_container_id && data.selected_cycle_id) { query(currentMember(role)); freshContext({ role, cycle }); }
  if (propose) { query(currentMember(role)); freshContext({ role }); query(null); }
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-route-test').send(data);
}
function entry(proposal, overrides = {}) {
  return recurringSubmittedEntry({ idempotency_key: `agent:${proposal.id}`, corrects_entry_id: null, ...overrides });
}
function approve(proposal, { role = 'member', execute = true } = {}) {
  auth(role); query(currentMember(role));
  if (execute) {
    query(null); query(currentMember(role)); freshContext({ role }); // Approval audit and domain revalidation.
    freshContext({ role }); query(null); // Service check and idempotency lookup.
    freshContext({ role }); query(entry(proposal)); // Final eligibility check and insertion.
    query([{ id: OTHER_ID }]); query(null); // Pending-submission notification and audit.
    query(null); // Required agent execution audit.
  }
  return request(app).post(`${path}/proposals/${proposal.id}/approve`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'ledger-route-test').send({});
}
function ledgerInserts() {
  return db.builder.insert.mock.calls.map(([row]) => row).filter((row) => Object.hasOwn(row, 'entry_type'));
}

describe('HTTP recurring self contribution proposals', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let fetchSpy;
  let createSpy;
  beforeAll(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    createSpy = jest.spyOn(ledger, 'createEntry');
  });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    notification.send.mockClear();
    process.env.GEMINI_API_KEY = 'FAKE_LEDGER_PROPOSAL_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    createSpy.mockRestore(); fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it.each(['member', 'admin'])('proposes and submits role %s own recurring contribution as pending exactly once', async (role) => {
    const response = await chat(undefined, { role });
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({
      tool: 'create_ledger_entry', tier: 2, before: recurringLedgerContext({ member_role: role }),
      summary: 'Submit your contribution to the selected cycle for admin review.',
      parameters: {
        container_id: CONTAINER_ID, contributor_id: context().member.id, cycle_id: CYCLE_ID,
        original_amount: '5000.00', base_amount: '5000.00', is_crypto: false,
      },
      after: { cycle_id: CYCLE_ID, status: 'pending', confirmed_at: null, confirmed_by: null },
    });
    const wire = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const definition = wire.tools.find((tool) => tool.function.name === 'create_ledger_entry');
    for (const field of ['cycle_id', 'cycle_start', 'cycle_end', 'container_id', 'status']) {
      expect(definition.function.parameters.properties).not.toHaveProperty(field);
    }
    expect(JSON.parse(wire.messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_container: recurringLedgerContext({ member_role: role }) },
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();

    db.reset();
    const approved = await approve(proposal, { role });
    expect(approved.status).toBe(200);
    expect(approved.body.data).toEqual({
      proposal_id: proposal.id, status: 'executed',
      result: { ...proposal.after, entry_id: ENTRY_ID, recorded_at: recurringSubmittedEntry().recorded_at },
    });
    expect(JSON.stringify(approved.body)).not.toContain('PRIVATE_LEDGER_PROOF');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      isAdmin: role === 'admin', force: false, idempotencyKey: `agent:${proposal.id}`,
      data: expect.objectContaining({ cycle_id: CYCLE_ID }),
      selfSubmission: { userId: context().userId, expected: recurringLedgerContext({ member_role: role }) },
    }));
    expect(ledgerInserts()).toEqual([expect.objectContaining({
      ...proposal.parameters, workspace_id: context().workspace.id, status: 'pending',
      confirmed_at: null, confirmed_by: null, recorded_by: context().member.id,
    })]);
    expect(notification.send).toHaveBeenCalledTimes(1);

    db.reset();
    const repeated = await approve(proposal, { role, execute: false });
    expect(repeated.body).toEqual(approved.body);
    expect(createSpy).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('rejects a selected cycle without its container before any lookup or model call', async () => {
    auth();
    const response = await request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
      .send({ message: 'Record my 5000 NGN contribution.', selected_cycle_id: CYCLE_ID });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it.each(['closed', 'upcoming', 'skipped'])('offers no write for a %s cycle', async (status) => {
    const response = await chat(undefined, { propose: false, cycle: cycleRow({ status }) });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('publishes a persisted recurring approval card over SSE without writing money', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'I will submit your contribution.' }),
      ...toolChunks('create_ledger_entry', JSON.stringify(ledgerArguments())),
    ]));
    const response = await chat({ ...SELECTION, conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    const events = parseEvents(response.text);
    expect(events.filter((event) => !['turn_started', 'step', 'ping'].includes(event.type)).map((event) => event.type)).toEqual(['text_delta', 'text_reset', 'done']);
    expect(events.at(-1).data.data.proposal).toMatchObject({
      tool: 'create_ledger_entry', before: recurringLedgerContext(), after: { cycle_id: CYCLE_ID, status: 'pending' },
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });
});
