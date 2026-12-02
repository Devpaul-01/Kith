jest.mock('../../../src/services/ledger.service', () => ({ getProofDeletionContext: jest.fn(), deleteReviewedProof: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { deleteProofDefinition } = require('../../../src/agent/services/ledger-proof-deletion-proposal.service');
const { proofDeletionParametersFromSelection, proofDeletionPlan, DELETE_PROOF_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { actorFor, storedProofs, proofContext } = require('../../helpers/agent-ledger-proof-deletion');

const call = (args = {}) => ({ id: 'call_1', name: 'delete_proof', arguments: JSON.stringify(args) });
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const card = (selection) => ({
  id: randomUUID(), tool: 'delete_proof', tier: 4, summary: DELETE_PROOF_SUMMARY,
  parameters: proofDeletionParametersFromSelection(selection), before: selection, after: proofDeletionPlan(selection),
  secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: new Date(Date.now() + 60000).toISOString(),
});
const support = (selection) => ({ definitions: [deleteProofDefinition], proofSelection: selection,
  create: jest.fn().mockResolvedValue(card(selection)) });
const run = (role, provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Remove this proof.' }, context: actorFor(role), provider, ...options,
});

beforeEach(() => { jest.clearAllMocks(); });

it.each([['member', storedProofs(1)], ['member', storedProofs(2)], ['admin', storedProofs(3)]])(
  'shows the selected deletion target to a %s as untrusted data and pauses on the exact card', async (role, raw) => {
    const selection = proofContext({ role, raw, index: 0 });
    const provider = model({ text: 'Done.', toolCalls: [call()] });
    const result = await run(role, provider, { proposalSupport: support(selection) });
    const { messages, tools } = provider.chat.mock.calls[0][0];
    expect(tools.map((tool) => tool.name)).toContain('delete_proof');
    expect(messages[0].content).toContain('the stored file is not deleted');
    expect(messages[0].content).toContain('It never uploads, replaces or finalizes a proof');
    expect(JSON.stringify(messages)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.parse(messages.at(-1).content)).toMatchObject({
      kind: 'untrusted_tool_result', data: { selected_ledger_proof: selection },
    });
    expect(result.reply.proposal).toMatchObject({ tool: 'delete_proof', tier: 4 });
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

it.each([
  ['a confirmed entry for a member', proofContext({ confirmed: true })],
  ['a disputed entry', proofContext({ overrides: { status: 'disputed' } })],
  ['another member\'s entry for a member', proofContext({ overrides: { contributor_id: OTHER_ID } })],
  ['another actor', proofContext({ overrides: { actor_member_id: OTHER_ID } })],
  ['another workspace', proofContext({ overrides: { workspace_id: OTHER_ID } })],
  ['an admin role on a member', proofContext({ role: 'admin' })],
  ['a leaked storage path', proofContext({ overrides: { proofs: storedProofs(2) } })],
  ['a proof that is not at the reviewed position', proofContext({ overrides: { proof: proofContext({ index: 1 }).proof } })],
  ['an unknown private field', { ...proofContext(), idempotency_key: 'PRIVATE' }],
])('rejects a selection with %s before calling the model', async (_label, selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support(proofContext());
  proposals.proofSelection = selection;
  await expect(run('member', provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects an offered tool with no selection', async () => {
  const provider = model({ toolCalls: [call()] });
  await expect(run('member', provider, { proposalSupport: { definitions: [deleteProofDefinition], create: jest.fn() } }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
});

it.each(['entry_id', 'container_id', 'proof_index', 'force', 'delete_file'])('rejects model-supplied %s', async (field) => {
  const proposals = support(proofContext());
  await expect(run('member', model({ toolCalls: [call({ [field]: OTHER_ID })] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects a returned card for a different proof than the selection', async () => {
  const proposals = support(proofContext());
  proposals.create.mockResolvedValue(card(proofContext({ index: 1 })));
  await expect(run('member', model({ toolCalls: [call()] }), { proposalSupport: proposals }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});
