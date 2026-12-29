jest.mock('../../../src/agent/services/usage.service', () => ({ createAgentBudget: () => null }));
const { transcribe } = require('../../../src/agent/services/transcription.service');

const context = {};
const budget = () => ({ reserve: jest.fn(async () => ({ id: 'r' })), settle: jest.fn(), release: jest.fn() });
const reply = (body, status = 200) => jest.fn(async () => ({ ok: status < 400, status, json: async () => body }));
const said = (text) => ({ candidates: [{ content: { parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 10, totalTokenCount: 330 } });
const run = (options, input = {}) => transcribe(
  { context, audio: Buffer.from('audio'), contentType: 'audio/webm;codecs=opus', ...input },
  { apiKey: 'k', model: 'gemini-test', budget: budget(), ...options },
);

describe('voice transcription', () => {
  it('returns the transcript and counts the real usage', async () => {
    const b = budget();
    const fetchImpl = reply(said(' Remind Ada to pay. '));
    await expect(run({ fetchImpl, budget: b })).resolves.toEqual({ text: 'Remind Ada to pay.' });
    expect(b.settle).toHaveBeenCalledWith({ reservation: { id: 'r' },
      usage: { promptTokens: 300, completionTokens: 30, totalTokens: 330 } });
  });
  it('sends Safari recordings as M4A', async () => {
    const fetchImpl = reply(said('hi'));
    await run({ fetchImpl }, { contentType: 'audio/mp4' });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).contents[0].parts[1].inline_data.mime_type).toBe('audio/m4a');
  });
  it('returns nothing for silence', async () => {
    await expect(run({ fetchImpl: reply(said('[no speech]')) })).resolves.toEqual({ text: '' });
  });
  it.each([
    [{ contentType: 'text/plain' }], [{ audio: Buffer.alloc(0) }], [{ audio: {} }],
    [{ audio: Buffer.alloc(3 * 1024 * 1024 + 1) }],
  ])('refuses bad input before calling the model', async (input) => {
    const fetchImpl = jest.fn();
    await expect(run({ fetchImpl }, input)).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('gives the hold back when the provider refuses, and says it is busy', async () => {
    const b = budget();
    await expect(run({ fetchImpl: reply({}, 429), budget: b })).rejects.toMatchObject({ code: 'AGENT_TRANSCRIPTION_BUSY' });
    expect(b.release).toHaveBeenCalled();
    await expect(run({ fetchImpl: reply({}, 500) })).rejects.toMatchObject({
      code: 'AGENT_TRANSCRIPTION_FAILED', details: { providerStatus: 500 } });
  });
  it('is off without a key', async () => {
    await expect(run({ apiKey: '' })).rejects.toMatchObject({ code: 'AGENT_TRANSCRIPTION_UNAVAILABLE' });
  });
});
