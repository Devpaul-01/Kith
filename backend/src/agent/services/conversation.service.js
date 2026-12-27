const { randomUUID } = require('crypto');
const { z } = require('zod');
const { AppError, ValidationError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { assertNotCancelled } = require('../utils/cancellation');
const { assertAgentContext } = require('./context.service');
const { conversationStore } = require('./conversation-store');
const {
  CONVERSATION_LIMITS, historySchema, conversationResultSchema, selectionDisplaySchema,
} = require('../validators/conversation.validator');
const { selectionRequestSchema } = require('../validators/target-resolution.validator');
const { extractProposalReferences } = require('./proposal-history.service');
const { getAvailableTools } = require('./tool-registry.service');
const { definitions: proposalDefinitions } = require('./proposal-registry.service');
const { selectTargetDefinition } = require('../validators/target-resolution.validator');

const unavailable = () => new AppError('Conversation history is unavailable. Please try again.', 503, 'AGENT_CONVERSATION_UNAVAILABLE');
const missing = () => new AppError('Conversation not found. Start a new conversation.', 404, 'AGENT_CONVERSATION_NOT_FOUND');

/** First-message title: whitespace collapsed, cut at a word boundary. */
function deriveTitle(message) {
  const text = String(message).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const max = CONVERSATION_LIMITS.titleChars;
  const chars = [...text];
  if (chars.length === 0) return 'New conversation';
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space >= max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(typeof value === 'string' ? value.toLowerCase() : value);
}

/**
 * The label shown on the user's message when they tapped a candidate. It is
 * taken from the server-built list the previous reply showed, never from
 * client text; a selection that was not on that list gets no label.
 */
function selectionDisplay(lastRequest, selectionInput) {
  const request = selectionRequestSchema.safeParse(lastRequest);
  if (!request.success || !selectionInput) return null;
  const field = request.data.selected_field;
  if (!Object.hasOwn(selectionInput, field)) return null;
  const submitted = canonical(selectionInput[field]);
  const match = request.data.candidates.find((candidate) => canonical(candidate.selection) === submitted);
  if (!match) return null;
  return selectionDisplaySchema.parse({ field, title: match.title, subtitle: match.subtitle });
}

/**
 * Whether saved model history can be replayed. Damaged history is left behind so
 * the conversation keeps working; it is never repaired or trusted, so a damaged
 * record cannot produce or forge a proposal receipt.
 */
function replayableHistory(history, context) {
  const parsed = historySchema.safeParse(history);
  if (!parsed.success) return null;
  const known = new Set([
    'get_my_context', selectTargetDefinition.name,
    ...getAvailableTools(context).map((tool) => tool.name),
    ...proposalDefinitions.map((definition) => definition.name),
  ]);
  if (parsed.data.flat().some((message) => (message.tool_calls || []).some((call) => !known.has(call.function.name)))) return null;
  try { extractProposalReferences(parsed.data); } catch { return null; }
  return parsed.data;
}

function ownerOf(context) {
  return Object.freeze({ workspaceId: context.workspace.id, memberId: context.member.id, userId: context.userId });
}

/**
 * Run one durable conversation turn. The lease serializes turns per
 * conversation; the model history and both display messages are committed
 * together only if this request still holds the lease. A retry that reuses
 * client_turn_id replays the saved reply without calling the model again.
 */
async function runConversationTurn({
  context, conversationId, clientTurnId, message, selectionInput, resolveSelections, runTurn, onEvent, signal, store = conversationStore,
} = {}) {
  assertAgentContext(context);
  assertNotCancelled(signal);
  const input = z.object({
    conversationId: z.string().uuid().nullable(),
    clientTurnId: z.string().uuid().optional(),
    message: z.string().trim().min(1),
  }).safeParse({ conversationId, clientTurnId, message });
  if (!input.success) throw new ValidationError('Invalid conversation request');
  if (typeof runTurn !== 'function' || !store) throw unavailable();

  const owner = ownerOf(context);
  const role = context.member.role;
  const token = randomUUID();
  const requestedId = input.data.conversationId?.toLowerCase() ?? null;
  const turnClientId = input.data.clientTurnId?.toLowerCase();
  const trace = {
    requestId: context.requestId, conversationId: requestedId, workspaceId: owner.workspaceId,
    actorUserId: owner.userId, actorMemberId: owner.memberId,
  };
  let lease = null;
  let committed = false;

  try {
    const admission = await store.acquire({
      owner, conversationId: requestedId, token, title: deriveTitle(input.data.message), role,
      clientTurnId: turnClientId, message: input.data.message,
    });
    if (admission.state === 'replay') {
      trace.conversationId = admission.conversation_id;
      if (onEvent) {
        await onEvent({ type: 'turn_started', data: {
          conversation_id: admission.conversation_id, turn_id: admission.turn_id, client_turn_id: turnClientId ?? null, replayed: true,
        } });
      }
      logger.info('Agent conversation turn replayed', { ...trace, turnId: admission.turn_id });
      return { ...admission.reply, conversation_id: admission.conversation_id, turn_id: admission.turn_id, replayed: true };
    }
    if (admission.state === 'missing') throw missing();
    if (admission.state === 'busy') {
      throw new AppError('A reply is already in progress for this conversation. Please wait.', 409, 'AGENT_CONVERSATION_BUSY');
    }
    if (admission.state === 'full') {
      throw new AppError('This conversation is full. Start a new conversation to continue.', 422, 'AGENT_CONVERSATION_FULL');
    }
    if (admission.state === 'turn_conflict') {
      throw new AppError('This message ID was already used for a different message.', 409, 'AGENT_TURN_CONFLICT');
    }
    if (admission.state !== 'ready') throw unavailable();
    lease = { conversationId: admission.conversation_id, mode: admission.mode };
    trace.conversationId = lease.conversationId;

    // A role change alters which tools and cards are allowed, so the model
    // starts fresh; the user's display history is kept. Stored history that
    // no longer validates is treated the same way rather than locking the
    // conversation.
    let history = [];
    if (admission.model_role === role) {
      const usable = replayableHistory(admission.model_history, context);
      if (usable) history = usable;
      else logger.warn('Agent conversation model history reset', { ...trace, reason: 'invalid' });
    } else if (admission.model_history.length > 0) {
      logger.info('Agent conversation model history reset', { ...trace, reason: 'role_changed' });
    }

    // Only a turn that will actually run checks its selections. This happens
    // before turn_started, so a failure is still an ordinary pre-stream error,
    // and the lease is released below.
    if (resolveSelections) {
      assertNotCancelled(signal);
      await resolveSelections();
      assertNotCancelled(signal);
    }

    const turnId = randomUUID();
    if (onEvent) {
      await onEvent({ type: 'turn_started', data: {
        conversation_id: lease.conversationId, turn_id: turnId, client_turn_id: turnClientId ?? null, replayed: false,
      } });
    }
    const selection = selectionDisplay(admission.last_selection_request, selectionInput);

    assertNotCancelled(signal);
    const output = conversationResultSchema.safeParse(await runTurn({ history, conversationId: lease.conversationId, turnId }));
    assertNotCancelled(signal);
    if (!output.success) {
      logger.warn('Agent conversation turn produced an invalid result', { ...trace, turnId });
      throw unavailable();
    }
    const { reply } = output.data;
    const saved = await store.commit({
      owner, conversationId: lease.conversationId, token, history: output.data.history, role, turnId,
      clientTurnId: turnClientId, userText: input.data.message, selection, reply,
    });
    if (saved.state === 'duplicate') {
      throw new AppError('This message was already sent. Reload the conversation.', 409, 'AGENT_TURN_CONFLICT');
    }
    if (saved.state !== 'saved') {
      throw new AppError('This conversation changed or was deleted. Reload it and try again.', 409, 'AGENT_CONVERSATION_CONFLICT');
    }
    committed = true;
    logger.info('Agent conversation turn saved', { ...trace, turnId, turnCount: saved.turn_count });
    return { ...reply, conversation_id: lease.conversationId, turn_id: turnId };
  } catch (err) {
    logger.warn('Agent conversation turn failed', { ...trace, errorCode: err.code });
    throw err;
  } finally {
    if (lease && !committed) {
      try { await store.release({ conversationId: lease.conversationId, token }); } catch {
        // Do not hide the original failure. The lease expiry bounds abandoned turns.
        logger.warn('Agent conversation lease release unavailable', trace);
      }
    }
  }
}

module.exports = { runConversationTurn, deriveTitle, selectionDisplay };
