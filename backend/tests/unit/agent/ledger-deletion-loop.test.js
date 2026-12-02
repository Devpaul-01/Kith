jest.mock('../../../src/services/ledger.service', () => ({ getDeletionContext: jest.fn(), deleteReviewedEntry: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { deleteLedgerEntryDefinition } = require('../../../src/agent/services/ledger-deletion-proposal.service');
const { deletionParametersFromSelection, deletionPlan, DELETE_ENTRY_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { actorFor, storedProofs, deletionContext } = require('../../helpers/agent-ledger-deletion');

const call = (args = {}) => ({ id: 'call_1', name: 'delete_ledger_entry', arguments: JSON.stringify(args) });
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const card = (selection) => ({
  id: randomUUID(), tool: 'delete_ledger_entry', tier: 4, summary: DELETE_ENTRY_SUMMARY,
  parameters: deletionParametersFromSelection(selection), before: selection, after: deletionPlan(selection),
  secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: new Date(Date.now() + 60000).toISOString(),
});
const support = (selection) => ({ definitions: [deleteLedgerEntryDefinition], deletionSelection: selection,
  create: jest.fn().mockResolvedValue(card(selection)) });
const run = (role, provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Delete this contribution.' }, context: actorFor(role), provider, ...options,
});

beforeEach(() => { jest.clearAllMocks(); });

it.each([['member', []], ['member', storedProofs(2)], ['admin', storedProofs(1)]])(
  'shows the selected deletion target to a %s as untrusted data and pauses on the exact card', async (role, raw) => {
    const selection = deletionContext({ role, raw });
    const provider = model({ text: 'Done.', toolCalls: [call()] });
    const result = await run(role, provider, { proposalSupport: support(selection) });
    const { messages, tools } = provider.chat.mock.calls[0][0];
    expect(tools.map((tool) => tool.name)).toContain('delete_ledger_entry');
    expect(messages[0].content).toContain('stored proof files are not deleted');
    expect(messages[0].content).toContain('immutable');
    expect(JSON.stringify(messages)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.parse(messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_deletion: selection },
    });
    expect(result.reply.proposal).toMatchObject({ tool: 'delete_ledger_entry', tier: 4 });
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

it.each([
  ['a confirmed entry', deletionContext({ overrides: { status: 'confirmed' } })],
  ['another member\'s entry for a member', deletionContext({ overrides: { contributor_id: OTHER_ID } })],
  ['another actor', deletionContext({ overrides: { actor_member_id: OTHER_ID } })],
  ['another workspace', deletionContext({ overrides: { workspace_id: OTHER_ID } })],
  ['an admin role on a member', deletionContext({ role: 'admin' })],
  ['a leaked storage path', deletionContext({ overrides: { proofs: storedProofs(1) } })],
  ['an unknown private field', { ...deletionContext(), idempotency_key: 'PRIVATE' }],
])('rejects a selection with %s before calling the model', async (_label, selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support(deletionContext());
  proposals.deletionSelection = selection;
  await expect(run('member', provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects an offered tool with no selection', async () => {
  const provider = model({ toolCalls: [call()] });
  await expect(run('member', provider, { proposalSupport: { definitions: [deleteLedgerEntryDefinition], create: jest.fn() } }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
});

it.each(['entry_id', 'container_id', 'force', 'hard_delete', 'keep_proofs'])('rejects model-supplied %s', async (field) => {
  const proposals = support(deletionContext());
  await expect(run('member', model({ toolCalls: [call({ [field]: OTHER_ID })] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects a returned card for a different entry than the selection', async () => {
  const proposals = support(deletionContext());
  proposals.create.mockResolvedValue(card(deletionContext({ overrides: { entry_id: OTHER_ID } })));
  await expect(run('member', model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});
