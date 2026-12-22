const { createGeminiProvider } = require('./gemini.provider');

/**
 * The one place the agent chooses its model provider, which is Gemini. Callers
 * pass only the workspace budget; the credential and model come from server
 * configuration (GEMINI_API_KEY and GEMINI_MODEL, both required).
 */
function createAgentProvider({ budget } = {}) {
  return createGeminiProvider({ budget });
}

module.exports = { createAgentProvider };
