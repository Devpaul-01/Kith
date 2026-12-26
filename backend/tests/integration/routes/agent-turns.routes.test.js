// The assistant over real HTTP, Postgres (through PostgREST) and Redis. Only
// Gemini's chat endpoint is faked: each test queues the replies the model gives.
const { randomUUID } = require('crypto');
const request = require('supertest');
const { Client } = require('pg');
const { getTestApp } = require('../../helpers/testApp');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const {
  seedWorkspaceWithAdmin, seedAdditionalMember, seedContainerWithParticipants, seedLedgerEntry, cleanupWorkspace,
} = require('../../helpers/dbHelper');
const { buildNotification } = require('../../fixtures/factories');
const { purgeExpiredConversations } = require('../../../src/agent/services/retention.service');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const realFetch = global.fetch;
let replies = [];
let modelRequests = [];

let callCounter = 0;
const call = (name, args = {}) => ({
  id: `call_${(callCounter += 1)}`, type: 'function',
  function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
});
const toolReply = (...calls) => ({ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls } });
const textReply = (content) => ({ finish_reason: 'stop', message: { role: 'assistant', content } });

beforeAll(() => {
  process.env.GEMINI_API_KEY = 'test-key-not-used';
  process.env.GEMINI_MODEL = 'scripted-test-model';
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input?.url ?? input);
    if (url !== GEMINI_URL) return realFetch(input, init);
    modelRequests.push(JSON.parse(init.body));
    const next = replies.shift();
    if (!next) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({
      choices: [{ index: 0, ...next }], usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 },
    }), { headers: { 'Content-Type': 'application/json' } });
  });
});

describe('assistant turns against real services', () => {
  const app = getTestApp();
  const workspaces = [];

  beforeEach(() => { replies = []; modelRequests = []; });
  afterAll(async () => {
    for (const id of workspaces) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
    jest.restoreAllMocks();
  });

  async function seedTenant() {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin);
    workspaces.push(workspace.id);
    const admin = { member, ...mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email }) };
    const other = await seedAdditionalMember(supabaseAdmin, workspace.id, { member: { role: 'member' } });
    const plain = { member: other.member, ...mockAuthenticatedRequest({ supabaseAdmin, userId: other.user.id, email: other.user.email }) };
    return { workspace, admin, plain };
  }

  const chat = (tenant, actor, message, conversationId = null) => request(app)
    .post(`/v1/workspaces/${tenant.workspace.id}/agent/chat`)
    .set('Authorization', actor.authHeader)
    .send({ message, conversation_id: conversationId, client_turn_id: randomUUID() });

  const toolResult = (requestIndex, name) => {
    const { messages } = modelRequests[requestIndex];
    const asked = messages.flatMap((m) => m.tool_calls || []).find((c) => c.function.name === name);
    return JSON.parse(messages.find((m) => m.role === 'tool' && m.tool_call_id === asked.id).content).data;
  };

  describe('saved conversations after a limit or a repair', () => {
    it('saves a turn that ends in a wrap-up because the read allowance ran out', async () => {
      const tenant = await seedTenant();
      replies = [
        toolReply(...Array.from({ length: 10 }, () => call('get_unread_count'))),
        toolReply(...Array.from({ length: 10 }, () => call('get_unread_count'))),
        textReply('Here is what I could check.'),
      ];
      const first = await chat(tenant, tenant.admin, 'Check everything');
      expect(first.body.error).toBeUndefined();
      expect(first.status).toBe(200);
      expect(first.body.data.text).toBe('Here is what I could check.');

      replies = [textReply('Still here.')];
      const second = await chat(tenant, tenant.admin, 'And now?', first.body.data.conversation_id);
      expect(second.status).toBe(200);
    });

    it('keeps the conversation usable after a write call is repaired', async () => {
      const tenant = await seedTenant();
      const { error } = await supabaseAdmin.from('notifications').insert(buildNotification({
        workspace_id: tenant.workspace.id, recipient_id: tenant.admin.member.id }));
      expect(error).toBeNull();
      replies = [
        toolReply(call('mark_all_notifications_read', '{')),
        toolReply(call('mark_all_notifications_read')),
      ];
      const first = await chat(tenant, tenant.admin, 'Mark all my notifications as read');
      expect(first.body.error).toBeUndefined();
      expect(first.status).toBe(200);
      expect(first.body.data.proposal).toMatchObject({ tool: 'mark_all_notifications_read' });
      const conversationId = first.body.data.conversation_id;

      replies = [textReply('Hello again.')];
      const second = await chat(tenant, tenant.admin, 'Thanks', conversationId);
      expect(second.body.error).toBeUndefined();
      expect(second.status).toBe(200);
      // The earlier card is still known to the next turn.
      expect(JSON.stringify(modelRequests.at(-1).messages)).toContain(first.body.data.proposal.id);
    });
  });

  describe('single-match selection', () => {
    it('drafts the card for the only unread notification without asking the user to pick', async () => {
      const tenant = await seedTenant();
      const note = buildNotification({ workspace_id: tenant.workspace.id, recipient_id: tenant.admin.member.id });
      expect((await supabaseAdmin.from('notifications').insert(note)).error).toBeNull();
      replies = [
        toolReply(call('select_target', { purpose: 'mark_notification_read' })),
        toolReply(call('mark_notification_read')),
      ];
      const res = await chat(tenant, tenant.admin, 'Mark that notification as read');
      expect(res.body.error).toBeUndefined();
      expect(res.body.data.proposal).toMatchObject({ tool: 'mark_notification_read', parameters: { notification_id: note.id } });
    });
  });

  describe('new read tools against the real database', () => {
    async function ask(tenant, actor, name, args) {
      replies = [toolReply(call(name, args)), textReply('Done.')];
      const res = await chat(tenant, actor, 'Question');
      expect(res.status).toBe(200);
      return toolResult(modelRequests.length - 1, name);
    }

    it('totals contributions by status and limits a member to their own', async () => {
      const tenant = await seedTenant();
      const { workspace, admin, plain } = tenant;
      const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: workspace.id, createdBy: admin.member.id });
      const entry = (contributor, amount, status, extra = {}) => seedLedgerEntry(supabaseAdmin, {
        workspace_id: workspace.id, container_id: container.id, recorded_by: admin.member.id, contributor_id: contributor,
        original_amount: amount, base_amount: amount, original_currency: 'NGN', status, ...extra,
      });
      await entry(admin.member.id, 100.10, 'confirmed');
      await entry(plain.member.id, 200.20, 'resolved');
      await entry(plain.member.id, 50, 'pending');
      await entry(plain.member.id, 25, 'reversed');
      await entry(plain.member.id, 999, 'confirmed', { entry_type: 'expense' });
      await entry(plain.member.id, 5, 'confirmed', { recorded_at: '2001-01-15T12:00:00.000Z' });

      const all = await ask(tenant, admin, 'get_contribution_report', { scope: 'workspace', period: 'this_month' });
      expect(all.totals.confirmed).toEqual({ count: 2, base_total: '300.30' });
      expect(all.totals.pending).toEqual({ count: 1, base_total: '50.00' });

      const own = await ask(tenant, plain, 'get_contribution_report', { scope: 'container', container_id: container.id });
      expect(own.visibility).toBe('own_entries_only');
      expect(own.totals.confirmed).toEqual({ count: 2, base_total: '205.20' });

      const old = await ask(tenant, plain, 'get_contribution_report', { scope: 'member', from: '2001-01-15', to: '2001-01-15' });
      expect(old.totals.confirmed).toEqual({ count: 1, base_total: '5.00' });
    });

    it('lists open tasks across live containers for the caller only', async () => {
      const tenant = await seedTenant();
      const { workspace, admin, plain } = tenant;
      const seed = async (overrides) => (await seedContainerWithParticipants(supabaseAdmin, {
        workspaceId: workspace.id, createdBy: admin.member.id, containerOverrides: { enable_tasks: true, ...overrides },
      })).container;
      const live = await seed({ name: 'Live event' });
      const gone = await seed({ name: 'Deleted event', deleted_at: new Date().toISOString() });
      const task = async (container, title, assignee, extra = {}) => {
        const { error } = await supabaseAdmin.from('container_tasks').insert({
          container_id: container.id, title, assigned_to: assignee, created_by: admin.member.id, ...extra,
        });
        expect(error).toBeNull();
      };
      await task(live, 'Undated', plain.member.id);
      await task(live, 'Due soon', plain.member.id, { due_date: '2030-01-02' });
      await task(live, 'Finished', plain.member.id, { status: 'completed' });
      await task(live, 'Someone else', admin.member.id);
      await task(gone, 'Hidden', plain.member.id);

      const mine = await ask(tenant, plain, 'list_my_tasks', {});
      expect(mine.tasks.map((t) => t.title)).toEqual(['Due soon', 'Undated']);
      expect(mine.tasks[0]).toMatchObject({ container_name: 'Live event', due_date: '2030-01-02' });
    });
  });

  describe('usage and member share', () => {
    afterEach(() => { delete process.env.AGENT_WORKSPACE_TOKEN_LIMIT; delete process.env.AGENT_MIN_TURN_TOKENS; });
    const usage = (tenant, actor) => request(app)
      .get(`/v1/workspaces/${tenant.workspace.id}/agent/usage`).set('Authorization', actor.authHeader);

    it('shows members their own use and admins the per-member list', async () => {
      const tenant = await seedTenant();
      process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '200000';
      replies = [textReply('Hi.')];
      expect((await chat(tenant, tenant.plain, 'Hello')).status).toBe(200);

      const own = await usage(tenant, tenant.plain);
      expect(own.status).toBe(200);
      expect(own.body.data.members).toBeUndefined();
      const all = await usage(tenant, tenant.admin);
      expect(all.body.data.members.map((m) => m.member_id)).toEqual([tenant.plain.member.id]);
    });

    it('refuses a member whose share is spent without blocking the others', async () => {
      const tenant = await seedTenant();
      // A share of 100 tokens cannot hold even one request.
      process.env.AGENT_WORKSPACE_TOKEN_LIMIT = '200000';
      process.env.AGENT_MIN_TURN_TOKENS = '100000';
      replies = [textReply('First.')];
      expect((await chat(tenant, tenant.plain, 'Hello')).status).toBe(200);
      const refused = await chat(tenant, tenant.plain, 'Again');
      expect(refused.status).toBe(429);
      expect(refused.body.error.code).toBe('AGENT_BUDGET_MEMBER_EXHAUSTED');
      replies = [textReply('Admin still fine.')];
      expect((await chat(tenant, tenant.admin, 'Hello')).status).toBe(200);
    });
  });

  describe('retention purge', () => {
    async function seedConversation(tenant, daysIdle, leaseUntil = null) {
      const at = new Date(Date.now() - daysIdle * 86400000).toISOString();
      const { data, error } = await supabaseAdmin.from('agent_conversations').insert({
        workspace_id: tenant.workspace.id, member_id: tenant.admin.member.id, user_id: tenant.admin.userId,
        title: `idle ${daysIdle}`, model_role: 'admin', last_message_at: at, lease_expires_at: leaseUntil,
        lease_token: leaseUntil ? randomUUID() : null, lease_mode: leaseUntil ? 'resume' : null,
      }).select('id').single();
      expect(error).toBeNull();
      return data.id;
    }
    const remaining = async (tenant) => (await supabaseAdmin.from('agent_conversations')
      .select('id').eq('workspace_id', tenant.workspace.id)).data.map((row) => row.id);

    it('deletes idle conversations and keeps recent or leased ones', async () => {
      const tenant = await seedTenant();
      const past = new Date(Date.now() - 60000).toISOString();
      const future = new Date(Date.now() + 600000).toISOString();
      await seedConversation(tenant, 100);
      await seedConversation(tenant, 100, past);
      const keptRecent = await seedConversation(tenant, 10);
      const keptLive = await seedConversation(tenant, 100, future);
      await purgeExpiredConversations({ days: 90 });
      expect((await remaining(tenant)).sort()).toEqual([keptRecent, keptLive].sort());
    });

    it('keeps a conversation whose turn starts between the scan and the delete', async () => {
      const tenant = await seedTenant();
      const id = await seedConversation(tenant, 100);
      const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
      await db.connect();
      let leased = 0;
      // Take the lease, as a new turn would, just before the delete is sent.
      const realFrom = supabaseAdmin.from.bind(supabaseAdmin);
      const spy = jest.spyOn(supabaseAdmin, 'from').mockImplementation((table) => {
        const builder = realFrom(table);
        const realDelete = builder.delete.bind(builder);
        builder.delete = (...args) => {
          const query = realDelete(...args);
          const send = query.then.bind(query);
          query.then = (resolve, reject) => db.query(`UPDATE public.agent_conversations
              SET lease_token = $2, lease_mode = 'resume', lease_expires_at = now() + interval '10 minutes'
              WHERE id = $1`, [id, randomUUID()])
            .then(({ rowCount }) => { leased += rowCount; return send(resolve, reject); }, reject);
          return query;
        };
        return builder;
      });
      try {
        await purgeExpiredConversations({ days: 90 });
        spy.mockRestore();
        expect(leased).toBe(1);
        expect(await remaining(tenant)).toEqual([id]);
      } finally {
        spy.mockRestore();
        await db.end();
      }
    });
  });
});
