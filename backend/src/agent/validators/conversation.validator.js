const { z } = require('zod');
const { READ_TURN_LIMITS, providerToolCallSchema } = require('./read-turn.validator');
const { proposalSchema } = require('./proposal.validator');
const { selectionRequestSchema } = require('./target-resolution.validator');

const CONVERSATION_LIMITS = Object.freeze({
  turns: 12, // Completed turns replayed to the model; display history keeps every turn.
  maxTurns: 300, // Saved turns per conversation before the user must start a new one.
  titleChars: 80,
  leaseSeconds: 10 * 60, // An abandoned turn cannot lock a conversation forever.
  storeTimeoutMs: 5000,
  pageSize: 50,
  maxPageSize: 100,
  listPageSize: 20,
});

const userMessageSchema = z.object({
  role: z.literal('user'),
  content: z.string().min(1).max(READ_TURN_LIMITS.messageChars).refine((value) => Boolean(value.trim())),
}).strict();
const assistantMessageSchema = z.object({
  role: z.literal('assistant'),
  content: z.string().min(1).max(READ_TURN_LIMITS.replyChars).refine((value) => Boolean(value.trim())),
}).strict();
const assistantCallsSchema = z.object({
  role: z.literal('assistant'),
  content: z.string().max(READ_TURN_LIMITS.replyChars).nullable(),
  tool_calls: z.array(z.object({
    id: providerToolCallSchema.shape.id,
    type: z.literal('function'),
    function: z.object({
      name: providerToolCallSchema.shape.name,
      arguments: providerToolCallSchema.shape.arguments,
    }).strict(),
  }).strict()).min(1).max(READ_TURN_LIMITS.toolCalls),
}).strict();
const toolMessageSchema = z.object({
  role: z.literal('tool'),
  tool_call_id: providerToolCallSchema.shape.id,
  content: z.string().max(READ_TURN_LIMITS.toolResultBytes).refine((value) => {
    if (Buffer.byteLength(value, 'utf8') > READ_TURN_LIMITS.toolResultBytes) return false;
    try {
      const envelope = JSON.parse(value);
      return envelope?.kind === 'untrusted_tool_result' && Object.hasOwn(envelope, 'data')
        && Object.keys(envelope).length === 2;
    } catch { return false; }
  }, 'Invalid tool result envelope'),
}).strict();

// Store only completed turns. Incomplete calls and system/developer messages
// can never be restored into a later request, even from a corrupt stored record.
const turnSchema = z.array(z.union([
  userMessageSchema, assistantMessageSchema, assistantCallsSchema, toolMessageSchema,
])).min(4).max(2 + READ_TURN_LIMITS.toolCalls * 2).refine((messages) => {
  if (messages[0]?.role !== 'user' || messages.at(-1)?.role !== 'assistant' || messages.at(-1).tool_calls) return false;
  const ids = new Set();
  let index = 1;
  while (index < messages.length - 1) {
    const message = messages[index++];
    if (message.role !== 'assistant' || !message.tool_calls) return false;
    for (const call of message.tool_calls) {
      if (ids.has(call.id)) return false;
      ids.add(call.id);
      const result = messages[index++];
      if (result?.role !== 'tool' || result.tool_call_id !== call.id) return false;
    }
  }
  return index === messages.length - 1 && ids.size <= READ_TURN_LIMITS.toolCalls;
}, 'Invalid completed conversation turn');

const historySchema = z.array(turnSchema).max(CONVERSATION_LIMITS.turns)
  .refine((turns) => Buffer.byteLength(JSON.stringify(turns), 'utf8') <= READ_TURN_LIMITS.conversationBytes,
    'Conversation history is too large');
const conversationReplySchema = z.object({
  text: assistantMessageSchema.shape.content,
  modelCalls: z.number().int().min(1).max(READ_TURN_LIMITS.modelCalls),
  toolCalls: z.number().int().min(1).max(READ_TURN_LIMITS.toolCalls),
  proposal: proposalSchema.optional(),
  // A select_target "choose" outcome ends the turn with server-built candidates.
  selection_request: selectionRequestSchema.optional(),
}).strict().refine((reply) => !(reply.proposal && reply.selection_request), 'A reply has one card at most');
const conversationResultSchema = z.object({
  reply: conversationReplySchema,
  history: historySchema,
}).strict().refine(({ reply, history }) => history.length > 0 && history.at(-1)?.at(-1)?.content === reply.text,
  'Conversation reply does not match its history');

// Display rows are what the user saw: their text, an optional chosen candidate,
// and the assistant reply with its card. Tool arguments and results stay in the
// model history and never reach the client.
const selectionDisplaySchema = z.object({
  field: selectionRequestSchema.shape.selected_field,
  title: z.string().min(1).max(200),
  subtitle: z.string().max(300).nullable(),
}).strict();
const conversationTitleSchema = z.string().trim().min(1).max(CONVERSATION_LIMITS.titleChars)
  .refine((value) => !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value), 'Title contains unsupported characters');

module.exports = {
  CONVERSATION_LIMITS, historySchema, conversationReplySchema, conversationResultSchema,
  selectionDisplaySchema, conversationTitleSchema,
};
