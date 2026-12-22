jest.mock('../../../src/agent/providers/gemini.provider', () => ({ createGeminiProvider: jest.fn() }));

const { createGeminiProvider } = require('../../../src/agent/providers/gemini.provider');
const { createAgentProvider } = require('../../../src/agent/providers');
const { providerError } = require('../../../src/agent/providers/provider-errors');

const budget = { reserve: jest.fn(), settle: jest.fn() };

describe('agent provider', () => {
  const keys = ['AGENT_PROVIDERS', 'MISTRAL_API_KEY', 'GROQ_API_KEY'];
  let previous;
  beforeEach(() => {
    previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    createGeminiProvider.mockReset();
  });
  afterEach(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  it('is Gemini, given only the workspace budget', () => {
    const provider = { chat: jest.fn() };
    createGeminiProvider.mockReturnValue(provider);
    expect(createAgentProvider({ budget })).toBe(provider);
    expect(createGeminiProvider).toHaveBeenCalledWith({ budget });
  });

  it('ignores settings left over from the removed providers', () => {
    process.env.AGENT_PROVIDERS = 'groq,mistral';
    process.env.MISTRAL_API_KEY = 'FAKE_MISTRAL';
    process.env.GROQ_API_KEY = 'FAKE_GROQ';
    const provider = { chat: jest.fn() };
    createGeminiProvider.mockReturnValue(provider);
    expect(createAgentProvider({ budget })).toBe(provider);
  });

  it('does not hide a Gemini configuration error', () => {
    createGeminiProvider.mockImplementation(() => { throw providerError('AGENT_PROVIDER_CONFIGURATION'); });
    expect(() => createAgentProvider({ budget })).toThrow(expect.objectContaining({ code: 'AGENT_PROVIDER_CONFIGURATION' }));
  });
});
