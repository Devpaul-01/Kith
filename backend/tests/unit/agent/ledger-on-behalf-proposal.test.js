jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getOnBehalfContext: jest.fn(), createReviewedOnBehalfEntry: jest.fn(), assertNoRecentDuplicate: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const ledger = require('../../../src/services/ledger.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/ledger-on-behalf-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, RECORD_FOR_MEMBER_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { context: memberContext } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, PROXY_ID, OTHER_ID, adminContext, adminMember, onBehalfContext, onBehalfArguments, onBehalfParameters,
  onBehalfPlan, onBehalfResult, entryRow,
} = require('../../helpers/agent-on-behalf');

const actor = adminContext();
let redis;
const create = (proxy = false, overrides = {}) => createProposal({ context: actor, tool: 'record_contribution_for_member',
  selection: onBehalfContext({ proxy }), args: onBehalfArguments(), turnId: randomUUID(), redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });
const confirm = (proposal, challenge) => confirmProposal({ context: actor, proposalId: proposal.id,
  data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis });
const status = (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  ledger.assertNoRecentDuplicate.mockReset().mockResolvedValue();
  ledger.getOnBehalfContext.mockReset().mockResolvedValue(onBehalfContext());
  ledger.createReviewedOnBehalfEntry.mockReset().mockImplementation(async ({ entryId, reviewedOnBehalf }) => ({
    entry: entryRow({ entryId, proxy: reviewedOnBehalf.expected.contributor_is_proxy }), idempotent: false }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin-only Tier 4 tool whose model parameters are only amount, currency, payment method and note', async () => {
  expect(domain.recordContributionForMemberDefinition).toMatchObject({ name: 'record_contribution_for_member', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.recordContributionForMemberDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(Object.keys(tool.function.parameters.properties).sort()).toEqual(['amount', 'currency', 'note', 'payment_method']);
  expect(description).toMatch(/CONFIRMED IMMEDIATELY/);
  expect(description).toMatch(/never for the admin themselves/);
  await expect(executeReadTool({ name: 'record_contribution_for_member', args: onBehalfArguments(), context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
});

it.each([memberContext(), null])('denies a non-admin or invalid context before any service access', async (who) => {
  await expect(domain.selectOnBehalf({ context: who, containerId: CONTAINER_ID, contributorId: OTHER_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create(false, { context: who })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(ledger.getOnBehalfContext).not.toHaveBeenCalled();
});

it('freezes the reviewed member after fresh verification, normalizing mixed-case IDs', async () => {
  const containerId = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
  const contributorId = 'fedcbafe-dcba-4fed-8cba-fedcbafedcba';
  ledger.getOnBehalfContext.mockResolvedValue(onBehalfContext({ overrides: { container_id: containerId, contributor_id: contributorId } }));
  const selected = await domain.selectOnBehalf({ context: actor, containerId: containerId.toUpperCase(), contributorId: contributorId.toUpperCase() });
  expect(Object.isFrozen(selected)).toBe(true);
  expect(ledger.getOnBehalfContext).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, containerId, contributorId,
    callerId: actor.member.id, userId: actor.userId });
});

it.each([
  [{}, 'nothing'], [{ amount: '2500.00' }, 'no currency'], [onBehalfArguments({ amount: '-5' }), 'negative'], [onBehalfArguments({ amount: '0' }), 'zero'],
  [onBehalfArguments({ amount: '1.234' }), 'sub-cent'], [onBehalfArguments({ amount: 2500 }), 'a number'], [onBehalfArguments({ currency: 'USD' }), 'foreign currency'],
  [onBehalfArguments({ currency: 'BTC' }), 'crypto'], [onBehalfArguments({ payment_method: 'crypto' }), 'crypto method'],
  ...['contributor_id', 'container_id', 'status', 'force', 'cycle_id', 'is_crypto', 'confirmed_by', 'recorded_by', 'base_amount'].map((field) => [
    onBehalfArguments({ [field]: OTHER_ID }), `model-controlled ${field}`]),
])('rejects invalid arguments (%j: %s) before any card or write', async (args) => {
  await expect(create(false, { args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
});

it.each([
  { actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }, { contributor_id: actor.member.id },
  { contributor_is_proxy: true, proxy_managed_by: null }, { contributor_is_proxy: false, proxy_managed_by: actor.member.id },
  { contributor_is_proxy: true, proxy_managed_by: OTHER_ID },
])('rejects a review outside the admin rules: %j', async (changes) => {
  await expect(create(false, { selection: { ...onBehalfContext(), ...changes } })).rejects.toBeDefined();
  expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
});

describe.each([[false], [true]])('proxy=%s', (proxy) => {
  beforeEach(() => ledger.getOnBehalfContext.mockResolvedValue(onBehalfContext({ proxy })));

  it('refuses to prepare a card for an amount recently recorded for the same member', async () => {
    const { ConflictError } = require('../../../src/utils/errors');
    ledger.assertNoRecentDuplicate.mockRejectedValue(new ConflictError('Possible duplicate contribution detected', { existing_entry_id: 'e1' }));
    await expect(create(proxy)).rejects.toMatchObject({
      code: 'BUSINESS_RULE_VIOLATION', message: expect.stringMatching(/already recorded for this member.*last 10 minutes/),
    });
    expect(ledger.assertNoRecentDuplicate).toHaveBeenCalledWith(expect.objectContaining({ contributorId: expect.any(String), containerId: expect.any(String) }));
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });

  it('shows a truthful Tier 4 card: confirmed immediately, with the proxy action noted', async () => {
    const proposal = await create(proxy);
    expect(proposal).toEqual({ id: expect.any(String), tool: 'record_contribution_for_member', tier: 4, summary: RECORD_FOR_MEMBER_SUMMARY,
      parameters: onBehalfParameters({ proxy }), before: onBehalfContext({ proxy }), after: onBehalfPlan({ proxy }),
      secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
    expect(proposal.after.status).toBe('confirmed');
    expect(proposal.after.proxy_action_recorded).toBe(proxy);
    expect(RECORD_FOR_MEMBER_SUMMARY).toMatch(/confirmed immediately/);
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });

  it('needs approval then a separate typed confirmation and executes exactly once with the proposal ID as the entry ID', async () => {
    const proposal = await create(proxy);
    const challenge = await approve(proposal);
    expect(challenge.status).toBe('awaiting_confirmation');
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
    const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
    const executed = outcomes.find((o) => o.status === 'fulfilled').value;
    expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: onBehalfResult({ proxy, entryId: proposal.id }) });
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledTimes(1);
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: proposal.id, actorMemberId: actor.member.id,
      data: proposal.parameters, reviewedOnBehalf: { userId: actor.userId, expected: proposal.before } }));
    expect(await status(proposal)).toMatchObject({ status: 'executed', container_id: CONTAINER_ID, contributor_id: proxy ? PROXY_ID : OTHER_ID });
    const receipts = await getProposalReceipts({ context: actor, proposals: [proposal], redisFactory: () => redis });
    expect(receipts[0]).toMatchObject({ tool: 'record_contribution_for_member', status: 'executed' });
    expect(JSON.stringify(receipts)).not.toContain('idempotency_key');
  });

  it.each([
    ['the contributor deactivated', () => ledger.getOnBehalfContext.mockRejectedValueOnce(new BusinessRuleError('The contributor must be an active member'))],
    ['the member renamed', () => ledger.getOnBehalfContext.mockResolvedValueOnce(onBehalfContext({ proxy, overrides: { contributor_display_name: 'Other' } }))],
  ])('makes %s final before the typed confirmation executes', async (_label, change) => {
    const proposal = await create(proxy);
    const challenge = await approve(proposal);
    change();
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['a different amount', (e) => ({ ...e, original_amount: 1, base_amount: 1 })], ['a pending entry', (e) => ({ ...e, status: 'pending', confirmed_by: null, confirmed_at: null })],
    ['another contributor', (e) => ({ ...e, contributor_id: OTHER_ID === e.contributor_id ? PROXY_ID : OTHER_ID })], ['another workspace', (e) => ({ ...e, workspace_id: OTHER_ID })],
    ['a different key', (e) => ({ ...e, idempotency_key: 'agent:x' })], ['a cycle', (e) => ({ ...e, cycle_id: PROXY_ID })],
  ])('never reports an unverified result: %s', async (_label, mutate) => {
    const proposal = await create(proxy);
    const challenge = await approve(proposal);
    ledger.createReviewedOnBehalfEntry.mockImplementationOnce(async ({ entryId }) => ({ entry: mutate(entryRow({ entryId, proxy })) }));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledTimes(1);
    const receipt = await status(proposal);
    expect(receipt.status).toBe('indeterminate');
    expect(receipt).not.toHaveProperty('result');
  });

  it('reports a service conflict as stale, failed and never replayed', async () => {
    const proposal = await create(proxy);
    const challenge = await approve(proposal);
    ledger.createReviewedOnBehalfEntry.mockRejectedValueOnce(new ConflictError('changed since review'));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    await expect(confirm(proposal, challenge)).rejects.toBeDefined();
    expect(ledger.createReviewedOnBehalfEntry).toHaveBeenCalledTimes(1);
  });
});

describe('on-behalf proposal contract', () => {
  const card = (overrides = {}) => ({ id: randomUUID(), tool: 'record_contribution_for_member', tier: 4, summary: RECORD_FOR_MEMBER_SUMMARY,
    parameters: onBehalfParameters(), before: onBehalfContext(), after: onBehalfPlan(), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
    expires_at: '2026-11-30T13:00:00.000Z', ...overrides });
  it('accepts consistent cards', () => {
    expect(proposalSchema.safeParse(card()).success).toBe(true);
    expect(proposalSchema.safeParse(card({ parameters: onBehalfParameters({ proxy: true }), before: onBehalfContext({ proxy: true }), after: onBehalfPlan({ proxy: true }) })).success).toBe(true);
  });
  it.each([
    ['a pending after (it must state confirmation)', { after: onBehalfPlan({ overrides: { status: 'pending', confirmed_by: null } }) }],
    ['an after with another amount', { after: onBehalfPlan({ overrides: { original_amount: '1.00', base_amount: '1.00' } }) }],
    ['a proxy flag that does not match the member', { after: onBehalfPlan({ overrides: { proxy_action_recorded: true } }) }],
    ['parameters for another member', { parameters: onBehalfParameters({ overrides: { contributor_id: OTHER_ID === onBehalfParameters().contributor_id ? PROXY_ID : OTHER_ID } }) }],
    ['parameters for another container', { parameters: onBehalfParameters({ overrides: { container_id: OTHER_ID } }) }],
    ['a foreign currency', { parameters: onBehalfParameters({ overrides: { currency: 'USD' } }) }],
    ['a self contribution (admin as contributor)', { before: onBehalfContext({ overrides: { contributor_id: actor.member.id } }), parameters: onBehalfParameters({ overrides: { contributor_id: actor.member.id } }), after: onBehalfPlan({ overrides: { contributor_id: actor.member.id } }) }],
    ['a proxy managed by someone else', { before: onBehalfContext({ proxy: true, overrides: { proxy_managed_by: OTHER_ID } }), parameters: onBehalfParameters({ proxy: true }), after: onBehalfPlan({ proxy: true }) }],
    ['a recurring container', { before: onBehalfContext({ overrides: { container_type: 'recurring' } }) }],
    ['a Tier 2 card', { tier: 2 }], ['no secondary confirmation', { secondary_confirmation: undefined }], ['a different summary', { summary: 'Add a contribution.' }],
  ])('rejects %s', (_label, overrides) => expect(proposalSchema.safeParse(card(overrides)).success).toBe(false));
});
