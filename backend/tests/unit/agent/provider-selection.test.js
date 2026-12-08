jest.mock('../../../src/agent/providers/gemini.provider', () => ({ createGeminiProvider: jest.fn() }));
jest.mock('../../../src/agent/providers/mistral.provider', () => ({ createMistralProvider: jest.fn() }));
jest.mock('../../../src/agent/providers/groq.provider', () => ({ createGroqProvider: jest.fn() }));

const { createGeminiProvider } = require('../../../src/agent/providers/gemini.provider');
const { createMistralProvider } = require('../../../src/agent/providers/mistral.provider');
const { createGroqProvider } = require('../../../src/agent/providers/groq.provider');
const { createAgentProvider } = require('../../../src/agent/providers');
const { providerError } = require('../../../src/agent/providers/provider-errors');

const KEYS = ['AGENT_PROVIDERS', 'GEMINI_API_KEY', 'MISTRAL_API_KEY', 'GROQ_API_KEY'];
const request = { messages: [{ role: 'user', content: 'Hi' }], tools: [] };
const budget = { reserve: jest.fn(), settle: jest.fn() };
const answering = (text) => ({ chat: jest.fn().mockResolvedValue({ text, toolCalls: [], usage: null }) });
const failing = (code) => ({ chat: jest.fn().mockRejectedValue(providerError(code)) });

describe('agent provider selection', () => {
  let previous;
  beforeEach(() => {
    previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
    for (const key of KEYS) delete process.env[key];
    for (const factory of [createGeminiProvider, createMistralProvider, createGroqProvider]) factory.mockReset();
  });
  afterEach(() => {
    for (const key of KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  it('uses Gemini first and Mistral as the fallback by default', async () => {
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    const gemini = failing('AGENT_PROVIDER_RATE_LIMITED');
    const mistral = answering('from mistral');
    createGeminiProvider.mockReturnValue(gemini);
    createMistralProvider.mockReturnValue(mistral);

    await expect(createAgentProvider({ budget }).chat(request)).resolves.toMatchObject({ text: 'from mistral' });
    expect(gemini.chat).toHaveBeenCalledTimes(1);
    expect(mistral.chat).toHaveBeenCalledTimes(1);
    expect(createGeminiProvider).toHaveBeenCalledWith({ budget });
    expect(createMistralProvider).toHaveBeenCalledWith({ budget });
    expect(createGroqProvider).not.toHaveBeenCalled();
  });

  it('answers from Gemini without touching Mistral when Gemini works', async () => {
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    const gemini = answering('from gemini');
    const mistral = answering('from mistral');
    createGeminiProvider.mockReturnValue(gemini);
    createMistralProvider.mockReturnValue(mistral);
    await expect(createAgentProvider({ budget }).chat(request)).resolves.toMatchObject({ text: 'from gemini' });
    expect(mistral.chat).not.toHaveBeenCalled();
  });

  it('skips a listed provider whose key is not set', async () => {
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    createMistralProvider.mockReturnValue(answering('from mistral'));
    await expect(createAgentProvider({ budget }).chat(request)).resolves.toMatchObject({ text: 'from mistral' });
    expect(createGeminiProvider).not.toHaveBeenCalled();
  });

  it('treats a blank key as not set', () => {
    process.env.GEMINI_API_KEY = '   ';
    expect(() => createAgentProvider({ budget })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
    expect(createGeminiProvider).not.toHaveBeenCalled();
  });

  it('fails as a configuration error when no listed provider has a key', () => {
    process.env.GROQ_API_KEY = 'FAKE_GROQ';
    expect(() => createAgentProvider({ budget })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
  });

  it('honours the order and members of AGENT_PROVIDERS', async () => {
    process.env.AGENT_PROVIDERS = ' Mistral , gemini ';
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    const mistral = answering('from mistral');
    createMistralProvider.mockReturnValue(mistral);
    createGeminiProvider.mockReturnValue(answering('from gemini'));
    await expect(createAgentProvider({ budget }).chat(request)).resolves.toMatchObject({ text: 'from mistral' });
  });

  it('can run Groq alone, which keeps the previous setup available', async () => {
    process.env.AGENT_PROVIDERS = 'groq';
    process.env.GROQ_API_KEY = 'FAKE_GROQ';
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    createGroqProvider.mockReturnValue(answering('from groq'));
    await expect(createAgentProvider({ budget }).chat(request)).resolves.toMatchObject({ text: 'from groq' });
    expect(createGeminiProvider).not.toHaveBeenCalled();
  });

  it.each(['openai', 'gemini,gemini', 'gemini,,openai', ',', 'gemini;mistral'])('rejects AGENT_PROVIDERS=%j', (value) => {
    process.env.AGENT_PROVIDERS = value;
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    expect(() => createAgentProvider({ budget })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
    expect(createGeminiProvider).not.toHaveBeenCalled();
  });

  it('does not hide a provider that has a key but invalid settings', () => {
    process.env.GEMINI_API_KEY = 'FAKE_GEMINI';
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    createGeminiProvider.mockImplementation(() => { throw providerError('AGENT_PROVIDER_CONFIGURATION'); });
    expect(() => createAgentProvider({ budget })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
  });
});
