jest.mock('../../../src/services/ledger.service', () => ({
  getEntryConfirmationContext: jest.fn(), confirmEntry: jest.fn(), getEntry: jest.fn(),
}));
jest.mock('../../../src/services/search.service', () => ({
  findMembers: jest.fn(), findContainers: jest.fn(), findTasks: jest.fn(),
  findLedgerEntries: jest.fn(), findDisputes: jest.fn(), findGroups: jest.fn(),
}));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { confirmLedgerEntryDefinition } = require('../../../src/agent/services/ledger-confirmation-proposal.service');
const { ledgerConfirmationAfter, LEDGER_CONFIRMATION_EXTENDED_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, extendedContext, storedProofs } = require('../../helpers/agent-ledger-confirmation');

const call = (args = {}) => ({ id: 'call_1', name: 'confirm_ledger_entry', arguments: JSON.stringify(args) });
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const card = (selection) => ({
  id: randomUUID(), tool: 'confirm_ledger_entry', tier: 3, summary: LEDGER_CONFIRMATION_EXTENDED_SUMMARY,
  parameters: { container_id: selection.container_id, entry_id: selection.entry_id },
  before: selection, after: ledgerConfirmationAfter(selection),
  expires_at: new Date(Date.now() + 60000).toISOString(),
});
const support = (selection = extendedContext()) => ({
  definitions: [confirmLedgerEntryDefinition], ledgerEntrySelection: selection,
  create: jest.fn().mockResolvedValue(card(selection)),
});
const run = (provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Confirm the selected contribution.' }, context: adminContext(), provider, ...options,
});

beforeEach(() => { jest.clearAllMocks(); });

it.each([
  ['an attached proof', extendedContext()],
  ['a recurring cycle', extendedContext({ raw: [], recurring: true })],
  ['a proof in a recurring cycle', extendedContext({ raw: storedProofs(2), recurring: true })],
])('shows %s as untrusted data and pauses on the exact card', async (_label, selection) => {
  const provider = model({ text: 'Done.', toolCalls: [call()] });
  const result = await run(provider, { proposalSupport: support(selection) });
  const { messages } = provider.chat.mock.calls[0][0];
  expect(messages[0].content).toContain('without file paths');
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({
    kind: 'untrusted_tool_result', data: { selected_ledger_entry: selection },
  });
  expect(JSON.stringify(messages)).not.toContain('PRIVATE_PROOF_PATH');
  expect(result.reply.proposal.before).toEqual(selection);
  expect(result.reply.proposal.after.status).toBe('confirmed');
  expect(ledger.confirmEntry).not.toHaveBeenCalled();
});

it.each([
  ['a leaked storage path', { ...extendedContext(), proofs: storedProofs(1) }],
  ['a closed cycle', extendedContext({ raw: [], recurring: true, overrides: { cycle_status: 'closed' } })],
  ['a digest that is not a digest', extendedContext({ overrides: { proofs_digest: 'abc' } })],
  ['a different admin', extendedContext({ overrides: { actor_member_id: OTHER_ID } })],
  ['a non-admin role', extendedContext({ overrides: { member_role: 'member' } })],
  ['an unknown private field', { ...extendedContext(), idempotency_key: 'PRIVATE_KEY' }],
])('rejects an extended selection with %s before calling the model', async (_label, selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support();
  proposals.ledgerEntrySelection = selection;
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects a returned card for a different proof set than the selection', async () => {
  const proposals = support();
  proposals.create.mockResolvedValue(card(extendedContext({ raw: storedProofs(2) })));
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});

it('rejects model arguments for the no-argument confirmation tool', async () => {
  const proposals = support();
  await expect(run(model({ toolCalls: [call({ proofs: [] })] }), { proposalSupport: proposals }))
    .rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});
