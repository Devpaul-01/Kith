// Recurring-pool variant of the creation route test: the same real authenticated
// HTTP/SSE approval workflow with only the native creation context/mutation
// mocked. Their guards have service-boundary tests and need live integration coverage.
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
jest.mock('../../../src/services/container.service', () => ({
  ...jest.requireActual('../../../src/services/container.service'),
  getContainerCreationContext: jest.fn(), createContainer: jest.fn(),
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
const containers = require('../../../src/services/container.service');
const { AppError, ConflictError } = require('../../../src/utils/errors');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  adminMember, creationWorkspace, creationContext, creationArguments, createdContainer,
  recurringArguments, recurringData, recurringAfter, recurringResult, createdPool,
} = require('../../helpers/agent-container-creation');
const { RECURRING_CONTAINER_CREATION_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { chunk, toolChunks, textChunks, sseResponse, parseEvents } = require('../../helpers/agent-stream');

const path = `/v1/workspaces/${context().workspace.id}/agent`;
const toolCall = (args = recurringArguments(), name = 'create_container') => ({
  id: 'creation_call_1', type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const completion = (args = recurringArguments(), name = 'create_container') => new Response(JSON.stringify({
  choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [toolCall(args, name)] } }],
}), { headers: { 'Content-Type': 'application/json' } });
const textCompletion = (text) => new Response(JSON.stringify({
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
}), { headers: { 'Content-Type': 'application/json' } });

function query(data) { db.mockNextResponse({ data, error: null }); }
function currentMember(role = 'admin') { return role === 'admin' ? adminMember() : member(); }
function auth(role = 'admin') {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: context().userId } }, error: null });
  query({ id: context().userId, deleted_at: null });
  query({ ...currentMember(role), display_name: 'Adaeze' });
  query({ ...creationWorkspace(), base_currency: 'NGN' });
}
function sendChat(data) {
  return request(app).post(`${path}/chat`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'container-creation-route-test').send(data);
}
function chat(data = { message: 'Create a Family groceries event container with the requested details.' }, {
  role = 'admin', propose = true, refresh = false, freshMember = currentMember(role),
} = {}) {
  auth(role);
  if (refresh) query(currentMember(role));
  if (propose) { query(freshMember); query(null); }
  return sendChat(data);
}
function sendDecision(proposal, decision = 'approve', data = {}) {
  return request(app).post(`${path}/proposals/${proposal.id}/${decision}`).set('Authorization', 'Bearer TEST_TOKEN')
    .set('User-Agent', 'container-creation-route-test').send(data);
}
function approve(proposal, { role = 'admin', execute = true, freshMember = currentMember(role) } = {}) {
  auth(role); query(freshMember);
  if (execute) { query(null); query(currentMember(role)); query(null); }
  return sendDecision(proposal);
}
function status(proposal, role = 'admin') {
  auth(role); query(currentMember(role));
  return request(app).get(`${path}/proposals/${proposal.id}`).set('Authorization', 'Bearer TEST_TOKEN');
}
function wire(fetchSpy, index = 0) { return JSON.parse(fetchSpy.mock.calls[index][1].body); }
function offered(fetchSpy) { return wire(fetchSpy).tools.map((tool) => tool.function.name); }
function nativeResult(options, overrides = {}) {
  return createdPool({
    ...options.data, id: options.reviewedCreation.containerId,
    workspace_id: options.workspaceId, created_by: options.actorMemberId,
    budget_currency: options.reviewedCreation.expected.workspace_base_currency,
    private_metadata: 'PRIVATE_CONTAINER_METADATA', ...overrides,
  });
}
function expectNoCreation() {
  expect(containers.createContainer).not.toHaveBeenCalled();
  expect(db.builder.insert).not.toHaveBeenCalled();
  expect(db.builder.update).not.toHaveBeenCalled();
}
function auditActions() { return db.builder.upsert.mock.calls.map(([row]) => row.action); }

describe('HTTP admin recurring pool creation proposals', () => {
  const envKeys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'AGENT_WORKSPACE_TOKEN_LIMIT'];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const message = 'Create a monthly rent pool starting January 1st 2099 with a 1500.50 budget.';
  let fetchSpy;
  beforeAll(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
  beforeEach(async () => {
    db.reset(); await redis.flushall();
    membershipCache.getCachedMembership.mockReset().mockResolvedValue(null);
    membershipCache.setCachedMembership.mockResolvedValue();
    containers.getContainerCreationContext.mockReset().mockResolvedValue(creationContext());
    containers.createContainer.mockReset().mockImplementation(async (options) => nativeResult(options));
    process.env.GEMINI_API_KEY = 'FAKE_POOL_CREATION_TEST_KEY';
    process.env.GEMINI_MODEL = 'gemini-test-model';
    process.env.GEMINI_TIMEOUT_MS = '5000';
    process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '1000000000';
    fetchSpy.mockReset().mockImplementation(async () => completion());
  });
  afterAll(async () => {
    fetchSpy.mockRestore(); await redis.quit();
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  });

  it('offers an exact pool card and creates it only through separate approval (JSON)', async () => {
    const response = await chat({ message });
    expect(response.status).toBe(200);
    const proposal = response.body.data.proposal;
    expect(proposal).toMatchObject({
      tool: 'create_container', tier: 3, summary: RECURRING_CONTAINER_CREATION_SUMMARY,
      parameters: recurringData(), before: { ...creationContext(), container: null },
    });
    expect(proposal.after).toEqual(recurringAfter({ container_id: proposal.id }));
    expect(proposal.after).toMatchObject({ budget_currency: 'GBP', carry_forward_unpaid: false, created_at: 'on_approval' });
    const definition = wire(fetchSpy).tools.find((tool) => tool.function.name === 'create_container');
    expect(definition.function.parameters.properties.container_type.enum).toEqual(['event', 'recurring']);
    expect(definition.function.parameters.properties.recurrence_cadence.enum).toEqual(['monthly', 'weekly', 'quarterly', 'yearly', 'custom']);
    expect(definition.function.parameters.properties).not.toHaveProperty('budget_currency');
    expect(definition.function.parameters.properties).not.toHaveProperty('carry_forward_unpaid');
    expect(definition.function.parameters.required).toEqual(['name']);
    expectNoCreation();

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toEqual({
      proposal_id: proposal.id, status: 'executed', result: recurringResult({ container_id: proposal.id }),
    });
    expect(JSON.stringify(approved.body)).not.toContain('PRIVATE_CONTAINER_METADATA');
    expect(containers.createContainer).toHaveBeenCalledTimes(1);
    expect(containers.createContainer).toHaveBeenCalledWith(expect.objectContaining({
      data: recurringData(),
      reviewedCreation: { userId: context().userId, isAdmin: true, expected: creationContext(), containerId: proposal.id },
    }));

    db.reset();
    expect((await approve(proposal, { execute: false })).body).toEqual(approved.body);
    expectNoCreation(); // db.reset() cleared the earlier call count: a replay must not create again
    db.reset();
    const receipt = await status(proposal);
    expect(receipt.body.data).toMatchObject({ ...approved.body.data, tool: 'create_container', container_id: proposal.id });
  }, 15000);

  it('rejects an approval with altered data and keeps the card pending', async () => {
    const proposal = (await chat({ message })).body.data.proposal;
    db.reset(); auth();
    const response = await sendDecision(proposal, 'approve', { budget_target: 1, recurrence_start: '2099-02-01' });
    expect(response.status).toBe(400);
    expectNoCreation();
    db.reset();
    expect((await status(proposal)).body.data.status).toBe('pending');
  }, 15000);

  it('never proposes a pool whose start date has passed', async () => {
    fetchSpy.mockResolvedValueOnce(completion(recurringArguments({ recurrence_start: '2020-01-01' })));
    const response = await chat({ message }, { propose: false });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
    expectNoCreation();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  }, 15000);

  it('rejects event fields mixed into a pool without proposing', async () => {
    fetchSpy.mockResolvedValueOnce(completion(recurringArguments({ event_date: '2099-02-01' })));
    const response = await chat({ message }, { propose: false });
    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('AGENT_INVALID_TOOL_CALL');
    expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
    expectNoCreation();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  }, 15000);

  it('streams the full pool card, then a streaming follow-up shows the executed receipt (SSE)', async () => {
    fetchSpy.mockResolvedValueOnce(sseResponse([
      chunk({ role: 'assistant', content: 'The pool already exists.' }),
      ...toolChunks('create_container', JSON.stringify(recurringArguments())),
    ]));
    const response = await chat({ message, conversation_id: null }).set('Accept', 'text/event-stream');
    expect(response.status).toBe(200);
    const events = parseEvents(response.text);
    expect(events.filter((event) => !['turn_started', 'step', 'ping'].includes(event.type)).map((event) => event.type)).toEqual(['text_delta', 'text_reset', 'done']);
    const { proposal, conversation_id } = events.at(-1).data.data;
    expect(proposal).toMatchObject({ tool: 'create_container', summary: RECURRING_CONTAINER_CREATION_SUMMARY });
    expect(proposal.after).toEqual(recurringAfter({ container_id: proposal.id }));
    expectNoCreation();

    db.reset();
    const approved = await approve(proposal);
    expect(approved.status).toBe(200);
    db.reset();
    fetchSpy.mockResolvedValueOnce(sseResponse(textChunks('The pool was created; cycles are generated in the background.')));
    const followup = await chat({ message: 'Was the pool created?', conversation_id }, { propose: false, refresh: true })
      .set('Accept', 'text/event-stream');
    expect(followup.status).toBe(200);
    const reply = parseEvents(followup.text).at(-1).data.data;
    expect(reply.proposal).toBeUndefined();
    const current = JSON.parse(wire(fetchSpy).messages.at(-1).content);
    expect(current.data.action_receipts).toEqual([expect.objectContaining({
      ...approved.body.data, tool: 'create_container', container_id: proposal.id,
    })]);
    expect(current.data.action_receipts[0].result).toEqual(recurringResult({ container_id: proposal.id }));
    expectNoCreation(); // the follow-up (after db.reset) must not create another pool
  }, 15000);

  it('does not offer creation to members and never reads creation eligibility for them', async () => {
    fetchSpy.mockResolvedValueOnce(textCompletion('I cannot create pools for you.'));
    const response = await chat({ message }, { role: 'member', propose: false });
    expect(response.status).toBe(200);
    expect(offered(fetchSpy)).not.toContain('create_container');
    expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
    expectNoCreation();
  }, 15000);

  it('keeps an unverifiable created pool indeterminate and never repeats the insert', async () => {
    const proposal = (await chat({ message })).body.data.proposal;
    containers.createContainer.mockImplementationOnce(async (options) => nativeResult(options, { budget_currency: 'USD' }));
    db.reset();
    const first = await approve(proposal);
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expect(containers.createContainer).toHaveBeenCalledTimes(1);
    db.reset();
    expect((await approve(proposal, { execute: false })).body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    expectNoCreation(); // the retry (after db.reset) must not repeat the insert
    db.reset();
    const receipt = await status(proposal);
    expect(receipt.body.data.status).toBe('indeterminate');
    expect(receipt.body.data).not.toHaveProperty('result');
  }, 15000);
});
