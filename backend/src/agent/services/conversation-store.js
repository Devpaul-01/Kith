const { z } = require('zod');
const { AppError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { CONVERSATION_LIMITS, conversationReplySchema, selectionDisplaySchema } = require('../validators/conversation.validator');
const { selectionRequestSchema } = require('../validators/target-resolution.validator');
const { proposalSchema } = require('../validators/proposal.validator');

// Postgres (migrations/001_schema.sql, AGENT CONVERSATIONS) is the store of
// record. Every call goes through a service-role RPC that re-checks the owner,
// and every reply is parsed: nothing from the database is trusted blindly.

const unavailable = () => new AppError('Conversation history is unavailable. Please try again.', 503, 'AGENT_CONVERSATION_UNAVAILABLE');

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
// The client renders these, so stored JSON is re-validated on the way out too.
const summarySchema = z.object({
  id: uuid, title: z.string().min(1).max(CONVERSATION_LIMITS.titleChars), turn_count: z.number().int().min(0),
  created_at: timestamp, updated_at: timestamp, last_message_at: timestamp,
}).strict();
const messageSchema = z.object({
  id: uuid, seq: z.number().int().positive(), turn_id: uuid, role: z.enum(['user', 'assistant']),
  text: z.string().min(1).max(16000), created_at: timestamp,
  selection: selectionDisplaySchema.optional(),
  proposal: proposalSchema.optional(),
  selection_request: selectionRequestSchema.optional(),
}).strict();

const acquireSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('ready'), mode: z.enum(['create', 'resume']), conversation_id: uuid,
    model_history: z.array(z.unknown()), model_role: z.enum(['admin', 'member']),
    turn_count: z.number().int().min(0), last_selection_request: z.unknown().nullable(),
  }).strict(),
  z.object({ state: z.literal('replay'), conversation_id: uuid, turn_id: uuid, reply: conversationReplySchema }).strict(),
  z.object({ state: z.enum(['missing', 'busy', 'full', 'turn_conflict']) }).strict(),
]);
const commitSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('saved'), user_message_id: uuid, assistant_message_id: uuid,
    created_at: timestamp, turn_count: z.number().int().positive(),
  }).strict(),
  z.object({ state: z.enum(['lost', 'duplicate']) }).strict(),
]);
const listSchema = z.array(summarySchema).max(CONVERSATION_LIMITS.maxPageSize + 1);
const getSchema = z.object({
  conversation: summarySchema.extend({ busy: z.boolean() }).strict(),
  messages: z.array(messageSchema).max(CONVERSATION_LIMITS.maxPageSize + 1),
}).strict().nullable();

function defaultClient() {
  // Loaded lazily so importing this module never requires Supabase config.
  return require('../../config/supabase').supabaseAdmin;
}

function createConversationStore({ client = defaultClient, timeoutMs = CONVERSATION_LIMITS.storeTimeoutMs } = {}) {
  async function call(name, args, schema) {
    let result;
    try {
      result = await client().rpc(name, args).abortSignal(AbortSignal.timeout(timeoutMs));
    } catch (err) {
      logger.warn('Agent conversation store unavailable', { rpc: name, error: err?.name });
      throw unavailable();
    }
    if (result?.error) {
      logger.warn('Agent conversation store error', { rpc: name, code: result.error.code });
      throw unavailable();
    }
    if (!schema) return undefined;
    const parsed = schema.safeParse(result.data);
    if (!parsed.success) {
      logger.warn('Agent conversation store returned an invalid reply', { rpc: name });
      throw unavailable();
    }
    return parsed.data;
  }

  return Object.freeze({
    acquire: ({ owner, conversationId, token, title, role, clientTurnId, message, maxTurns = CONVERSATION_LIMITS.maxTurns }) => call(
      'agent_conversation_acquire', {
        p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId,
        p_conversation_id: conversationId, p_token: token, p_lease_seconds: CONVERSATION_LIMITS.leaseSeconds,
        p_title: title, p_role: role, p_client_turn_id: clientTurnId ?? null, p_message: message, p_max_turns: maxTurns,
      }, acquireSchema),
    commit: ({ owner, conversationId, token, history, role, turnId, clientTurnId, userText, selection, reply }) => call(
      'agent_conversation_commit', {
        p_conversation_id: conversationId, p_token: token, p_workspace_id: owner.workspaceId, p_member_id: owner.memberId,
        p_model_history: history, p_role: role, p_turn_id: turnId, p_client_turn_id: clientTurnId ?? null,
        p_user_text: userText, p_selection: selection ?? null, p_reply_text: reply.text,
        p_model_calls: reply.modelCalls, p_tool_calls: reply.toolCalls,
        p_proposal: reply.proposal ?? null, p_selection_request: reply.selection_request ?? null,
      }, commitSchema),
    release: ({ conversationId, token }) => call('agent_conversation_release', { p_conversation_id: conversationId, p_token: token }),
    list: ({ owner, limit, before }) => call('agent_conversation_list', {
      p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId, p_limit: limit,
      p_before_at: before?.at ?? null, p_before_id: before?.id ?? null,
    }, listSchema),
    get: ({ owner, conversationId, limit, beforeSeq }) => call('agent_conversation_get', {
      p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId,
      p_conversation_id: conversationId, p_limit: limit, p_before_seq: beforeSeq ?? null,
    }, getSchema),
    rename: ({ owner, conversationId, title }) => call('agent_conversation_rename', {
      p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId,
      p_conversation_id: conversationId, p_title: title,
    }, summarySchema.nullable()),
    remove: ({ owner, conversationId }) => call('agent_conversation_delete', {
      p_workspace_id: owner.workspaceId, p_member_id: owner.memberId, p_user_id: owner.userId,
      p_conversation_id: conversationId,
    }, z.boolean()),
  });
}

const conversationStore = createConversationStore();

module.exports = { createConversationStore, conversationStore };
