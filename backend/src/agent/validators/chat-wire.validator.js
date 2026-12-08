const { z } = require('zod');
const { READ_TURN_LIMITS, providerToolCallSchema } = require('./read-turn.validator');
const { tokenCount, tokenUsageSchema, providerTraceSchema } = require('./provider-metadata.validator');

const CHAT_LIMITS = Object.freeze({
  requestBytes: 384 * 1024, // Conversation bytes plus tool definitions and framing.
  responseBytes: 256 * 1024,
  streamBytes: 2 * 1024 * 1024, // Includes SSE framing, not only the completion.
  tools: 128,
  messages: READ_TURN_LIMITS.providerMessages,
});

/**
 * Server-owned provider settings. rejectModel lets an adapter refuse model
 * names it must not run; it never reads chat data.
 */
function providerConfigSchema({ rejectModel = () => false } = {}) {
  return z.object({
    apiKey: z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/),
    model: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
      .refine((model) => !rejectModel(model)),
    timeoutMs: z.coerce.number().int().min(1).max(60000),
    maxCompletionTokens: z.coerce.number().int().min(1).max(8192),
  }).strict();
}

const toolDefinitionsSchema = z.array(z.object({
  name: providerToolCallSchema.shape.name,
  description: z.string().min(1).max(4096),
  parameterSchema: z.instanceof(z.ZodType),
}).strict()).max(CHAT_LIMITS.tools).refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, {
  message: 'Tool names must be unique',
});

const wireToolCallSchema = z.object({
  id: providerToolCallSchema.shape.id,
  type: z.literal('function'),
  function: z.object({
    name: providerToolCallSchema.shape.name,
    arguments: providerToolCallSchema.shape.arguments,
  }).strict(),
}).strict();

const content = z.string().max(READ_TURN_LIMITS.conversationBytes);
const messageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: content.min(1) }).strict(),
  z.object({ role: z.literal('user'), content: content.min(1) }).strict(),
  z.object({
    role: z.literal('assistant'), content: content.nullable(),
    tool_calls: z.array(wireToolCallSchema).max(READ_TURN_LIMITS.toolCalls).optional(),
  }).strict(),
  z.object({ role: z.literal('tool'), content: content.min(1), tool_call_id: providerToolCallSchema.shape.id }).strict(),
]);

const chatRequestSchema = z.object({
  messages: z.array(messageSchema).min(1).max(CHAT_LIMITS.messages),
  tools: toolDefinitionsSchema.default([]),
  trace: providerTraceSchema.optional(),
}).strict();

// Parse usage separately so even a rejected completion retains reported usage.
const chatUsageSchema = z.object({
  prompt_tokens: tokenCount, completion_tokens: tokenCount, total_tokens: tokenCount,
}).transform((usage) => ({
  promptTokens: usage.prompt_tokens,
  completionTokens: usage.completion_tokens,
  totalTokens: usage.total_tokens,
})).pipe(tokenUsageSchema).nullish();

const chatResponseSchema = z.object({
  choices: z.array(z.object({
    index: z.literal(0),
    finish_reason: z.enum(['stop', 'tool_calls', 'length']),
    message: z.object({
      role: z.literal('assistant'),
      content: z.string().max(READ_TURN_LIMITS.replyChars).nullish(),
      refusal: z.string().max(READ_TURN_LIMITS.replyChars).nullish(),
      tool_calls: z.array(wireToolCallSchema).max(READ_TURN_LIMITS.toolCalls).nullish(),
      // Deprecated or provider-executed tools are not part of this adapter.
      function_call: z.null().optional(),
      executed_tools: z.array(z.unknown()).max(0).nullish(),
    }),
  })).length(1),
});

const chatStreamChunkSchema = z.object({
  choices: z.array(z.object({
    index: z.literal(0),
    finish_reason: z.enum(['stop', 'tool_calls', 'length']).nullish(),
    delta: z.object({
      role: z.literal('assistant').optional(),
      content: z.string().max(READ_TURN_LIMITS.replyChars).nullish(),
      refusal: z.string().max(READ_TURN_LIMITS.replyChars).nullish(),
      tool_calls: z.array(z.object({
        index: z.number().int().min(0).max(READ_TURN_LIMITS.toolCalls - 1),
        id: providerToolCallSchema.shape.id.optional(),
        type: z.literal('function').optional(),
        function: z.object({
          name: z.string().max(64).optional(),
          arguments: z.string().max(READ_TURN_LIMITS.argumentChars).optional(),
        }).strict().optional(),
      }).strict()).max(READ_TURN_LIMITS.toolCalls).nullish(),
      function_call: z.null().optional(),
      executed_tools: z.array(z.unknown()).max(0).nullish(),
    }),
  })).max(1),
  error: z.never().optional(),
  executed_tools: z.array(z.unknown()).max(0).nullish(),
  x_groq: z.object({ error: z.null().optional() }).nullish(),
});

module.exports = { CHAT_LIMITS, providerConfigSchema, toolDefinitionsSchema, chatRequestSchema, chatResponseSchema, chatUsageSchema, chatStreamChunkSchema };
