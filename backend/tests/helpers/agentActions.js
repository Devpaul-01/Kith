// Drives one reviewed assistant action over real HTTP, Postgres and Redis.
// Only Gemini's chat endpoint is faked: each test queues the model's replies.
const { randomUUID } = require('crypto');
const request = require('supertest');
const { supabaseAdmin } = require('../../src/config/supabase');
const { mockAuthenticatedRequest } = require('./authHelper');
const { seedWorkspaceWithAdmin, seedAdditionalMember, cleanupWorkspace } = require('./dbHelper');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

function agentHarness(app) {
  const realFetch = global.fetch;
  const workspaces = [];
  let replies = [];
  let counter = 0;
  const call = (name, args = {}) => ({ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: [{ id: `call_${(counter += 1)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } });
  const say = (content) => ({ finish_reason: 'stop', message: { role: 'assistant', content } });

  beforeAll(() => {
    process.env.GEMINI_API_KEY = 'test-key-not-used';
    process.env.GEMINI_MODEL = 'scripted-test-model';
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      if (String(input?.url ?? input) !== GEMINI_URL) return realFetch(input, init);
      const next = replies.shift();
      if (!next) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify({ choices: [{ index: 0, ...next }],
        usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 } }), { headers: { 'Content-Type': 'application/json' } });
    });
  });
  beforeEach(() => { replies = []; });
  afterAll(async () => {
    for (const id of workspaces) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
    jest.restoreAllMocks();
  });

  async function seedTenant() {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin);
    workspaces.push(workspace.id);
    const admin = { member, ...mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email }) };
    const addMember = async (overrides = {}) => {
      const other = await seedAdditionalMember(supabaseAdmin, workspace.id, { member: { role: 'member', ...overrides } });
      return { member: other.member, ...(other.user
        ? mockAuthenticatedRequest({ supabaseAdmin, userId: other.user.id, email: other.user.email }) : {}) };
    };
    return { workspace, admin, addMember };
  }

  const base = (tenant) => `/v1/workspaces/${tenant.workspace.id}/agent`;
  const chat = (tenant, actor, message, extra = {}) => request(app).post(`${base(tenant)}/chat`)
    .set('Authorization', actor.authHeader)
    .send({ message, conversation_id: null, client_turn_id: randomUUID(), ...extra });
  const decide = (tenant, actor, proposalId, decision = 'approve') => request(app)
    .post(`${base(tenant)}/proposals/${proposalId}/${decision}`).set('Authorization', actor.authHeader).send({});

  /** The model picks the target (when the action has one), then calls the write tool. */
  async function propose(tenant, { tool, target, args = {}, actor = tenant.admin, message = 'Please do it' }) {
    replies = [...(target ? [call('select_target', { purpose: tool, ...target })] : []), call(tool, args), say('Done.')];
    return chat(tenant, actor, message);
  }

  return { supabaseAdmin, seedTenant, propose, chat, decide, call, say, queue: (...next) => { replies = next; } };
}

module.exports = { agentHarness };
