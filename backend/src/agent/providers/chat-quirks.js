const { randomBytes } = require('crypto');

/**
 * Opt-in tolerance for OpenAI-compatible endpoints that deviate from the wire
 * format Groq follows. Strict parsing stays the default; a provider spec turns
 * these on explicitly. Only shape is repaired: names, arguments and text are
 * never rewritten, and the tool allow-list check still runs afterwards.
 *
 *   lenientToolCalls  tool calls may omit `index`, `type` or `id`, may carry
 *                     vendor fields such as `extra_content`, and may finish
 *                     with finish_reason "stop" instead of "tool_calls".
 *   lenientUsage      usage may repeat on several stream chunks (the last one
 *                     wins) and its total may not equal prompt + completion,
 *                     e.g. when hidden reasoning tokens are only in the total.
 */
const NO_QUIRKS = Object.freeze({});

const syntheticCallId = () => `call_${randomBytes(9).toString('hex')}`;

/** Repair streamed tool-call fragments in place before schema validation. */
function adaptStreamToolCalls(raw, calls, quirks) {
  if (!quirks.lenientToolCalls) return;
  const fragments = raw?.choices?.[0]?.delta?.tool_calls;
  if (!Array.isArray(fragments)) return;
  let next = calls.size;
  let last = next - 1;
  for (const fragment of fragments) {
    if (fragment === null || typeof fragment !== 'object') continue;
    delete fragment.extra_content;
    if (!Number.isInteger(fragment.index)) {
      // Without an index, a fragment that names a function is a new call and
      // anything else continues the previous one.
      if (fragment.function?.name) { fragment.index = next; next += 1; last = fragment.index; } else fragment.index = last;
    } else {
      last = fragment.index;
      next = Math.max(next, fragment.index + 1);
    }
    if (!calls.has(fragment.index)) {
      if (!fragment.id) fragment.id = syntheticCallId();
      if (!fragment.type) fragment.type = 'function';
    }
  }
}

/** Repair a complete (non-streamed) completion's tool calls before validation. */
function adaptWireToolCalls(payload, quirks) {
  if (!quirks.lenientToolCalls) return;
  const calls = payload?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls)) return;
  for (const call of calls) {
    if (call === null || typeof call !== 'object') continue;
    delete call.extra_content;
    if (!call.id) call.id = syntheticCallId();
    if (!call.type) call.type = 'function';
  }
}

/** Some endpoints report finish_reason "stop" for a reply that carries tool calls. */
function resolveFinishReason(finishReason, hasCalls, quirks) {
  return quirks.lenientToolCalls && finishReason === 'stop' && hasCalls ? 'tool_calls' : finishReason;
}

/**
 * Make a reported usage self-consistent. Tokens beyond prompt + completion are
 * billed as completion, so the workspace budget never under-counts.
 */
function adaptUsage(usage, quirks) {
  if (!quirks.lenientUsage || usage === null || typeof usage !== 'object') return usage;
  const { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } = usage;
  if (![prompt, completion, total].every(Number.isSafeInteger)) return usage;
  const completionTokens = Math.max(completion, total - prompt);
  return { ...usage, completion_tokens: completionTokens, total_tokens: prompt + completionTokens };
}

module.exports = { NO_QUIRKS, adaptStreamToolCalls, adaptWireToolCalls, adaptUsage, resolveFinishReason };
