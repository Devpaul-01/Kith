const { z } = require('zod');
const { createMistralProvider, toMistralToolCallIds } = require('../../../src/agent/providers/mistral.provider');
const { chunk, sseResponse } = require('../../helpers/agent-stream');
const logger = require('../../../src/utils/logger');

const API_KEY = 'FAKE_MISTRAL_KEY_FOR_TESTS';
const MODEL = 'mistral-test-model';
const usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 };
const request = {
  messages: [{ role: 'user', content: 'Read the dashboard.' }],
  tools: [{ name: 'get_dashboard', description: 'Read the dashboard.', parameterSchema: z.object({}).strict() }],
};
const json = (payload, init = {}) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' }, ...init });
const reply = (message, finish_reason = 'stop') => ({ choices: [{ index: 0, finish_reason, message: { role: 'assistant', ...message } }], usage });
const provider = (fetchImpl, options = {}) => createMistralProvider({
  apiKey: API_KEY, model: MODEL, timeoutMs: 5000, maxCompletionTokens: 512, fetchImpl, ...options,
});
const call = (id, name = 'get_dashboard') => ({ id, type: 'function', function: { name, arguments: '{}' } });

describe('Mistral provider', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sends one request to the fixed endpoint with Mistral-compatible fields', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Here is your dashboard.' })));
    const result = await provider(fetchImpl).chat(request);
    expect(result).toEqual({ text: 'Here is your dashboard.', toolCalls: [], usage: { promptTokens: 50, completionTokens: 8, totalTokens: 58 } });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.mistral.ai/v1/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${API_KEY}` } });
    const wire = JSON.parse(init.body);
    expect(wire).toMatchObject({ model: MODEL, stream: false, temperature: 0, max_tokens: 512, tool_choice: 'auto' });
    for (const field of ['n', 'disable_tool_validation', 'stream_options', 'max_completion_tokens']) {
      expect(wire).not.toHaveProperty(field);
    }
    expect(init.body).not.toContain(API_KEY);
  });

  it('streams a tool call whose chunks omit the type', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(sseResponse([
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'abc123XYZ', function: { name: 'get_dashboard', arguments: '{}' } }] }),
      { ...chunk({}, 'tool_calls'), usage }, '[DONE]',
    ]));
    const result = await provider(fetchImpl).chat(request, { onText: jest.fn() });
    expect(result.toolCalls).toEqual([{ id: 'abc123XYZ', name: 'get_dashboard', arguments: '{}' }]);
    expect(result.usage).toEqual({ promptTokens: 50, completionTokens: 8, totalTokens: 58 });
  });

  it('rewrites tool call IDs to nine letters or digits, keeping calls and results paired', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Done.' })));
    const messages = [
      { role: 'user', content: 'Earlier question.' },
      { role: 'assistant', content: null, tool_calls: [call('history_0_0'), call('history_0_1')] },
      { role: 'tool', tool_call_id: 'history_0_0', content: '{"first":true}' },
      { role: 'tool', tool_call_id: 'history_0_1', content: '{"second":true}' },
      { role: 'assistant', content: 'Answer.' },
      { role: 'user', content: 'Now?' },
      { role: 'assistant', content: null, tool_calls: [call('call_Gemini-style-long-id')] },
      { role: 'tool', tool_call_id: 'call_Gemini-style-long-id', content: '{"third":true}' },
    ];
    await provider(fetchImpl).chat({ messages, tools: request.tools });
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body).messages;
    const ids = [...sent[1].tool_calls.map((c) => c.id), sent[6].tool_calls[0].id];
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9]{9}$/);
    expect(new Set(ids).size).toBe(3);
    expect(sent[2].tool_call_id).toBe(sent[1].tool_calls[0].id);
    expect(sent[3].tool_call_id).toBe(sent[1].tool_calls[1].id);
    expect(sent[7].tool_call_id).toBe(sent[6].tool_calls[0].id);
    expect(sent[1].tool_calls[0]).toMatchObject({ type: 'function', function: { name: 'get_dashboard', arguments: '{}' } });
    expect(sent[4]).toEqual({ role: 'assistant', content: 'Answer.' });
  });

  it('maps the same ID the same way on every call and does not mutate its input', () => {
    const messages = [
      { role: 'assistant', content: null, tool_calls: [call('history_0_0')] },
      { role: 'tool', tool_call_id: 'history_0_0', content: '{}' },
    ];
    const snapshot = structuredClone(messages);
    const first = toMistralToolCallIds(messages);
    expect(toMistralToolCallIds(messages)).toEqual(first);
    expect(messages).toEqual(snapshot);
    expect(first[1].tool_call_id).toBe(first[0].tool_calls[0].id);
  });

  it('labels logs as Mistral and keeps the key out of the logged upstream error', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json({ error: { message: `${API_KEY} rate limited` } }, { status: 429 }));
    const error = await provider(fetchImpl).chat(request).catch((err) => err);
    expect(error).toMatchObject({ code: 'AGENT_PROVIDER_RATE_LIMITED' });
    expect(logger.warn).toHaveBeenCalledWith('Mistral chat failed',
      expect.objectContaining({ provider: 'mistral', httpStatus: 429, upstreamError: '[redacted] rate limited' }));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(API_KEY);
  });

  it('loads server settings from the environment without choosing a default model', async () => {
    const keys = ['MISTRAL_API_KEY', 'MISTRAL_MODEL', 'MISTRAL_TIMEOUT_MS', 'MISTRAL_MAX_COMPLETION_TOKENS'];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      process.env.MISTRAL_API_KEY = API_KEY;
      process.env.MISTRAL_MODEL = MODEL;
      process.env.MISTRAL_TIMEOUT_MS = '1500';
      process.env.MISTRAL_MAX_COMPLETION_TOKENS = '256';
      const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Hello.' })));
      await createMistralProvider({ fetchImpl }).chat(request);
      expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ model: MODEL, max_tokens: 256 });
      delete process.env.MISTRAL_MODEL;
      expect(() => createMistralProvider({ fetchImpl })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
    } finally {
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });

  it.each([
    { apiKey: '' }, { apiKey: 'bad\nkey' }, { model: '' }, { model: 'bad model' },
    { timeoutMs: 0 }, { timeoutMs: 60001 }, { maxCompletionTokens: 0 }, { maxCompletionTokens: 8193 }, { fetchImpl: null },
  ])('rejects invalid configuration before a request', (options) => {
    const fetchImpl = jest.fn();
    expect(() => provider(fetchImpl, options)).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
