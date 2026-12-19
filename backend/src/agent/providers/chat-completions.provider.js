const { ValidationError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { CHAT_LIMITS, chatRequestSchema, chatResponseSchema, chatUsageSchema } = require('../validators/chat-wire.validator');
const { readProviderReplySchema } = require('../validators/read-turn.validator');
const { serializeToolDefinitions } = require('./tool-definitions');
const { providerError, normalizeProviderError } = require('./provider-errors');
const { readStreamReply } = require('./chat-stream');
const { assertNotCancelled } = require('../utils/cancellation');
const { NO_QUIRKS, adaptUsage, adaptWireToolCalls, resolveFinishReason } = require('./chat-quirks');

async function readResponseJson(response) {
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const declaredSize = Number(response.headers.get('content-length'));
  if (contentType !== 'application/json' || declaredSize > CHAT_LIMITS.responseBytes || !response.body) {
    throw providerError('AGENT_INVALID_RESPONSE');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > CHAT_LIMITS.responseBytes) throw providerError('AGENT_INVALID_RESPONSE');
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  } catch {
    throw providerError('AGENT_INVALID_RESPONSE');
  }
}

/**
 * Providers explain rejections (e.g. Groq's 413 "Request too large ... TPM:
 * Limit 8000, Requested N") in the JSON body. Read a small bounded slice for
 * the server log only; it is never returned to clients or trusted as an error
 * code. The API key is redacted in case an upstream message ever echoes it.
 */
async function readUpstreamError(response, secret) {
  try {
    const text = (await response.text()).slice(0, 2048);
    const message = JSON.parse(text)?.error?.message;
    const bounded = (typeof message === 'string' ? message : text).slice(0, 300);
    return secret ? bounded.split(secret).join('[redacted]') : bounded;
  } catch {
    return undefined;
  }
}

function normalizeReply(payload, allowedNames, usage, trace, quirks) {
  adaptWireToolCalls(payload, quirks);
  const parsed = chatResponseSchema.safeParse(payload);
  if (!parsed.success) throw providerError('AGENT_INVALID_RESPONSE');
  const choice = parsed.data.choices[0];
  const calls = choice.message.tool_calls || [];
  const hasCalls = calls.length > 0;
  const finishReason = resolveFinishReason(choice.finish_reason, hasCalls, quirks);
  if (choice.finish_reason === 'length') throw providerError('AGENT_RESPONSE_TRUNCATED');

  if ((finishReason === 'tool_calls') !== hasCalls || (hasCalls && choice.message.refusal)) {
    throw providerError('AGENT_INVALID_RESPONSE');
  }
  if (new Set(calls.map((call) => call.id)).size !== calls.length) {
    throw providerError('AGENT_INVALID_RESPONSE');
  }
  // A tool the model was not offered is a badly shaped call, reported the same
  // way as bad arguments. The name is the model's own text, so it is cut short.
  const unoffered = calls.find((call) => !allowedNames.has(call.function.name));
  if (unoffered) {
    logger.warn('Agent produced an invalid tool call', { ...trace, tool: unoffered.function.name.slice(0, 64), issuePaths: [] });
    throw providerError('AGENT_INVALID_TOOL_CALL');
  }
  const reply = readProviderReplySchema.safeParse({
    text: choice.message.refusal || choice.message.content || null,
    toolCalls: calls.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
    usage,
  });
  if (!reply.success) throw providerError('AGENT_INVALID_RESPONSE');
  return reply.data;
}

/**
 * Server-only factory for an OpenAI-style chat completions provider. The spec
 * is fixed in code per provider ({ name, label, url, configSchema, buildBody,
 * and optionally quirks and prepareMessages }); the model and credentials never
 * come from chat data. prepareMessages may reshape already-validated messages
 * for a provider's wire rules, and must return new objects, not mutate. fetchImpl is injectable
 * for tests; the production endpoint is fixed by the spec.
 */
function createChatCompletionsProvider(spec, {
  apiKey, model, timeoutMs, maxCompletionTokens, fetchImpl = globalThis.fetch, budget,
} = {}) {
  const parsed = spec.configSchema.safeParse({ apiKey, model, timeoutMs, maxCompletionTokens });
  if (!parsed.success || typeof fetchImpl !== 'function') throw providerError('AGENT_PROVIDER_CONFIGURATION');
  if (budget !== undefined && (typeof budget?.reserve !== 'function' || typeof budget?.settle !== 'function')) {
    throw providerError('AGENT_BUDGET_CONFIGURATION');
  }
  const config = parsed.data;
  const quirks = spec.quirks ?? NO_QUIRKS;

  return Object.freeze({
    async chat(request, { onText, signal } = {}) {
      const input = chatRequestSchema.safeParse(request);
      if (!input.success) throw new ValidationError('Invalid provider request');
      if ((onText !== undefined && typeof onText !== 'function')
          || (signal !== undefined && !(signal instanceof AbortSignal))) throw new ValidationError('Invalid provider controls');
      assertNotCancelled(signal);
      const definitions = serializeToolDefinitions(input.data.tools);
      const body = JSON.stringify(spec.buildBody({
        model: config.model,
        messages: spec.prepareMessages ? spec.prepareMessages(input.data.messages) : input.data.messages,
        tools: definitions,
        stream: Boolean(onText),
        maxCompletionTokens: config.maxCompletionTokens,
      }));
      if (Buffer.byteLength(body, 'utf8') > CHAT_LIMITS.requestBytes) throw providerError('AGENT_CONTEXT_LIMIT');

      const startedAt = Date.now();
      const controller = new AbortController();
      const trace = { ...input.data.trace, provider: spec.name, model: config.model, requestBytes: Buffer.byteLength(body, 'utf8') };
      // A byte-based estimate, not a model-specific tokenizer. JSON and English
      // text average about four bytes per token; three keeps a safety margin.
      // Settlement replaces the hold with the provider's reported usage.
      const reservation = budget ? await budget.reserve({ tokens: estimateReservedTokens(body, config.maxCompletionTokens) }) : null;
      if (budget) logger.info('Agent budget reservation checked', { ...trace, reservationId: reservation?.id, accountingAvailable: reservation !== null });
      let response;
      let usage = null;
      let timer;
      let timedOut = false;
      let cancel;
      const cancelled = new Promise((resolve, reject) => {
        cancel = () => {
          controller.abort();
          reject(providerError('AGENT_REQUEST_CANCELLED'));
        };
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
      });
      const deadline = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(providerError('AGENT_PROVIDER_TIMEOUT'));
          controller.abort();
        }, config.timeoutMs);
      });

      try {
        const operation = (async () => {
          assertNotCancelled(signal);
          response = await fetchImpl(spec.url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
            body,
            signal: controller.signal,
            redirect: 'error',
          });
          trace.httpStatus = response.status;
          if (!response.ok) trace.upstreamError = await readUpstreamError(response, config.apiKey);
          if (response.status === 429) throw providerError('AGENT_PROVIDER_RATE_LIMITED');
          if (!response.ok) throw providerError('AGENT_PROVIDER_UNAVAILABLE');
          assertNotCancelled(controller.signal);
          let payload;
          if (onText) {
            payload = await readStreamReply(response, {
              signal: controller.signal, onText, quirks,
              onUsage: (value) => { usage = value; },
            });
          } else {
            payload = await readResponseJson(response);
            const parsedUsage = chatUsageSchema.safeParse(adaptUsage(payload?.usage, quirks));
            if (!parsedUsage.success) throw providerError('AGENT_INVALID_RESPONSE');
            usage = parsedUsage.data ?? null;
          }
          return normalizeReply(payload, new Set(input.data.tools.map((tool) => tool.name)), usage, trace, quirks);
        })();
        const reply = await Promise.race([operation, deadline, cancelled]);
        logger.info(`${spec.label} chat completed`, { ...trace, usage, durationMs: Date.now() - startedAt });
        return reply;
      } catch (err) {
        controller.abort();
        if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
        const normalized = normalizeProviderError(err);
        const error = providerError(timedOut ? 'AGENT_PROVIDER_TIMEOUT' : normalized.code, usage || normalized.usage);
        logger.warn(`${spec.label} chat failed`, { ...trace, usage: error.usage ?? null, errorCode: error.code, durationMs: Date.now() - startedAt });
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (budget) {
          try {
            // No successful response means the provider did no billable work
            // (429, 5xx, network error, timeout before headers): return the
            // hold instead of charging the workspace for a failure it cannot
            // control. A successful or partly streamed reply with unknown
            // usage keeps its hold.
            const providerDidNoWork = usage === null && !(response && response.ok);
            if (providerDidNoWork && typeof budget.release === 'function') {
              await budget.release({ reservation });
            } else {
              await budget.settle({ reservation, usage });
            }
          } catch {
            // An accounting failure must not discard a completed answer or mask
            // the original provider error. The stored reservation remains held.
            logger.warn('Agent budget reconciliation failed', { ...trace, reservationId: reservation?.id });
          }
        }
      }
    },
  });
}

const RESERVATION_BYTES_PER_TOKEN = 3;
/** Conservative pre-call hold: serialized request estimate plus the output cap. */
function estimateReservedTokens(body, maxCompletionTokens) {
  return Math.ceil(Buffer.byteLength(body, 'utf8') / RESERVATION_BYTES_PER_TOKEN) + maxCompletionTokens;
}

module.exports = { createChatCompletionsProvider, estimateReservedTokens };
