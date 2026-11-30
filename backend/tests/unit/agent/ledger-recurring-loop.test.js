jest.mock('../../../src/services/ledger.service', () => ({ getSelfSubmissionContext: jest.fn(), createEntry: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { createLedgerEntryDefinition } = require('../../../src/agent/services/ledger-proposal.service');
const {
  selfLedgerParametersFromArgs, selfLedgerAfter, SELF_LEDGER_RECURRING_SUMMARY,
} = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { CYCLE_ID, recurringLedgerContext, ledgerArguments } = require('../../helpers/agent-ledger-proposal');

const call = (args = ledgerArguments()) => ({ id: 'call_1', name: 'create_ledger_entry', arguments: JSON.stringify(args) });
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const card = (selection = recurringLedgerContext(), args = ledgerArguments()) => {
  const parameters = selfLedgerParametersFromArgs(selection, args);
  return {
    id: randomUUID(), tool: 'create_ledger_entry', tier: 2, summary: SELF_LEDGER_RECURRING_SUMMARY,
    parameters, before: selection, after: selfLedgerAfter(parameters),
    expires_at: new Date(Date.now() + 60000).toISOString(),
  };
};
const support = (selection = recurringLedgerContext()) => ({
  definitions: [createLedgerEntryDefinition], ledgerSelection: selection,
  create: jest.fn().mockResolvedValue(card(selection)),
});
const run = (provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Submit my NGN 5,000 contribution to the selected cycle.' }, context: context(), provider, ...options,
});

beforeEach(() => { jest.clearAllMocks(); });

it('shows the selected open cycle as untrusted data and pauses on a proposal', async () => {
  const selection = recurringLedgerContext();
  const provider = model({ text: 'Done.', toolCalls: [call()] });
  const result = await run(provider, { proposalSupport: support(selection) });
  const { messages, tools } = provider.chat.mock.calls[0][0];
  expect(tools.map((tool) => tool.name)).toContain('create_ledger_entry');
  expect(messages[0].content).toContain('Never supply, infer or change a cycle');
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({
    kind: 'untrusted_tool_result', data: { selected_ledger_container: selection },
  });
  expect(result.reply.proposal.parameters.cycle_id).toBe(CYCLE_ID);
  expect(result.reply.proposal.after.status).toBe('pending');
  expect(ledger.createEntry).not.toHaveBeenCalled();
});

it.each([
  recurringLedgerContext({ cycle_status: 'closed' }),
  recurringLedgerContext({ cycle_id: 'not-a-uuid' }),
  recurringLedgerContext({ contributor_id: OTHER_ID }),
  recurringLedgerContext({ member_role: 'admin' }),
  { ...recurringLedgerContext(), admin_note: 'PRIVATE' },
])('rejects an invalid recurring selection before calling the model: %j', async (selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support();
  proposals.ledgerSelection = selection;
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it.each(['cycle_id', 'cycle_start', 'cycle_end', 'cycle_number'])('rejects model control of %s before requesting a card', async (field) => {
  const proposals = support();
  await expect(run(model({ toolCalls: [call({ ...ledgerArguments(), [field]: OTHER_ID })] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'AGENT_INVALID_TOOL_CALL' });
  expect(proposals.create).not.toHaveBeenCalled();
});

it.each([
  ['a different cycle', recurringLedgerContext({ cycle_id: OTHER_ID })],
  ['different cycle dates', recurringLedgerContext({ cycle_end: '2026-12-31' })],
])('rejects a returned card for %s', async (_label, otherSelection) => {
  const proposals = support();
  proposals.create.mockResolvedValue(card(otherSelection));
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});

it('rejects a returned event-style card for a recurring selection', async () => {
  const proposals = support();
  const recurring = card();
  const { cycle_id, ...eventLikeAfter } = recurring.after;
  proposals.create.mockResolvedValue({ ...recurring, after: eventLikeAfter });
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toHaveProperty('name', 'ZodError');
  expect(ledger.createEntry).not.toHaveBeenCalled();
});
