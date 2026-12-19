const logger = require('../../utils/logger');
const { providerError } = require('./provider-errors');

// Failures of the provider itself, where another provider may succeed with
// the same request. Cancellation, size and budget limits, truncated replies and
// badly shaped tool calls are about the request or the workspace, so they are
// reported as they are.
const FALLBACK_CODES = new Set([
  'AGENT_PROVIDER_UNAVAILABLE',
  'AGENT_PROVIDER_RATE_LIMITED',
  'AGENT_PROVIDER_TIMEOUT',
  'AGENT_INVALID_RESPONSE',
]);

/**
 * Try providers in order and return the first answer. entries is a non-empty
 * array of { name, provider }. Each provider reserves and settles its own
 * budget. A failed attempt that received no response releases its hold, so
 * the retry reserves again without double charging the workspace.
 *
 * Once any text has been streamed to the client the turn cannot be replayed on
 * another provider without duplicating it, so the error is reported instead.
 */
function createFallbackProvider(entries) {
  if (!Array.isArray(entries) || entries.length === 0
      || entries.some((entry) => typeof entry?.provider?.chat !== 'function' || typeof entry.name !== 'string')) {
    throw providerError('AGENT_PROVIDER_CONFIGURATION');
  }
  if (entries.length === 1) return entries[0].provider;

  return Object.freeze({
    async chat(request, { onText, signal } = {}) {
      let streamed = false;
      const controls = {
        signal,
        ...(onText ? { onText: async (delta) => { streamed = true; return onText(delta); } } : {}),
      };
      for (let index = 0; ; index += 1) {
        const { name, provider } = entries[index];
        try {
          return await provider.chat(request, controls);
        } catch (err) {
          const next = entries[index + 1];
          if (!next || streamed || signal?.aborted || !FALLBACK_CODES.has(err?.code)) throw err;
          logger.warn('Agent provider failed; trying the next provider', {
            requestId: request?.trace?.requestId, turnId: request?.trace?.turnId, modelCall: request?.trace?.modelCall,
            provider: name, fallbackProvider: next.name, errorCode: err.code,
          });
        }
      }
    },
  });
}

module.exports = { createFallbackProvider, FALLBACK_CODES };
