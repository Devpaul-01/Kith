const { createGroqProvider } = require('./groq.provider');

/**
 * The one place the agent chooses its model provider. Callers pass only the
 * workspace budget; credentials and models come from server configuration.
 */
function createAgentProvider({ budget } = {}) {
  return createGroqProvider({ budget });
}

module.exports = { createAgentProvider };
