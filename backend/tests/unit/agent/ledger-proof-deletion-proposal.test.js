jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getProofDeletionContext: jest.fn(), deleteReviewedProof: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const ledger = require('../../../src/services/ledger.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/ledger-proof-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, DELETE_PROOF_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, adminMember, actorFor, storedProofs, without, proofContext, proofPlan, proofEntryRow,
} = require('../../helpers/agent-ledger-proof-deletion');

let redis;
const memberFor = (role) => (role === 'admin' ? adminMember() : member());
const harness = (role, options) => {
  const actor = actorFor(role);
  const selection = () => proofContext({ role, ...options });
  return {
    actor, selection,
    create: (overrides = {}) => createProposal({ context: actor, tool: 'delete_proof', selection: selection(), args: {},
      turnId: randomUUID(), redisFactory: () => redis, ...overrides }),
    approve: (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis }),
    confirm: (proposal, challenge) => confirmProposal({ context: actor, proposalId: proposal.id,
      data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis }),
    status: (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis }),
  };
};

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset();
  ledger.getProofDeletionContext.mockReset();
  ledger.deleteReviewedProof.mockReset().mockImplementation(async ({ reviewedProofDeletion }) => {
    const e = reviewedProofDeletion.expected;
    const raw = storedProofs(e.proofs.length);
    return { entry: proofEntryRow({ raw: without(raw, e.proof_index), role: e.member_role, confirmed: e.status === 'confirmed' }) };
  });
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers a Tier 4 member tool with no model-visible parameters and no immediate executor', async () => {
  expect(domain.deleteProofDefinition).toMatchObject({ name: 'delete_proof', tier: 4, minRole: 'member' });
  const { name, description, parameterSchema } = domain.deleteProofDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters.properties ?? {}).toEqual({});
  expect(description).toMatch(/stored file is not deleted/);
  expect(description).toMatch(/never uploads, replaces or finalizes/);
  await expect(executeReadTool({ name: 'delete_proof', args: {}, context: actorFor('member') })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
});

describe.each([
  ['member', { raw: storedProofs(2), index: 0 }], ['member', { raw: storedProofs(2), index: 1 }],
  ['member', { raw: storedProofs(1), index: 0 }], ['admin', { raw: storedProofs(3), index: 2, confirmed: true }],
])('as a %s removing proof %#', (role, options) => {
  const h = harness(role, options);
  beforeEach(() => {
    members.getActiveMembership.mockResolvedValue(memberFor(role));
    ledger.getProofDeletionContext.mockResolvedValue(h.selection());
  });

  it('shows a complete Tier 4 card with the exact proof, no file path, and deletes nothing', async () => {
    const proposal = await h.create();
    expect(proposal).toEqual({ id: expect.any(String), tool: 'delete_proof', tier: 4, summary: DELETE_PROOF_SUMMARY,
      parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID, proof_index: options.index }, before: h.selection(),
      after: proofPlan({ role, ...options }), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
    expect(proposal.after.proofs_remaining).toBe(options.raw.length - 1);
    expect(proposal.after.entry_status_unchanged).toBe(true);
    expect(JSON.stringify(proposal)).not.toContain('PRIVATE_PROOF_PATH');
    expect(DELETE_PROOF_SUMMARY).toMatch(/stored file is not deleted/);
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

  it('needs approval then separate typed confirmation and executes exactly once with a path-free result', async () => {
    const proposal = await h.create();
    const challenge = await h.approve(proposal);
    expect(challenge.status).toBe('awaiting_confirmation');
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
    const outcomes = await Promise.allSettled([h.confirm(proposal, challenge), h.confirm(proposal, challenge)]);
    const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
    expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: proofPlan({ role, ...options }) });
    expect(ledger.deleteReviewedProof).toHaveBeenCalledTimes(1);
    expect(ledger.deleteReviewedProof).toHaveBeenCalledWith(expect.objectContaining({
      containerId: CONTAINER_ID, entryId: ENTRY_ID, actorMemberId: h.actor.member.id,
      reviewedProofDeletion: { userId: h.actor.userId, isAdmin: role === 'admin', expected: proposal.before },
    }));
    const receipt = await h.status(proposal);
    expect(receipt).toMatchObject({ status: 'executed', container_id: CONTAINER_ID, entry_id: ENTRY_ID, proof_index: options.index });
    const receipts = await getProposalReceipts({ context: h.actor, proposals: [proposal], redisFactory: () => redis });
    expect(JSON.stringify([executed, receipt, receipts])).not.toContain('PRIVATE_PROOF_PATH');
  });

  it.each([
    ['the entry disputed', () => ledger.getProofDeletionContext.mockRejectedValueOnce(new BusinessRuleError('Only pending'))],
    ['a proof added', () => ledger.getProofDeletionContext.mockResolvedValueOnce(proofContext({ role, ...options, raw: storedProofs(options.raw.length + 1) }))],
  ])('makes %s final before the typed confirmation executes', async (_label, change) => {
    const proposal = await h.create();
    const challenge = await h.approve(proposal);
    change();
    await expect(h.confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await h.status(proposal)).status).toBe('failed');
    expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
  });

  it.each([
    ['the proof still attached', (raw, index) => proofEntryRow({ raw, role })],
    ['a different proof removed', (raw, index) => proofEntryRow({ raw: without(raw, (index + 1) % raw.length), role })],
    ['a different workspace', (raw, index) => proofEntryRow({ raw: without(raw, index), role, overrides: { workspace_id: OTHER_ID } })],
    ['unreviewable remaining proofs', () => proofEntryRow({ raw: [{ url: 'x' }], role })],
  ])('never reports an unverified removal: %s', async (_label, row) => {
    if (options.raw.length === 1 && _label === 'a different proof removed') return; // single proof has no "different" one
    const proposal = await h.create();
    const challenge = await h.approve(proposal);
    ledger.deleteReviewedProof.mockImplementationOnce(async () => ({ entry: row(options.raw, options.index) }));
    await expect(h.confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    await expect(h.confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(ledger.deleteReviewedProof).toHaveBeenCalledTimes(1);
    expect((await h.status(proposal)).status).toBe('indeterminate');
  });

  it('reports a service conflict as stale, failed and never replayed', async () => {
    const proposal = await h.create();
    const challenge = await h.approve(proposal);
    ledger.deleteReviewedProof.mockRejectedValueOnce(new ConflictError('The ledger entry or its proofs changed since review'));
    await expect(h.confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    await expect(h.confirm(proposal, challenge)).rejects.toBeDefined();
    expect(ledger.deleteReviewedProof).toHaveBeenCalledTimes(1);
  });
});

it('rejects any model argument before a card exists, and reviews outside the member or owner rule', async () => {
  const h = harness('member', { raw: storedProofs(2), index: 0 });
  members.getActiveMembership.mockResolvedValue(member());
  ledger.getProofDeletionContext.mockResolvedValue(h.selection());
  for (const args of [{ proof_index: 1 }, { entry_id: OTHER_ID }, { force: true }, { delete_file: true }]) {
    await expect(h.create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  }
  for (const selection of [proofContext({ confirmed: true }), proofContext({ overrides: { contributor_id: OTHER_ID } }),
    proofContext({ role: 'admin' }), proofContext({ overrides: { actor_member_id: OTHER_ID } }),
    proofContext({ overrides: { workspace_id: OTHER_ID } }), proofContext({ overrides: { proof: proofContext({ index: 1 }).proof } })]) {
    await expect(h.create({ selection })).rejects.toBeDefined();
  }
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(ledger.deleteReviewedProof).not.toHaveBeenCalled();
});

describe('proof removal proposal contract', () => {
  const card = (overrides = {}) => ({
    id: randomUUID(), tool: 'delete_proof', tier: 4, summary: DELETE_PROOF_SUMMARY,
    parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID, proof_index: 0 }, before: proofContext(), after: proofPlan(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: '2026-11-30T13:00:00.000Z', ...overrides,
  });
  it('accepts consistent cards', () => {
    expect(proposalSchema.safeParse(card()).success).toBe(true);
    expect(proposalSchema.safeParse(card({ before: proofContext({ role: 'admin', confirmed: true }), after: proofPlan({ role: 'admin', confirmed: true }) })).success).toBe(true);
  });
  it.each([
    ['a disputed source', { before: proofContext({ overrides: { status: 'disputed' } }) }],
    ['a confirmed entry for a member', { before: proofContext({ confirmed: true }), after: proofPlan({ confirmed: true }) }],
    ['another member\'s entry for a member', { before: proofContext({ overrides: { contributor_id: OTHER_ID } }) }],
    ['a proof that is not at the reviewed position', { before: proofContext({ overrides: { proof: proofContext({ index: 1 }).proof } }) }],
    ['parameters for another position', { parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID, proof_index: 1 } }],
    ['parameters for another entry', { parameters: { container_id: CONTAINER_ID, entry_id: OTHER_ID, proof_index: 0 } }],
    ['an after with another remaining count', { after: proofPlan({ overrides: { proofs_remaining: 5 } }) }],
    ['an after that changes the status', { after: proofPlan({ overrides: { entry_status_unchanged: false } }) }],
    ['an after with another digest', { after: proofPlan({ overrides: { proofs_remaining_digest: 'a'.repeat(64) } }) }],
    ['a proof list that exposes a storage path', { before: proofContext({ overrides: { proofs: storedProofs(2) } }) }],
    ['a Tier 3 card', { tier: 3 }], ['no secondary confirmation', { secondary_confirmation: undefined }],
    ['a different summary', { summary: 'Delete the file.' }],
  ])('rejects %s', (_label, overrides) => expect(proposalSchema.safeParse(card(overrides)).success).toBe(false));
});
