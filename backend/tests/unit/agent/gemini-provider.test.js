const { z } = require('zod');
const { createGeminiProvider } = require('../../../src/agent/providers/gemini.provider');
const { chunk, sseResponse } = require('../../helpers/agent-stream');
const logger = require('../../../src/utils/logger');

const API_KEY = 'FAKE_GEMINI_KEY_FOR_TESTS';
const MODEL = 'gemini-test-model';
const usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 };
const request = {
  messages: [{ role: 'user', content: 'Read the dashboard.' }],
  tools: [{ name: 'get_dashboard', description: 'Read the dashboard.', parameterSchema: z.object({}).strict() }],
};
const json = (payload, init = {}) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' }, ...init });
const reply = (message, finish_reason = 'stop') => ({ choices: [{ index: 0, finish_reason, message: { role: 'assistant', ...message } }], usage });
const call = (id) => ({ id, type: 'function', function: { name: 'get_dashboard', arguments: '{}' } });
const provider = (fetchImpl, options = {}) => createGeminiProvider({
  apiKey: API_KEY, model: MODEL, timeoutMs: 5000, maxCompletionTokens: 512, fetchImpl, ...options,
});

describe('Gemini provider', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sends one request to the fixed endpoint with only widely supported fields', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Here is your dashboard.' })));
    const result = await provider(fetchImpl).chat(request);
    expect(result).toEqual({ text: 'Here is your dashboard.', toolCalls: [], usage: { promptTokens: 50, completionTokens: 8, totalTokens: 58 } });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' } });
    const wire = JSON.parse(init.body);
    expect(wire).toMatchObject({ model: MODEL, stream: false, max_tokens: 512, tool_choice: 'auto' });
    expect(wire.tools).toEqual([expect.objectContaining({ type: 'function', function: expect.objectContaining({ name: 'get_dashboard' }) })]);
    for (const field of ['temperature', 'n', 'disable_tool_validation', 'stream_options', 'max_completion_tokens']) {
      expect(wire).not.toHaveProperty(field);
    }
    expect(init.body).not.toContain(API_KEY);
  });

  it('marks every historical tool call with the placeholder thought signature', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Done.' })));
    const messages = [
      { role: 'user', content: 'Who am I?' },
      { role: 'assistant', content: null, tool_calls: [call('history_0_0'), call('call_2')] },
      { role: 'tool', tool_call_id: 'history_0_0', content: '{}' },
      { role: 'tool', tool_call_id: 'call_2', content: '{}' },
      { role: 'assistant', content: 'You are Sam.' },
      { role: 'user', content: 'Thanks' },
    ];
    await provider(fetchImpl).chat({ messages, tools: request.tools });
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body).messages;
    expect(sent[1].tool_calls.map((c) => c.id)).toEqual(['history_0_0', 'call_2']);
    for (const c of sent[1].tool_calls) {
      expect(c.extra_content).toEqual({ google: { thought_signature: 'skip_thought_signature_validator' } });
    }
    expect(sent[4]).toEqual({ role: 'assistant', content: 'You are Sam.' });
    expect(messages[1].tool_calls[0]).not.toHaveProperty('extra_content');
  });

  it('omits tool fields for a text-only request', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Hello.' })));
    await provider(fetchImpl).chat({ messages: request.messages, tools: [] });
    const wire = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(wire).not.toHaveProperty('tools');
    expect(wire).not.toHaveProperty('tool_choice');
  });

  it('streams text and a tool call that omits index and id', async () => {
    const onText = jest.fn();
    const textResult = await provider(jest.fn().mockResolvedValue(sseResponse([
      chunk({ role: 'assistant', content: 'Hi' }), chunk({ content: ' there' }), { ...chunk({}, 'stop'), usage }, '[DONE]',
    ]))).chat(request, { onText });
    expect(textResult.text).toBe('Hi there');
    expect(onText.mock.calls.map(([delta]) => delta)).toEqual(['Hi', ' there']);

    const fetchImpl = jest.fn().mockResolvedValue(sseResponse([
      chunk({ role: 'assistant', tool_calls: [{ function: { name: 'get_dashboard', arguments: '{}' }, extra_content: { google: { thought_signature: 'x' } } }] }),
      { ...chunk({}, 'stop'), usage }, '[DONE]',
    ]));
    const toolResult = await provider(fetchImpl).chat(request, { onText: jest.fn() });
    expect(toolResult.toolCalls).toEqual([{ id: expect.stringMatching(/^call_/), name: 'get_dashboard', arguments: '{}' }]);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).stream).toBe(true);
  });

  it('labels logs and traces as Gemini and keeps the key and upstream body out of the client error', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json({ error: { message: `${API_KEY} quota exceeded` } }, { status: 429 }));
    const error = await provider(fetchImpl).chat(request).catch((err) => err);
    expect(error).toMatchObject({ code: 'AGENT_PROVIDER_RATE_LIMITED', statusCode: 503 });
    expect(error.message).not.toMatch(/FAKE_GEMINI_KEY|quota/);
    expect(logger.warn).toHaveBeenCalledWith('Gemini chat failed',
      expect.objectContaining({ provider: 'gemini', model: MODEL, httpStatus: 429, upstreamError: '[redacted] quota exceeded' }));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(API_KEY);
  });

  it('loads server settings from the environment without choosing a default model', async () => {
    const keys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS', 'GEMINI_MAX_COMPLETION_TOKENS'];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      process.env.GEMINI_API_KEY = API_KEY;
      process.env.GEMINI_MODEL = MODEL;
      process.env.GEMINI_TIMEOUT_MS = '1500';
      process.env.GEMINI_MAX_COMPLETION_TOKENS = '256';
      const fetchImpl = jest.fn().mockResolvedValue(json(reply({ content: 'Hello.' })));
      await createGeminiProvider({ fetchImpl }).chat(request);
      expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ model: MODEL, max_tokens: 256 });
      delete process.env.GEMINI_MODEL;
      expect(() => createGeminiProvider({ fetchImpl })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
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

  it('does not reject Compound-style model names, which are a Gemini concept', () => {
    expect(() => provider(jest.fn(), { model: 'compound-test' })).not.toThrow();
  });
});
