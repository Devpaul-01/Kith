const { providerConfigSchema } = require('../validators/chat-wire.validator');
const { createChatCompletionsProvider } = require('./chat-completions.provider');

// Gemini 3 models reject (HTTP 400) a request whose history holds a function
// call without a thought signature. Calls made by another provider, or by the
// server itself such as the initial context read, never have one, and the
// adapter does not keep the signatures Gemini returns. Mark every call with
// Google's documented placeholder that skips the check. This trades some
// multi-step reasoning quality for working tool calls; 2.5-family models
// ignore it.
const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';

function withThoughtSignatures(messages) {
  return messages.map((message) => (message.role === 'assistant' && message.tool_calls
    ? {
      ...message,
      tool_calls: message.tool_calls.map((call) => ({
        ...call,
        extra_content: { google: { thought_signature: SKIP_THOUGHT_SIGNATURE } },
      })),
    }
    : message));
}

// Gemini's OpenAI-compatible endpoint. The URL is fixed in code, never taken
// from configuration or chat data.
const GEMINI_SPEC = Object.freeze({
  name: 'gemini',
  label: 'Gemini',
  url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  configSchema: providerConfigSchema(),
  quirks: Object.freeze({ lenientToolCalls: true, lenientUsage: true }),
  prepareMessages: withThoughtSignatures,
  // Only widely supported fields are sent. temperature is left to the model's
  // default because Google advises against lowering it for Gemini 3, and
  // reasoning, thinking and vendor fields are never requested.
  buildBody: ({ model, messages, tools, stream, maxCompletionTokens }) => ({
    model,
    messages,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    stream,
    max_tokens: maxCompletionTokens,
  }),
});

/** Server-only factory. The model and credentials never come from chat data. */
function createGeminiProvider({
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL,
  timeoutMs = process.env.GEMINI_TIMEOUT_MS ?? 30000,
  maxCompletionTokens = process.env.GEMINI_MAX_COMPLETION_TOKENS ?? 2048,
  fetchImpl = globalThis.fetch,
  budget,
} = {}) {
  return createChatCompletionsProvider(GEMINI_SPEC, { apiKey, model, timeoutMs, maxCompletionTokens, fetchImpl, budget });
}

module.exports = { createGeminiProvider, withThoughtSignatures };
