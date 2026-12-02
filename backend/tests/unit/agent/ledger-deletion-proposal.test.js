jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getDeletionContext: jest.fn(), deleteReviewedEntry: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const ledger = require('../../../src/services/ledger.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/ledger-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, DELETE_ENTRY_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, adminMember, actorFor, storedProofs, deletionContext, deletionPlan, entryRow,
} = require('../../helpers/agent-ledger-deletion');

let redis;
const memberFor = (role) => (role === 'admin' ? adminMember() : member());
const harness = (role) => {
  const actor = actorFor(role);
  return {
    create: (overrides = {}) => createProposal({ context: actor, tool: 'delete_ledger_entry',
      selection: deletionContext({ role }), args: {}, turnId: randomUUID(), redisFactory: () => redis, ...overrides }),
    approve: (proposal, overrides = {}) => decideProposal({ context: actor, proposalId: proposal.id, data: {},
      decision: 'approve', redisFactory: () => redis, ...overrides }),
    confirm: (proposal, challenge, overrides = {}) => confirmProposal({ context: actor, proposalId: proposal.id,
      data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis, ...overrides }),
    status: (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis }),
    actor,
  };
};

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset();
  ledger.getDeletionContext.mockReset();
  // The stored row carries private proof paths; only the reviewed count and digest may surface.
  ledger.deleteReviewedEntry.mockReset().mockImplementation(async ({ reviewedDeletion }) => {
    const expected = reviewedDeletion.expected;
    const role = expected.member_role;
    return { entry: entryRow({ raw: storedProofs(expected.proofs.length), role }) };
  });
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers a Tier 4 member tool with no model-visible parameters and no immediate executor', async () => {
  expect(domain.deleteLedgerEntryDefinition).toMatchObject({ name: 'delete_ledger_entry', tier: 4, minRole: 'member' });
  const { name, description, parameterSchema } = domain.deleteLedgerEntryDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ type: 'object', additionalProperties: false });
  expect(tool.function.parameters.properties ?? {}).toEqual({});
  expect(description).toMatch(/immutable ledger records/);
  expect(description).toMatch(/stored proof files are not deleted/);
  await expect(executeReadTool({ name: 'delete_ledger_entry', args: {}, context: actorFor('member') }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
});

describe.each([
  ['member', { raw: [] }], ['member', { raw: storedProofs(2) }], ['admin', { raw: [] }], ['admin', { raw: storedProofs(1) }],
])('as a %s', (role, { raw }) => {
  const { create, approve, confirm, status, actor } = harness(role);
  const selection = () => deletionContext({ role, raw });
  beforeEach(() => {
    members.getActiveMembership.mockResolvedValue(memberFor(role));
    ledger.getDeletionContext.mockResolvedValue(selection());
  });

  it(`shows a complete Tier 4 card (${raw.length} proofs) without file paths and deletes nothing`, async () => {
    const proposal = await create({ selection: selection() });
    expect(proposal).toEqual({ id: expect.any(String), tool: 'delete_ledger_entry', tier: 4, summary: DELETE_ENTRY_SUMMARY,
      parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID }, before: selection(),
      after: deletionPlan({ raw, role }), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
      expires_at: expect.any(String) });
    expect(proposal.after.effects).toEqual({ ledger_entries_deleted: 1, proof_records_deleted: raw.length });
    expect(JSON.stringify(proposal)).not.toContain('PRIVATE_PROOF_PATH');
    expect(DELETE_ENTRY_SUMMARY).toMatch(/proof files are not deleted/);
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

  it('requires approval then a separate typed confirmation, and executes exactly once', async () => {
    const proposal = await create({ selection: selection() });
    const challenge = await approve(proposal);
    expect(challenge).toMatchObject({ status: 'awaiting_confirmation' });
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
    const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
    const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
    expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: deletionPlan({ raw, role }) });
    expect(ledger.deleteReviewedEntry).toHaveBeenCalledTimes(1);
    expect(ledger.deleteReviewedEntry).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID, actorMemberId: actor.member.id,
      reviewedDeletion: { userId: actor.userId, isAdmin: role === 'admin', expected: proposal.before },
    }));
    const receipt = await status(proposal);
    expect(receipt).toMatchObject({ status: 'executed', container_id: CONTAINER_ID, entry_id: ENTRY_ID });
    const receipts = await getProposalReceipts({ context: actor, proposals: [proposal], redisFactory: () => redis });
    expect(JSON.stringify([executed, receipt, receipts])).not.toContain('PRIVATE_PROOF_PATH');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'ledger_entry', targetId: ENTRY_ID }));
  });

  it.each([
    ['the entry confirmed', () => ledger.getDeletionContext.mockRejectedValueOnce(new BusinessRuleError('Only pending or proof-uploaded'))],
    ['a proof added', () => ledger.getDeletionContext.mockResolvedValueOnce(deletionContext({ role, raw: [...raw, ...storedProofs(1)] }))],
  ])('makes %s final before the typed confirmation executes', async (_label, change) => {
    const proposal = await create({ selection: selection() });
    const challenge = await approve(proposal);
    change();
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['proofs that differ from the review', () => entryRow({ raw: storedProofs(raw.length + 1), role })],
    ['a different amount', () => entryRow({ raw: storedProofs(raw.length), role, overrides: { base_amount: 1 } })],
    ['a different workspace', () => entryRow({ raw: storedProofs(raw.length), role, overrides: { workspace_id: OTHER_ID } })],
    ['unreviewable proof records', () => entryRow({ raw: [{ url: 'x' }], role })],
  ])('never reports an unverified deletion: %s', async (_label, row) => {
    const proposal = await create({ selection: selection() });
    const challenge = await approve(proposal);
    ledger.deleteReviewedEntry.mockImplementationOnce(async () => ({ entry: row() }));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(ledger.deleteReviewedEntry).toHaveBeenCalledTimes(1);
    const receipt = await status(proposal);
    expect(receipt.status).toBe('indeterminate');
    expect(receipt).not.toHaveProperty('result');
  });

  it('reports a service conflict as stale, failed and never replayed', async () => {
    const proposal = await create({ selection: selection() });
    const challenge = await approve(proposal);
    ledger.deleteReviewedEntry.mockRejectedValueOnce(new ConflictError('The ledger entry changed since it was reviewed'));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    await expect(confirm(proposal, challenge)).rejects.toBeDefined();
    expect(ledger.deleteReviewedEntry).toHaveBeenCalledTimes(1);
  });
});

it('rejects a review outside the authenticated member or owner rule before any service call', async () => {
  const { create } = harness('member');
  members.getActiveMembership.mockResolvedValue(member());
  const others = deletionContext({ role: 'member', overrides: { contributor_id: OTHER_ID, recorded_by: OTHER_ID } });
  for (const selection of [others, deletionContext({ role: 'admin' }), deletionContext({ overrides: { actor_member_id: OTHER_ID } }),
    deletionContext({ overrides: { workspace_id: OTHER_ID } }), deletionContext({ overrides: { original_currency: 'USD' } })]) {
    await expect(create({ selection })).rejects.toBeDefined();
  }
  expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
});

it('rejects any model arguments before a card exists', async () => {
  const { create } = harness('member');
  members.getActiveMembership.mockResolvedValue(member());
  ledger.getDeletionContext.mockResolvedValue(deletionContext());
  for (const args of [{ force: true }, { entry_id: OTHER_ID }, { hard: true }, { keep_proofs: true }]) {
    await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  }
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(ledger.deleteReviewedEntry).not.toHaveBeenCalled();
});

describe('deletion proposal contract', () => {
  const card = (overrides = {}) => ({
    id: randomUUID(), tool: 'delete_ledger_entry', tier: 4, summary: DELETE_ENTRY_SUMMARY,
    parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID }, before: deletionContext(), after: deletionPlan(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: '2026-11-30T13:00:00.000Z', ...overrides,
  });
  it('accepts consistent cards with and without proofs, for owners and admins', () => {
    expect(proposalSchema.safeParse(card()).success).toBe(true);
    expect(proposalSchema.safeParse(card({ before: deletionContext({ raw: storedProofs(2) }), after: deletionPlan({ raw: storedProofs(2) }) })).success).toBe(true);
    expect(proposalSchema.safeParse(card({ before: deletionContext({ role: 'admin' }), after: deletionPlan({ role: 'admin' }) })).success).toBe(true);
  });
  it.each([
    ['a confirmed source', { before: deletionContext({ overrides: { status: 'confirmed' } }) }],
    ['a disputed source', { before: deletionContext({ overrides: { status: 'disputed' } }) }],
    ['someone else\'s entry for a member', { before: deletionContext({ overrides: { contributor_id: OTHER_ID } }) }],
    ['an after that miscounts proofs', { after: deletionPlan({ overrides: { effects: { ledger_entries_deleted: 1, proof_records_deleted: 3 } } }) }],
    ['an after with another digest', { after: deletionPlan({ overrides: { proofs_digest: 'a'.repeat(64) } }) }],
    ['an after that does not delete', { after: deletionPlan({ overrides: { deleted: false } }) }],
    ['parameters for another entry', { parameters: { container_id: CONTAINER_ID, entry_id: OTHER_ID } }],
    ['parameters for another container', { parameters: { container_id: OTHER_ID, entry_id: ENTRY_ID } }],
    ['a proof that exposes its storage path', { before: deletionContext({ overrides: { proofs: storedProofs(1) } }) }],
    ['a Tier 3 card', { tier: 3 }],
    ['a card without secondary confirmation', { secondary_confirmation: undefined }],
    ['a different summary', { summary: 'Remove the entry.' }],
  ])('rejects %s', (_label, overrides) => expect(proposalSchema.safeParse(card(overrides)).success).toBe(false));
});
