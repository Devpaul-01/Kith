const { createFallbackProvider, FALLBACK_CODES } = require('../../../src/agent/providers/fallback.provider');
const { providerError } = require('../../../src/agent/providers/provider-errors');
const logger = require('../../../src/utils/logger');

const reply = (text) => ({ text, toolCalls: [], usage: null });
const request = {
  messages: [{ role: 'user', content: 'PRIVATE_PROMPT' }], tools: [],
  trace: { requestId: 'req_1', turnId: 'turn_1', workspaceId: 'ws_1', actorUserId: 'u_1', actorMemberId: 'm_1', modelCall: 2 },
};
const entry = (name, chat) => ({ name, provider: { chat: jest.fn(chat) } });
const failing = (code) => async () => { throw providerError(code); };

describe('fallback provider', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns the first provider\'s answer without calling the next', async () => {
    const primary = entry('gemini', async () => reply('from gemini'));
    const secondary = entry('mistral', async () => reply('from mistral'));
    await expect(createFallbackProvider([primary, secondary]).chat(request)).resolves.toEqual(reply('from gemini'));
    expect(secondary.provider.chat).not.toHaveBeenCalled();
  });

  it.each([...FALLBACK_CODES])('falls back to the next provider on %s', async (code) => {
    const primary = entry('gemini', failing(code));
    const secondary = entry('mistral', async () => reply('from mistral'));
    const signal = new AbortController().signal;
    await expect(createFallbackProvider([primary, secondary]).chat(request, { signal })).resolves.toEqual(reply('from mistral'));
    expect(secondary.provider.chat).toHaveBeenCalledWith(request, expect.objectContaining({ signal }));
    expect(logger.warn).toHaveBeenCalledWith('Agent provider failed; trying the next provider', {
      requestId: 'req_1', turnId: 'turn_1', modelCall: 2, provider: 'gemini', fallbackProvider: 'mistral', errorCode: code,
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('PRIVATE_PROMPT');
  });

  it.each([
    'AGENT_REQUEST_CANCELLED', 'AGENT_CONTEXT_LIMIT', 'AGENT_RESPONSE_TRUNCATED', 'AGENT_INVALID_TOOL_CALL',
    'AGENT_BUDGET_EXHAUSTED', 'AGENT_BUDGET_UNAVAILABLE', 'AGENT_BUDGET_REQUEST_TOO_LARGE', 'AGENT_PROVIDER_CONFIGURATION',
  ])('reports %s without trying another provider', async (code) => {
    const primary = entry('gemini', failing(code));
    const secondary = entry('mistral', async () => reply('from mistral'));
    await expect(createFallbackProvider([primary, secondary]).chat(request)).rejects.toMatchObject({ code });
    expect(secondary.provider.chat).not.toHaveBeenCalled();
  });

  it('streams text from the provider that answers', async () => {
    const onText = jest.fn();
    const primary = entry('gemini', failing('AGENT_PROVIDER_RATE_LIMITED'));
    const secondary = entry('mistral', async (_request, { onText: emit }) => { await emit('Hi'); return reply('Hi'); });
    await createFallbackProvider([primary, secondary]).chat(request, { onText });
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('Hi');
  });

  it('does not replay a turn on another provider once text has been streamed', async () => {
    const onText = jest.fn();
    const primary = entry('gemini', async (_request, { onText: emit }) => { await emit('Partial'); throw providerError('AGENT_PROVIDER_TIMEOUT'); });
    const secondary = entry('mistral', async () => reply('from mistral'));
    await expect(createFallbackProvider([primary, secondary]).chat(request, { onText })).rejects.toMatchObject({ code: 'AGENT_PROVIDER_TIMEOUT' });
    expect(onText).toHaveBeenCalledTimes(1);
    expect(secondary.provider.chat).not.toHaveBeenCalled();
  });

  it('does not try another provider after the request was cancelled', async () => {
    const controller = new AbortController();
    const primary = entry('gemini', async () => { controller.abort(); throw providerError('AGENT_PROVIDER_UNAVAILABLE'); });
    const secondary = entry('mistral', async () => reply('from mistral'));
    await expect(createFallbackProvider([primary, secondary]).chat(request, { signal: controller.signal }))
      .rejects.toMatchObject({ code: 'AGENT_PROVIDER_UNAVAILABLE' });
    expect(secondary.provider.chat).not.toHaveBeenCalled();
  });

  it('reports the last provider\'s error when every provider fails', async () => {
    const providers = [
      entry('gemini', failing('AGENT_PROVIDER_RATE_LIMITED')),
      entry('mistral', failing('AGENT_PROVIDER_UNAVAILABLE')),
    ];
    await expect(createFallbackProvider(providers).chat(request)).rejects.toMatchObject({ code: 'AGENT_PROVIDER_UNAVAILABLE' });
    expect(providers[0].provider.chat).toHaveBeenCalledTimes(1);
    expect(providers[1].provider.chat).toHaveBeenCalledTimes(1);
  });

  it('walks a chain of three providers in order', async () => {
    const providers = [
      entry('a', failing('AGENT_PROVIDER_RATE_LIMITED')), entry('b', failing('AGENT_PROVIDER_TIMEOUT')), entry('c', async () => reply('from c')),
    ];
    await expect(createFallbackProvider(providers).chat(request)).resolves.toEqual(reply('from c'));
  });

  it('returns a lone provider unchanged and rejects an empty or malformed list', () => {
    const only = entry('gemini', async () => reply('x'));
    expect(createFallbackProvider([only])).toBe(only.provider);
    for (const bad of [[], undefined, [{ name: 'x' }], [{ name: 1, provider: only.provider }]]) {
      expect(() => createFallbackProvider(bad)).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
    }
  });
});
