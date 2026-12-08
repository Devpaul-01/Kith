const { groqConfigSchema } = require('../validators/groq.validator');
const { createChatCompletionsProvider } = require('./chat-completions.provider');

const GROQ_SPEC = Object.freeze({
  name: 'groq',
  label: 'Groq',
  url: 'https://api.groq.com/openai/v1/chat/completions',
  configSchema: groqConfigSchema,
  buildBody: ({ model, messages, tools, stream, maxCompletionTokens }) => ({
    model,
    messages,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    disable_tool_validation: false,
    stream,
    n: 1,
    temperature: 0,
    max_completion_tokens: maxCompletionTokens,
  }),
});

/** Server-only factory. The model and credentials never come from chat data. */
function createGroqProvider({
  apiKey = process.env.GROQ_API_KEY,
  model = process.env.GROQ_MODEL,
  timeoutMs = process.env.GROQ_TIMEOUT_MS ?? 30000,
  maxCompletionTokens = process.env.GROQ_MAX_COMPLETION_TOKENS ?? 2048,
  fetchImpl = globalThis.fetch,
  budget,
} = {}) {
  return createChatCompletionsProvider(GROQ_SPEC, { apiKey, model, timeoutMs, maxCompletionTokens, fetchImpl, budget });
}

module.exports = { createGroqProvider };
