const { createHash } = require('crypto');
const { providerConfigSchema } = require('../validators/chat-wire.validator');
const { createChatCompletionsProvider } = require('./chat-completions.provider');

/**
 * Mistral only accepts tool call IDs of exactly nine letters or digits, while
 * other providers (and the read loop's renamed history) use longer IDs. Map
 * every ID in the request to a stable nine-character one so a call and its
 * result still match. The mapping is per request and never leaves the adapter.
 */
function toMistralToolCallIds(messages) {
  const mapped = new Map();
  const used = new Set();
  const idFor = (original) => {
    if (!mapped.has(original)) {
      const digest = createHash('sha256').update(original).digest('hex');
      let id = digest.slice(0, 9);
      for (let start = 1; used.has(id) && start + 9 <= digest.length; start += 1) id = digest.slice(start, start + 9);
      used.add(id);
      mapped.set(original, id);
    }
    return mapped.get(original);
  };
  return messages.map((message) => {
    if (message.role === 'assistant' && message.tool_calls) {
      return { ...message, tool_calls: message.tool_calls.map((call) => ({ ...call, id: idFor(call.id) })) };
    }
    if (message.role === 'tool') return { ...message, tool_call_id: idFor(message.tool_call_id) };
    return message;
  });
}

const MISTRAL_SPEC = Object.freeze({
  name: 'mistral',
  label: 'Mistral',
  url: 'https://api.mistral.ai/v1/chat/completions',
  configSchema: providerConfigSchema(),
  // Streamed tool calls may omit `type`; everything else follows the standard.
  quirks: Object.freeze({ lenientToolCalls: true }),
  prepareMessages: toMistralToolCallIds,
  buildBody: ({ model, messages, tools, stream, maxCompletionTokens }) => ({
    model,
    messages,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    stream,
    temperature: 0,
    max_tokens: maxCompletionTokens,
  }),
});

/** Server-only factory. The model and credentials never come from chat data. */
function createMistralProvider({
  apiKey = process.env.MISTRAL_API_KEY,
  model = process.env.MISTRAL_MODEL,
  timeoutMs = process.env.MISTRAL_TIMEOUT_MS ?? 30000,
  maxCompletionTokens = process.env.MISTRAL_MAX_COMPLETION_TOKENS ?? 2048,
  fetchImpl = globalThis.fetch,
  budget,
} = {}) {
  return createChatCompletionsProvider(MISTRAL_SPEC, { apiKey, model, timeoutMs, maxCompletionTokens, fetchImpl, budget });
}

module.exports = { createMistralProvider, toMistralToolCallIds };
