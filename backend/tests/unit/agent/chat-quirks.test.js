const { z } = require('zod');
const { createChatCompletionsProvider } = require('../../../src/agent/providers/chat-completions.provider');
const { createGroqProvider } = require('../../../src/agent/providers/groq.provider');
const { providerConfigSchema } = require('../../../src/agent/validators/chat-wire.validator');
const { chunk, sseResponse } = require('../../helpers/agent-stream');

const usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 };
const request = {
  messages: [{ role: 'user', content: 'Read the dashboard.' }],
  tools: [{ name: 'get_dashboard', description: 'Read the dashboard.', parameterSchema: z.object({}).strict() }],
};
const spec = (quirks) => ({
  name: 'compat', label: 'Compat', url: 'https://compat.example/v1/chat/completions',
  configSchema: providerConfigSchema(), quirks,
  buildBody: ({ model, messages, stream, maxCompletionTokens }) => ({ model, messages, stream, max_tokens: maxCompletionTokens }),
});
const lenient = { lenientToolCalls: true, lenientUsage: true };
const options = (fetchImpl) => ({ apiKey: 'FAKE_COMPAT_KEY', model: 'compat-model', timeoutMs: 5000, maxCompletionTokens: 256, fetchImpl });
const compat = (fetchImpl, quirks = lenient) => createChatCompletionsProvider(spec(quirks), options(fetchImpl));
const stream = (events, quirks) => compat(jest.fn().mockResolvedValue(sseResponse(events)), quirks).chat(request, { onText: jest.fn() });
const json = (payload) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
const completion = (message, finish_reason) => ({ choices: [{ index: 0, finish_reason, message: { role: 'assistant', ...message } }], usage });

describe('lenient tool-call parsing for OpenAI-compatible providers', () => {
  it('accepts streamed calls without index, id or type and ignores vendor fields', async () => {
    const result = await stream([
      chunk({ role: 'assistant', tool_calls: [{ function: { name: 'get_dashboard', arguments: '{}' }, extra_content: { google: { thought_signature: 'opaque' } } }] }),
      { ...chunk({}, 'stop'), usage },
      '[DONE]',
    ]);
    expect(result.toolCalls).toEqual([{ id: expect.stringMatching(/^call_[0-9a-f]{18}$/), name: 'get_dashboard', arguments: '{}' }]);
    expect(result.usage).toEqual({ promptTokens: 50, completionTokens: 8, totalTokens: 58 });
  });

  it('treats each unindexed fragment that names a function as a separate call', async () => {
    const result = await stream([
      chunk({ tool_calls: [
        { function: { name: 'get_dashboard', arguments: '{}' } },
        { function: { name: 'get_dashboard', arguments: '{}' } },
      ] }),
      chunk({}, 'stop'), '[DONE]',
    ]);
    expect(result.toolCalls).toHaveLength(2);
    expect(new Set(result.toolCalls.map((call) => call.id)).size).toBe(2);
  });

  it('appends an unindexed fragment without a name to the previous call', async () => {
    const result = await stream([
      chunk({ tool_calls: [{ function: { name: 'get_dashboard', arguments: '{' } }] }),
      chunk({ tool_calls: [{ function: { arguments: '}' } }] }),
      chunk({}, 'stop'), '[DONE]',
    ]);
    expect(result.toolCalls).toEqual([expect.objectContaining({ name: 'get_dashboard', arguments: '{}' })]);
  });

  it('keeps provider-supplied ids and indexes untouched', async () => {
    const result = await stream([
      chunk({ tool_calls: [{ index: 0, id: 'call_kept', type: 'function', function: { name: 'get_dashboard', arguments: '{}' } }] }),
      chunk({}, 'tool_calls'), '[DONE]',
    ]);
    expect(result.toolCalls).toEqual([{ id: 'call_kept', name: 'get_dashboard', arguments: '{}' }]);
  });

  it('maps finish_reason "stop" with tool calls to a tool-call reply', async () => {
    const payload = completion({ content: null, tool_calls: [{ function: { name: 'get_dashboard', arguments: '{}' }, extra_content: { a: 1 } }] }, 'stop');
    const result = await compat(jest.fn().mockResolvedValue(json(payload))).chat(request);
    expect(result.toolCalls).toEqual([expect.objectContaining({ name: 'get_dashboard', arguments: '{}' })]);
  });

  it('leaves plain text replies alone', async () => {
    const result = await compat(jest.fn().mockResolvedValue(json(completion({ content: 'Hello.' }, 'stop')))).chat(request);
    expect(result).toEqual({ text: 'Hello.', toolCalls: [], usage: { promptTokens: 50, completionTokens: 8, totalTokens: 58 } });
  });

  it('still rejects a tool that was not offered', async () => {
    const payload = completion({ content: null, tool_calls: [{ function: { name: 'delete_workspace', arguments: '{}' } }] }, 'stop');
    await expect(compat(jest.fn().mockResolvedValue(json(payload))).chat(request))
      .rejects.toMatchObject({ code: 'AGENT_INVALID_TOOL_CALL' });
  });

  it('still rejects a call with no function name', async () => {
    await expect(stream([chunk({ tool_calls: [{ function: { arguments: '{}' } }] }), chunk({}, 'stop'), '[DONE]']))
      .rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
  });

  it('stays strict unless a provider opts in', async () => {
    const events = [chunk({ tool_calls: [{ function: { name: 'get_dashboard', arguments: '{}' } }] }), chunk({}, 'stop'), '[DONE]'];
    await expect(stream(events, {})).rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
    const groq = createGroqProvider({ apiKey: 'FAKE_GROQ_KEY', model: 'llama-3.3-70b-versatile', fetchImpl: jest.fn().mockResolvedValue(sseResponse(events)) });
    await expect(groq.chat(request, { onText: jest.fn() })).rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
  });

  describe('lenient usage', () => {
    const textEvents = (...usages) => [
      chunk({ role: 'assistant', content: 'Hello.' }),
      ...usages.map((value) => ({ ...chunk({}), usage: value })),
      chunk({}, 'stop'), '[DONE]',
    ];

    it('takes the last usage when a stream repeats it with growing counts', async () => {
      const result = await stream(textEvents(
        { prompt_tokens: 50, completion_tokens: 2, total_tokens: 52 },
        { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 },
      ));
      expect(result.usage).toEqual({ promptTokens: 50, completionTokens: 8, totalTokens: 58 });
    });

    it('bills tokens that are only in the total as completion tokens', async () => {
      const result = await stream(textEvents({ prompt_tokens: 50, completion_tokens: 8, total_tokens: 90 }));
      expect(result.usage).toEqual({ promptTokens: 50, completionTokens: 40, totalTokens: 90 });
    });

    it('raises a total that is below prompt plus completion', async () => {
      const payload = completion({ content: 'Hello.' }, 'stop');
      payload.usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 10 };
      const result = await compat(jest.fn().mockResolvedValue(json(payload))).chat(request);
      expect(result.usage).toEqual({ promptTokens: 50, completionTokens: 8, totalTokens: 58 });
    });

    it('still rejects malformed usage', async () => {
      await expect(stream(textEvents({ prompt_tokens: -1, completion_tokens: 8, total_tokens: 7 })))
        .rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
    });

    it('stays strict unless a provider opts in', async () => {
      await expect(stream(textEvents(
        { prompt_tokens: 50, completion_tokens: 2, total_tokens: 52 },
        { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 },
      ), {})).rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
      await expect(stream(textEvents({ prompt_tokens: 50, completion_tokens: 8, total_tokens: 90 }), {}))
        .rejects.toMatchObject({ code: 'AGENT_INVALID_RESPONSE' });
    });
  });
});

describe('prepareMessages hook', () => {
  it('lets a provider reshape validated messages without changing the caller\'s copy', async () => {
    const messages = [{ role: 'user', content: 'Read the dashboard.' }];
    const prepared = [{ role: 'user', content: 'Read the dashboard. (prepared)' }];
    const prepareMessages = jest.fn().mockReturnValue(prepared);
    const fetchImpl = jest.fn().mockResolvedValue(json(completion({ content: 'Hello.' }, 'stop')));
    await createChatCompletionsProvider({ ...spec({}), prepareMessages }, options(fetchImpl)).chat({ messages, tools: [] });
    expect(prepareMessages).toHaveBeenCalledWith(messages);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).messages).toEqual(prepared);
    expect(messages).toEqual([{ role: 'user', content: 'Read the dashboard.' }]);
  });

  it('sends the validated messages unchanged when a provider has no hook', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(json(completion({ content: 'Hello.' }, 'stop')));
    await compat(fetchImpl).chat(request);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).messages).toEqual(request.messages);
  });
});
