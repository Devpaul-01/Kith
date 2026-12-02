// Real HTTP, auth, membership, controller and history service. Conversation
// storage is the in-memory RPC double; proposal status lookups are stubbed.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => {
  const client = { status: 'ready', eval: jest.fn(), set: jest.fn().mockResolvedValue(null) };
  return { getRedis: () => client };
});
jest.mock('../../../src/services/membership-cache.service', () => ({
  getCachedMembership: jest.fn(), setCachedMembership: jest.fn(), invalidateMembership: jest.fn(), invalidateWorkspace: jest.fn(),
}));
jest.mock('../../../src/agent/services/proposal.service', () => ({
  ...jest.requireActual('../../../src/agent/services/proposal.service'), getProposalStatuses: jest.fn(),
}));
jest.mock('../../../src/queues', () => ({ getQueue: jest.fn(), getAllQueues: jest.fn(() => []) }));
jest.mock('../../../src/config/firebase', () => require('../../mocks/firebase.mock'));
jest.mock('../../../src/config/resend', () => require('../../mocks/resend.mock'));

const { randomUUID } = require('crypto');
const request = require('supertest');
const app = require('../../../src/app');
const db = require('../../../src/config/supabase').__mockInstance;
const membership = require('../../../src/services/membership-cache.service');
const { getProposalStatuses } = require('../../../src/agent/services/proposal.service');
const { __memory: memory } = require('../../../src/agent/services/conversation-store');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '44444444-4444-4444-8444-444444444444';
const BASE = `/v1/workspaces/${WORKSPACE_ID}/agent/conversations`;
const owner = { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, userId: USER_ID };

function as({ userId = USER_ID, memberId = MEMBER_ID, active = true } = {}) {
  db.client.auth.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
  db.mockResponses(
    { data: { id: userId, deleted_at: null }, error: null },
    { data: active ? { id: memberId, role: 'member', workspace_id: WORKSPACE_ID, is_active: true, display_name: 'Adaeze' } : null, error: null },
    { data: { id: WORKSPACE_ID, name: 'Family', base_currency: 'NGN' }, error: null },
  );
}
const call = (method, path, actor) => { as(actor); return request(app)[method](path).set('Authorization', 'Bearer TEST_TOKEN'); };

const card = (id = randomUUID()) => ({
  id, tool: 'mark_notification_read', tier: 2, summary: 'Mark one notification as read.',
  parameters: { notification_id: OTHER_ID }, before: { is_read: false }, after: { is_read: true },
  expires_at: new Date(Date.now() + 60000).toISOString(),
});

async function seed({ title = 'Rent this month', turns = 1, who = owner, proposal } = {}) {
  let conversationId = null;
  for (let index = 0; index < turns; index += 1) {
    const token = randomUUID();
    const lease = await memory.acquire({ owner: who, conversationId, token, title, role: 'member', message: `Question ${index + 1}` });
    conversationId = lease.conversation_id;
    await memory.commit({
      owner: who, conversationId, token, history: [], role: 'member', turnId: randomUUID(),
      userText: `Question ${index + 1}`, selection: null,
      reply: { text: `Answer ${index + 1}`, modelCalls: 1, toolCalls: 1, ...(proposal && index === turns - 1 ? { proposal } : {}) },
    });
  }
  return conversationId;
}

beforeEach(() => {
  db.reset();
  memory.reset();
  membership.getCachedMembership.mockReset().mockResolvedValue(null);
  membership.setCachedMembership.mockResolvedValue();
  getProposalStatuses.mockReset().mockResolvedValue(new Map());
});

describe('GET /agent/conversations', () => {
  it('lists only the caller\'s conversations, newest first, with keyset pagination', async () => {
    const ids = [];
    for (const title of ['First', 'Second', 'Third']) ids.push(await seed({ title }));
    await seed({ title: 'Someone else', who: { ...owner, memberId: OTHER_ID, userId: OTHER_ID } });
    const first = await call('get', `${BASE}?limit=2`);
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.data.conversations.map((row) => row.title)).toEqual(['Third', 'Second']);
    expect(first.body.data.conversations[0]).toEqual({
      id: ids[2], title: 'Third', turn_count: 1,
      created_at: expect.any(String), updated_at: expect.any(String), last_message_at: expect.any(String),
    });
    expect(first.body.data.next_cursor).toEqual(expect.any(String));
    const second = await call('get', `${BASE}?limit=2&cursor=${first.body.data.next_cursor}`);
    expect(second.body.data).toEqual({ conversations: [expect.objectContaining({ title: 'First' })], next_cursor: null });
  });

  it('hides a conversation whose first turn has not finished', async () => {
    await memory.acquire({ owner, conversationId: null, token: randomUUID(), title: 'In flight', role: 'member', message: 'Hi' });
    expect((await call('get', BASE)).body.data).toEqual({ conversations: [], next_cursor: null });
  });

  it.each(['limit=0', 'limit=101', 'limit=abc', 'cursor=not%20base64', 'cursor=bm90LWpzb24', 'other=1'])('rejects an invalid query: %s', async (query) => {
    const res = await call('get', `${BASE}?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(memory.calls.filter((entry) => entry.name === 'list')).toHaveLength(0);
  });

  it('requires authentication and active membership', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
    expect((await call('get', BASE, { active: false })).status).toBe(404);
    expect(memory.calls).toHaveLength(0);
  });
});

describe('GET /agent/conversations/:id', () => {
  it('returns display messages oldest to newest with current card status and older pages', async () => {
    const proposal = card();
    const id = await seed({ turns: 3, proposal });
    const status = { proposal_id: proposal.id, status: 'executed', checked_at: new Date().toISOString() };
    getProposalStatuses.mockResolvedValue(new Map([[proposal.id, status]]));
    const res = await call('get', `${BASE}/${id.toUpperCase()}?limit=4`);
    expect(res.status).toBe(200);
    const { conversation, messages, next_cursor: cursor } = res.body.data;
    expect(conversation).toMatchObject({ id, title: 'Rent this month', turn_count: 3, busy: false });
    expect(messages.map((message) => message.text)).toEqual(['Question 2', 'Answer 2', 'Question 3', 'Answer 3']);
    expect(messages[3]).toEqual(expect.objectContaining({ role: 'assistant', proposal, proposal_status: status }));
    expect(messages.every((message) => !('seq' in message))).toBe(true);
    expect(getProposalStatuses).toHaveBeenCalledWith(expect.objectContaining({ proposalIds: [proposal.id] }));
    const older = await call('get', `${BASE}/${id}?limit=4&before=${cursor}`);
    expect(older.body.data.messages.map((message) => message.text)).toEqual(['Question 1', 'Answer 1']);
    expect(older.body.data.next_cursor).toBeNull();
  });

  it('never exposes the model transcript', async () => {
    const id = await seed();
    memory.patch(id, { model_history: [[{ role: 'user', content: 'PRIVATE_MODEL_HISTORY' }]] });
    const res = await call('get', `${BASE}/${id}`);
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE_MODEL_HISTORY');
  });

  it.each([
    ['another member', { memberId: OTHER_ID }],
    ['another user', { userId: OTHER_ID }],
  ])('returns 404 for a conversation owned by %s', async (_label, actor) => {
    const id = await seed();
    const res = await call('get', `${BASE}/${id}`, actor);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('AGENT_CONVERSATION_NOT_FOUND');
  });

  it.each(['not-a-uuid', `${randomUUID()}?before=0`, `${randomUUID()}?before=abc`])('rejects invalid input: %s', async (suffix) => {
    expect((await call('get', `${BASE}/${suffix}`)).status).toBe(400);
  });
});

describe('PATCH and DELETE /agent/conversations/:id', () => {
  it('renames an owned conversation with a trimmed, bounded title', async () => {
    const id = await seed();
    const res = await call('patch', `${BASE}/${id}`).send({ title: '  Rent plan  ' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, title: 'Rent plan' });
    expect(memory.row(id).title).toBe('Rent plan');
  });

  it.each([{}, { title: '' }, { title: '   ' }, { title: 'x'.repeat(81) }, { title: 'bad\u0000title' }, { title: 'ok', extra: true }])(
    'rejects an invalid rename body: %j', async (body) => {
      const id = await seed();
      expect((await call('patch', `${BASE}/${id}`).send(body)).status).toBe(400);
      expect(memory.row(id).title).toBe('Rent this month');
    },
  );

  it('does not rename or delete another member\'s conversation', async () => {
    const id = await seed();
    expect((await call('patch', `${BASE}/${id}`, { memberId: OTHER_ID }).send({ title: 'Mine now' })).status).toBe(404);
    expect((await call('delete', `${BASE}/${id}`, { memberId: OTHER_ID })).status).toBe(404);
    expect(memory.row(id)).toMatchObject({ title: 'Rent this month' });
  });

  it('deletes an owned conversation and its messages', async () => {
    const id = await seed({ turns: 2 });
    const res = await call('delete', `${BASE}/${id}`);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(memory.rows()).toHaveLength(0);
    expect(memory.messages()).toHaveLength(0);
    expect((await call('delete', `${BASE}/${id}`)).status).toBe(404);
  });

  it('reports a store outage as 503 without details', async () => {
    memory.failNext('list');
    const res = await call('get', BASE);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AGENT_CONVERSATION_UNAVAILABLE');
  });
});
