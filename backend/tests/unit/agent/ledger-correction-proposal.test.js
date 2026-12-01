jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getCorrectionContext: jest.fn(), addReviewedCorrection: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const ledger = require('../../../src/services/ledger.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/ledger-correction-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, CORRECTION_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, ENTRY_ID, CORRECTION_ID, CORRECTION_NOTE, adminContext, adminMember, correctionContext,
  correctionArguments, correctionParameters, correctionAfter, correctionResult, correctionRow,
} = require('../../helpers/agent-ledger-correction');

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'add_correction', selection: correctionContext(), args: correctionArguments(),
  turnId: randomUUID(), redisFactory: () => redis, ...overrides,
});
const approve = (proposal, overrides = {}) => decideProposal({
  context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis, ...overrides,
});
const confirm = (proposal, challenge, overrides = {}) => confirmProposal({
  context: adminContext(), proposalId: proposal.id,
  data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis, ...overrides,
});
const status = (proposal) => getProposalStatus({ context: adminContext(), proposalId: proposal.id, redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  ledger.getCorrectionContext.mockReset().mockResolvedValue(correctionContext());
  ledger.addReviewedCorrection.mockReset().mockImplementation(async ({ idempotencyKey }) => ({
    entry: correctionRow({ idempotency_key: idempotencyKey }), idempotent: false,
  }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin-only Tier 4 tool exposing only amount and note to the provider, with no immediate executor', async () => {
  expect(domain.addCorrectionDefinition).toMatchObject({ name: 'add_correction', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.addCorrectionDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ type: 'object', additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties).sort()).toEqual(['amount', 'note']);
  expect(description).toMatch(/does not replace or edit the original/);
  await expect(executeReadTool({ name: 'add_correction', args: correctionArguments(), context: adminContext() }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it.each([context(), null, { ...adminContext(), member: { ...adminContext().member, isActive: false } }])(
  'denies non-admin or invalid contexts before any service access: %j', async (actor) => {
    await expect(domain.selectCorrection({ context: actor, containerId: CONTAINER_ID, entryId: ENTRY_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(ledger.getCorrectionContext).not.toHaveBeenCalled();
    expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  });

it('freezes the reviewed source after fresh admin verification, normalizing explicit mixed-case IDs', async () => {
  const containerId = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
  const entryId = 'fedcbafe-dcba-4fed-8cba-fedcbafedcba';
  ledger.getCorrectionContext.mockResolvedValue(correctionContext({ container_id: containerId, entry_id: entryId }));
  const selected = await domain.selectCorrection({ context: adminContext(), containerId: containerId.toUpperCase(), entryId: entryId.toUpperCase() });
  expect(selected).toEqual(correctionContext({ container_id: containerId, entry_id: entryId }));
  expect(Object.isFrozen(selected)).toBe(true);
  expect(ledger.getCorrectionContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId,
    entryId, callerId: adminContext().member.id, userId: adminContext().userId, isAdmin: true });
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it.each([
  [{}, 'missing everything'], [{ amount: '1500.00' }, 'missing note'], [{ note: CORRECTION_NOTE }, 'missing amount'],
  [correctionArguments({ amount: '-1500.00' }), 'negative'], [correctionArguments({ amount: '0' }), 'zero'],
  [correctionArguments({ amount: 'abc' }), 'non-numeric'], [correctionArguments({ amount: '1500.123' }), 'sub-cent'],
  [correctionArguments({ amount: '1,500.00' }), 'grouped'], [correctionArguments({ amount: 1500 }), 'a number'],
  [correctionArguments({ note: 'too short' }), 'short note'], [correctionArguments({ note: 'x'.repeat(501) }), 'long note'],
  ...['currency', 'original_currency', 'exchange_rate', 'base_amount', 'corrects_entry_id', 'entry_id', 'container_id',
    'status', 'force', 'confirmed_by', 'recorded_by', 'cycle_id', 'delta', 'reverse'].map((field) => [
    correctionArguments({ [field]: OTHER_ID }), `model-controlled ${field}`]),
])('rejects invalid arguments (%j: %s) before any lookup, card or write', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(ledger.getCorrectionContext).not.toHaveBeenCalled();
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  { actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' },
  { original_currency: 'USD' }, { original_amount: '4000.00' },
])('rejects a review outside the authenticated admin or base-currency source: %j', async (changes) => {
  await expect(create({ selection: correctionContext(changes) })).rejects.toBeDefined();
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it('shows a complete, accurate card: an additional positive confirmed record beside the unchanged original', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'add_correction', tier: 4, summary: CORRECTION_SUMMARY,
    parameters: correctionParameters(), before: correctionContext(), after: correctionAfter(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(CORRECTION_SUMMARY).toMatch(/new positive, confirmed correction/);
  expect(CORRECTION_SUMMARY).toMatch(/original contribution is not changed/);
  expect(proposal.after.corrects_entry_id).toBe(proposal.before.entry_id);
  expect(Number(proposal.after.base_amount)).toBeGreaterThan(0);
  expect(proposal.after).not.toHaveProperty('totals');
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'ledger_entry', targetId: ENTRY_ID,
    metadata: expect.objectContaining({ sensitive_action: true, secondary_confirmation: false }) }));
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it('trims the note and never lets approval alone, nonce knowledge or a member role execute', async () => {
  const proposal = await create({ args: correctionArguments({ note: `  ${CORRECTION_NOTE}  ` }) });
  expect(proposal.parameters.note).toBe(CORRECTION_NOTE);
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation' });
  await expect(approve(proposal, { context: context() })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_NOT_FOUND' });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'add_correction', container_id: CONTAINER_ID, source_entry_id: ENTRY_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it('executes once after typed confirmation with the exact reviewed inputs and a stable key', async () => {
  const proposal = await create();
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toMatchObject({ proposal_id: proposal.id, status: 'executed' });
  expect(executed.result).toEqual(correctionResult());
  expect(ledger.addReviewedCorrection).toHaveBeenCalledTimes(1);
  expect(ledger.addReviewedCorrection).toHaveBeenCalledWith(expect.objectContaining({
    workspaceId: adminContext().workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
    data: { amount: '1500.00', note: CORRECTION_NOTE }, actorMemberId: adminContext().member.id,
    idempotencyKey: `agent:${proposal.id}`,
    reviewedCorrection: { userId: adminContext().userId, isAdmin: true, expected: proposal.before },
  }));
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'ledger_entry', targetId: CORRECTION_ID }));
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ status: 'executed', container_id: CONTAINER_ID, source_entry_id: ENTRY_ID, result: correctionResult() });
  expect(JSON.stringify(receipt)).not.toContain('idempotency_key');
});

it.each([
  ['the source disputed', () => ledger.getCorrectionContext.mockRejectedValueOnce(new BusinessRuleError('Only confirmed contributions'))],
  ['the source renamed contributor', () => ledger.getCorrectionContext.mockResolvedValueOnce(correctionContext({ contributor_display_name: 'Other' }))],
])('makes %s final before the typed confirmation executes', async (_label, change) => {
  const proposal = await create();
  const challenge = await approve(proposal);
  change();
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(ledger.addReviewedCorrection).not.toHaveBeenCalled();
});

it.each([
  ['a different amount', () => correctionRow({ original_amount: 1600, base_amount: 1600 })],
  ['a pending correction', () => correctionRow({ status: 'pending' })],
  ['a different link', () => correctionRow({ corrects_entry_id: OTHER_ID })],
  ['a different recorder', () => correctionRow({ recorded_by: OTHER_ID })],
  ['a different workspace', () => correctionRow({ workspace_id: OTHER_ID })],
])('never reports an unverified result: %s', async (_label, row) => {
  const proposal = await create();
  const challenge = await approve(proposal);
  ledger.addReviewedCorrection.mockImplementationOnce(async ({ idempotencyKey }) => ({ entry: { ...row(), idempotency_key: idempotencyKey } }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect(ledger.addReviewedCorrection).toHaveBeenCalledTimes(1);
  const receipt = await status(proposal);
  expect(receipt.status).toBe('indeterminate');
  expect(receipt).not.toHaveProperty('result');
});

it('reports a service conflict as a stale, failed and never replayed outcome', async () => {
  const proposal = await create();
  const challenge = await approve(proposal);
  ledger.addReviewedCorrection.mockRejectedValueOnce(new ConflictError('The ledger entry changed since review'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(confirm(proposal, challenge)).rejects.toBeDefined();
  expect((await status(proposal)).status).toBe('failed');
  expect(ledger.addReviewedCorrection).toHaveBeenCalledTimes(1);
});

describe('correction proposal contract', () => {
  const card = (overrides = {}) => ({
    id: randomUUID(), tool: 'add_correction', tier: 4, summary: CORRECTION_SUMMARY, parameters: correctionParameters(),
    before: correctionContext(), after: correctionAfter(), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
    expires_at: '2026-11-30T13:00:00.000Z', ...overrides,
  });
  it('accepts the consistent card', () => expect(proposalSchema.safeParse(card()).success).toBe(true));
  it.each([
    ['an after with another amount', { after: correctionAfter({ original_amount: '1.00', base_amount: '1.00' }) }],
    ['a negative amount', { parameters: correctionParameters({ amount: '-1500.00' }), after: correctionAfter({ original_amount: '-1500.00', base_amount: '-1500.00' }) }],
    ['a pending after', { after: correctionAfter({ status: 'pending' }) }],
    ['an after linked to another entry', { after: correctionAfter({ corrects_entry_id: OTHER_ID }) }],
    ['parameters for another source', { parameters: correctionParameters({ source_entry_id: OTHER_ID }) }],
    ['parameters for another container', { parameters: correctionParameters({ container_id: OTHER_ID }) }],
    ['a pending source', { before: correctionContext({ status: 'pending' }) }],
    ['a source with a cycle', { before: correctionContext({ cycle_id: OTHER_ID }) }],
    ['a Tier 3 card', { tier: 3 }],
    ['a card without secondary confirmation', { secondary_confirmation: undefined }],
    ['a different summary', { summary: 'Adjust the contribution.' }],
  ])('rejects %s', (_label, overrides) => expect(proposalSchema.safeParse(card(overrides)).success).toBe(false));
});
