const { createGeminiProvider } = require('./gemini.provider');
const { createMistralProvider } = require('./mistral.provider');
const { createGroqProvider } = require('./groq.provider');
const { createFallbackProvider } = require('./fallback.provider');
const { providerError } = require('./provider-errors');

const DEFAULT_PROVIDERS = 'gemini,mistral';

// Each provider is used only when its API key is set, so the list can name a
// provider whose key has not been added yet. A key that is set with the rest
// of that provider's settings missing or invalid is still a configuration error.
const PROVIDERS = Object.freeze({
  gemini: { keyVariable: 'GEMINI_API_KEY', create: createGeminiProvider },
  mistral: { keyVariable: 'MISTRAL_API_KEY', create: createMistralProvider },
  groq: { keyVariable: 'GROQ_API_KEY', create: createGroqProvider },
});

/** AGENT_PROVIDERS is an ordered, comma-separated list: first is primary. */
function providerOrder(value) {
  const names = (value?.trim() ? value : DEFAULT_PROVIDERS)
    .split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0 || new Set(names).size !== names.length
      || names.some((name) => !Object.hasOwn(PROVIDERS, name))) {
    throw providerError('AGENT_PROVIDER_CONFIGURATION');
  }
  return names;
}

/**
 * The one place the agent chooses its model providers. Callers pass only the
 * workspace budget; credentials, models and order come from server
 * configuration. With several providers configured, later ones are fallbacks.
 */
function createAgentProvider({ budget } = {}) {
  const entries = providerOrder(process.env.AGENT_PROVIDERS)
    .filter((name) => process.env[PROVIDERS[name].keyVariable]?.trim())
    .map((name) => ({ name, provider: PROVIDERS[name].create({ budget }) }));
  if (entries.length === 0) throw providerError('AGENT_PROVIDER_CONFIGURATION');
  return createFallbackProvider(entries);
}

module.exports = { createAgentProvider };
