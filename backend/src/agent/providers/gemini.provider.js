const { providerConfigSchema } = require('../validators/chat-wire.validator');
const { createChatCompletionsProvider } = require('./chat-completions.provider');

// Gemini's OpenAI-compatible endpoint. The URL is fixed in code, never taken
// from configuration or chat data.
const GEMINI_SPEC = Object.freeze({
  name: 'gemini',
  label: 'Gemini',
  url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  configSchema: providerConfigSchema(),
  quirks: Object.freeze({ lenientToolCalls: true, lenientUsage: true }),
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

module.exports = { createGeminiProvider };
