// In-memory double of src/agent/services/conversation-store.js. It mirrors the
// agent_conversation_* RPCs in migrations/001_schema.sql (owner checks, lease,
// replay, create-mode cleanup, keyset paging) so HTTP and loop tests exercise
// real conversation semantics without Postgres. The SQL itself is verified
// against Postgres separately (see tests/sql/agent-conversations.sql).
const { randomUUID } = require('crypto');

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const stripNulls = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined));

function createMemoryConversationStore({ now = () => Date.now() } = {}) {
  let conversations = new Map();
  let messages = [];
  let seq = 0;
  let clock = 0;
  const calls = [];
  const failures = new Map();
  // Strictly increasing timestamps keep keyset ordering deterministic.
  const stamp = () => new Date(Math.max(now(), clock + 1)).toISOString().replace('Z', '+00:00');
  const tick = () => { const value = stamp(); clock = Date.parse(value); return value; };
  const owns = (row, owner) => row && row.workspace_id === owner.workspaceId && row.member_id === owner.memberId
    && row.user_id === owner.userId;
  const leaseActive = (row) => row.lease_token !== null && row.lease_expires_at > now();
  const summary = (row) => ({
    id: row.id, title: row.title, turn_count: row.turn_count,
    created_at: row.created_at, updated_at: row.updated_at, last_message_at: row.last_message_at,
  });

  async function run(name, args, work) {
    calls.push({ name, args: clone(args) });
    const failure = failures.get(name);
    if (failure) {
      failures.delete(name);
      throw failure;
    }
    return clone(work());
  }

  const store = {
    acquire: (args) => run('acquire', args, () => {
      const { owner, conversationId, token, title, role, clientTurnId, message, maxTurns = 300 } = args;
      if (clientTurnId) {
        const user = messages.find((m) => m.workspace_id === owner.workspaceId && m.member_id === owner.memberId
          && m.client_turn_id === clientTurnId && m.role === 'user');
        if (user) {
          const row = conversations.get(user.conversation_id);
          if (!row || row.user_id !== owner.userId || (conversationId && user.conversation_id !== conversationId)
              || user.text !== message) return { state: 'turn_conflict' };
          const reply = messages.find((m) => m.conversation_id === user.conversation_id && m.turn_id === user.turn_id && m.role === 'assistant');
          if (!reply) return { state: 'turn_conflict' };
          return {
            state: 'replay', conversation_id: row.id, turn_id: user.turn_id,
            reply: stripNulls({ text: reply.text, modelCalls: reply.model_calls, toolCalls: reply.tool_calls,
              proposal: reply.proposal, selection_request: reply.selection_request }),
          };
        }
      }
      if (conversationId === null) {
        for (const [id, row] of conversations) {
          if (row.workspace_id === owner.workspaceId && row.member_id === owner.memberId && row.turn_count === 0
              && (row.lease_expires_at === null || row.lease_expires_at < now() - 3600000)) conversations.delete(id);
        }
        const created = tick();
        const row = {
          id: randomUUID(), workspace_id: owner.workspaceId, member_id: owner.memberId, user_id: owner.userId,
          title, model_history: [], model_role: role, turn_count: 0, version: 0,
          lease_token: token, lease_mode: 'create', lease_expires_at: now() + 600000,
          created_at: created, updated_at: created, last_message_at: created,
        };
        conversations.set(row.id, row);
        return { state: 'ready', mode: 'create', conversation_id: row.id, model_history: [], model_role: role,
          turn_count: 0, last_selection_request: null };
      }
      const row = conversations.get(conversationId);
      if (!owns(row, owner)) return { state: 'missing' };
      if (leaseActive(row)) return { state: 'busy' };
      if (row.turn_count >= maxTurns) return { state: 'full' };
      Object.assign(row, { lease_token: token, lease_mode: 'resume', lease_expires_at: now() + 600000 });
      const last = messages.filter((m) => m.conversation_id === row.id && m.role === 'assistant').at(-1);
      return { state: 'ready', mode: 'resume', conversation_id: row.id, model_history: row.model_history,
        model_role: row.model_role, turn_count: row.turn_count, last_selection_request: last?.selection_request ?? null };
    }),

    commit: (args) => run('commit', args, () => {
      const { owner, conversationId, token, history, role, turnId, clientTurnId, userText, selection, reply } = args;
      const row = conversations.get(conversationId);
      if (!row || row.workspace_id !== owner.workspaceId || row.member_id !== owner.memberId || row.lease_token !== token) {
        return { state: 'lost' };
      }
      if (clientTurnId && messages.some((m) => m.workspace_id === owner.workspaceId && m.member_id === owner.memberId
          && m.client_turn_id === clientTurnId && m.role === 'user')) return { state: 'duplicate' };
      if (messages.some((m) => m.conversation_id === conversationId && m.turn_id === turnId)) return { state: 'duplicate' };
      const at = tick();
      const base = { conversation_id: conversationId, workspace_id: owner.workspaceId, member_id: owner.memberId, turn_id: turnId, created_at: at };
      const user = { ...base, id: randomUUID(), seq: ++seq, role: 'user', text: userText, client_turn_id: clientTurnId ?? null,
        selection: selection ?? null, proposal: null, selection_request: null, model_calls: null, tool_calls: null };
      const assistant = { ...base, id: randomUUID(), seq: ++seq, role: 'assistant', text: reply.text, client_turn_id: null,
        selection: null, proposal: reply.proposal ?? null, selection_request: reply.selection_request ?? null,
        model_calls: reply.modelCalls, tool_calls: reply.toolCalls };
      messages.push(clone(user), clone(assistant));
      Object.assign(row, { model_history: clone(history), model_role: role, turn_count: row.turn_count + 1, version: row.version + 1,
        lease_token: null, lease_mode: null, lease_expires_at: null, updated_at: at, last_message_at: at });
      return { state: 'saved', user_message_id: user.id, assistant_message_id: assistant.id, created_at: at, turn_count: row.turn_count };
    }),

    release: (args) => run('release', args, () => {
      const row = conversations.get(args.conversationId);
      if (!row || row.lease_token !== args.token) return undefined;
      if (row.lease_mode === 'create' && row.turn_count === 0) conversations.delete(row.id);
      else Object.assign(row, { lease_token: null, lease_mode: null, lease_expires_at: null });
      return undefined;
    }),

    list: (args) => run('list', args, () => {
      const { owner, limit, before } = args;
      return [...conversations.values()]
        .filter((row) => owns(row, owner) && row.turn_count > 0)
        .filter((row) => !before || row.last_message_at < before.at || (row.last_message_at === before.at && row.id < before.id))
        .sort((a, b) => (b.last_message_at.localeCompare(a.last_message_at) || b.id.localeCompare(a.id)))
        .slice(0, limit + 1)
        .map(summary);
    }),

    get: (args) => run('get', args, () => {
      const { owner, conversationId, limit, beforeSeq } = args;
      const row = conversations.get(conversationId);
      if (!owns(row, owner)) return null;
      const page = messages.filter((m) => m.conversation_id === row.id && (beforeSeq == null || m.seq < beforeSeq))
        .sort((a, b) => b.seq - a.seq).slice(0, limit + 1)
        .map((m) => stripNulls({ id: m.id, seq: m.seq, turn_id: m.turn_id, role: m.role, text: m.text,
          selection: m.selection, proposal: m.proposal, selection_request: m.selection_request, created_at: m.created_at }));
      return { conversation: { ...summary(row), busy: leaseActive(row) }, messages: page };
    }),

    rename: (args) => run('rename', args, () => {
      const row = conversations.get(args.conversationId);
      if (!owns(row, args.owner) || row.turn_count === 0) return null;
      Object.assign(row, { title: args.title, updated_at: tick() });
      return summary(row);
    }),

    remove: (args) => run('remove', args, () => {
      const row = conversations.get(args.conversationId);
      if (!owns(row, args.owner)) return false;
      conversations.delete(row.id);
      messages = messages.filter((m) => m.conversation_id !== row.id);
      return true;
    }),
  };

  // Not frozen, so tests can jest.spyOn individual operations.
  return {
    ...store,
    // Test controls.
    calls,
    failNext(name, error) {
      const { AppError } = require('../../src/utils/errors');
      failures.set(name, error ?? new AppError('Conversation history is unavailable. Please try again.', 503, 'AGENT_CONVERSATION_UNAVAILABLE'));
    },
    rows: () => clone([...conversations.values()]),
    messages: () => clone(messages),
    row: (id) => clone(conversations.get(id)),
    patch(id, values) { Object.assign(conversations.get(id), clone(values)); },
    reset() {
      conversations = new Map(); messages = []; seq = 0; calls.length = 0; failures.clear();
    },
  };
}

module.exports = { createMemoryConversationStore };
