jest.mock('../../../src/services/ledger.service', () => ({ getCorrectionContext: jest.fn(), addReviewedCorrection: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { addCorrectionDefinition } = require('../../../src/agent/services/ledger-correction-proposal.service');
const { correctionParametersFromArgs, correctionPlan, CORRECTION_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, correctionContext, correctionArguments } = require('../../helpers/agent-ledger-correction');

const call = (args = correctionArguments()) => ({ id: 'call_1', name: 'add_correction', arguments: JSON.stringify(args) });
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const card = (selection = correctionContext(), args = correctionArguments()) => {
  const parameters = correctionParametersFromArgs(selection, args);
  return {
    id: randomUUID(), tool: 'add_correction', tier: 4, summary: CORRECTION_SUMMARY, parameters, before: selection,
    after: correctionPlan(selection, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
    expires_at: new Date(Date.now() + 60000).toISOString(),
  };
};
const support = (selection = correctionContext()) => ({
  definitions: [addCorrectionDefinition], correctionSelection: selection, create: jest.fn().mockResolvedValue(card(selection)),
});
const run = (provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Add a correction of 1500 to this contribution.' }, context: adminContext(), provider, ...options,
});

beforeEach(() => { jest.clearAllMocks(); });

it('shows the selected correction target as untrusted data and pauses on the exact card', async () => {
  const provider = model({ text: 'Done.', toolCalls: [call()] });
  const result = await run(provider, { proposalSupport: support() });
  const { messages, tools } = provider.chat.mock.calls[0][0];
  expect(tools.map((tool) => tool.name)).toContain('add_correction');
  expect(messages[0].content).toContain('NEW positive, confirmed record');
  expect(messages[0].content).toContain('never negative');
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({
    kind: 'untrusted_tool_result', data: { selected_ledger_correction: correctionContext() },
  });
  expect(result.reply.proposal).toMatchObject({ tool: 'add_correction', tier: 4 });
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it.each([
  correctionContext({ status: 'pending' }),
  correctionContext({ actor_member_id: OTHER_ID }),
  correctionContext({ member_role: 'member' }),
  correctionContext({ workspace_id: OTHER_ID }),
  correctionContext({ original_currency: 'USD' }),
  { ...correctionContext(), idempotency_key: 'PRIVATE' },
])('rejects an invalid correction selection before calling the model: %j', async (selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support();
  proposals.correctionSelection = selection;
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects an offered tool with no selection', async () => {
  const proposals = { definitions: [addCorrectionDefinition], create: jest.fn() };
  const provider = model({ toolCalls: [call()] });
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
});

it.each(['currency', 'corrects_entry_id', 'entry_id', 'exchange_rate', 'cycle_id', 'status'])(
  'rejects model control of %s before requesting a card', async (field) => {
    const proposals = support();
    await expect(run(model({ toolCalls: [call({ ...correctionArguments(), [field]: OTHER_ID })] }), { proposalSupport: proposals }))
      .rejects.toBeDefined();
    expect(proposals.create).not.toHaveBeenCalled();
  });

it.each([
  ['a different amount', () => card(correctionContext(), correctionArguments({ amount: '9999.00' }))],
  ['a different source', () => card(correctionContext({ entry_id: OTHER_ID }))],
])('rejects a returned card with %s than the selection and request', async (_label, build) => {
  const proposals = support();
  proposals.create.mockResolvedValue(build());
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});
