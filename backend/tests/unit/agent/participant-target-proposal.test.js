jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/participant.service', () => ({
  getParticipantAdditionContext: jest.fn(), addParticipants: jest.fn(), getTargetSetContext: jest.fn(), setReviewedTarget: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/participant-target-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember } = require('../../helpers/agent-participant-addition');
const { CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, TARGET_ID, storedTarget, targetContext, targetParameters, targetAfterState } = require('../../helpers/agent-participant-target');

const ARGS = { amount: 7500.5, due_date: '2099-06-30' };
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const SESSION_ID = '77777777-7777-4777-8777-777777777777';

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'set_target', selection: targetContext(), args: ARGS,
  turnId: SESSION_ID, redisFactory: () => redis, ...overrides,
});
const approve = (proposal, overrides = {}) => decideProposal({
  context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis, ...overrides,
});
const confirm = (proposal, challenge, overrides = {}) => confirmProposal({
  context: adminContext(), proposalId: proposal.id,
  data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis, ...overrides,
});
const status = (proposal, overrides = {}) => getProposalStatus({
  context: adminContext(), proposalId: proposal.id, redisFactory: () => redis, ...overrides,
});
const stored = async (proposal) => {
  const key = (await redis.keys('kith:agent-proposal:*')).find((value) => value.endsWith(`:${proposal.id}`));
  return { key, record: JSON.parse(await redis.get(key)) };
};
const setNative = (impl) => participants.setReviewedTarget.mockImplementation(impl);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  participants.getTargetSetContext.mockReset().mockResolvedValue(targetContext());
  participants.setReviewedTarget.mockReset().mockImplementation(async () => targetAfterState({ due_date: '2099-06-30' }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool exposing only the amount and due date, with no immediate executor', async () => {
  expect(domain.setTargetDefinition).toMatchObject({ name: 'set_target', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.setTargetDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ type: 'object', required: ['amount'], additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties)).toEqual(['amount', 'due_date']);
  expect(description).toMatch(/base currency/i);
  expect(description).toMatch(/not changed|never claim/i);
  await expect(executeReadTool({ name: 'set_target', args: ARGS, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectTargetSet({ context: actor, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(participants.getTargetSetContext).not.toHaveBeenCalled();
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it('normalizes explicit IDs and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectTargetSet({ context: adminContext(), containerId: CONTAINER_ID.toUpperCase(), participantId: PARTICIPANT_ID.toUpperCase() });
  expect(selected).toEqual(targetContext());
  expect([selected, selected.participant, selected.current_target].every(Object.isFrozen)).toBe(true);
  expect(participants.getTargetSetContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: CONTAINER_ID,
    participantId: PARTICIPANT_ID, callerId: adminContext().member.id, userId: adminContext().userId });
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it.each([{ container_id: 'x', participant_id: PARTICIPANT_ID }, { container_id: CONTAINER_ID, participant_id: 'x' }, {}])(
  'rejects an invalid selection %j before service access', async (ids) => {
    await expect(domain.selectTargetSet({ context: adminContext(), containerId: ids.container_id, participantId: ids.participant_id }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(participants.getTargetSetContext).not.toHaveBeenCalled();
  });

it('rejects a selection belonging to another admin or workspace', async () => {
  participants.getTargetSetContext.mockResolvedValue(targetContext({ actor_member_id: OTHER_ID }));
  await expect(domain.selectTargetSet({ context: adminContext(), containerId: CONTAINER_ID, participantId: PARTICIPANT_ID }))
    .rejects.toMatchObject({ code: 'FORBIDDEN' });
  participants.getTargetSetContext.mockResolvedValue(targetContext({ workspace_id: OTHER_ID }));
  await expect(domain.selectTargetSet({ context: adminContext(), containerId: CONTAINER_ID, participantId: PARTICIPANT_ID }))
    .rejects.toMatchObject({ code: 'FORBIDDEN' });
});

it.each([
  {}, null, [], { amount: 0 }, { amount: -1 }, { amount: 10.005 }, { amount: '10' }, { amount: 1e14 }, { amount: 10, due_date: 'soon' },
  ...['currency', 'target_currency', 'participant_id', 'container_id', 'set_by', 'workspace_member_id', 'cycle_id', 'is_current', 'override_type',
    'confirmation_token', 'conversation_id'].map((field) => ({ amount: 10, [field]: OTHER_ID })),
].map((args) => [args]))('rejects invalid amounts and model-controlled currency, identity or cycle fields: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('rejects a due date in the past and a target identical to the stored one before any state is saved', async () => {
  await expect(create({ args: { amount: 10, due_date: '2020-01-01' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(create({ args: { amount: 5000, due_date: '2026-12-31' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card with the stored previous target, the exact new base-currency target and the untouched cycle targets', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'set_target', tier: 4, summary: 'Set the selected participant\'s contribution target.',
    parameters: targetParameters({ due_date: '2099-06-30' }), before: targetContext(),
    after: targetAfterState({ due_date: '2099-06-30' }), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toMatchObject({ target_currency: 'NGN',
    previous_target: { target_id: TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-12-31' }, existing_cycle_targets_unchanged: 0 });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'container', targetId: CONTAINER_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it('derives the currency from the workspace and reports no previous target as none', async () => {
  const selection = targetContext({ workspace_base_currency: 'GBP' }, {}, null);
  participants.getTargetSetContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { amount: 12 } });
  expect(proposal.parameters).toEqual(targetParameters({ target_amount: 12, target_currency: 'GBP', due_date: null }));
  expect(proposal.after).toMatchObject({ target_currency: 'GBP', previous_target: null, due_date: null });
});

it('states the recurring scope and exact number of existing cycle targets that stay unchanged', async () => {
  const selection = targetContext({ container_type: 'recurring', generated_cycle_target_count: 4 });
  participants.getTargetSetContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.after).toMatchObject({ scope: 'recurring_base_target', existing_cycle_targets_unchanged: 4 });
});

it('shows a stored foreign-currency previous target as stored and sets the new target in the base currency', async () => {
  const selection = targetContext({}, {}, storedTarget({ target_currency: 'USD', target_amount: 12.5 }));
  participants.getTargetSetContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.after.previous_target).toEqual({ target_id: TARGET_ID, target_amount: 12.5, target_currency: 'USD', due_date: '2026-12-31' });
  expect(proposal.after.target_currency).toBe('NGN');
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'set_target', container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: targetAfterState({ due_date: '2099-06-30' }) });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
  expect(participants.setReviewedTarget).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: CONTAINER_ID,
    participantId: PARTICIPANT_ID, expected: proposal.before, parameters: proposal.parameters, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(participants.setReviewedTarget.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'set_target', container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, status: 'executed',
    result: targetAfterState({ due_date: '2099-06-30' }) });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
  expect(participants.getTargetSetContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('rejects a record that would exceed the storage limit once the full result is saved', async () => {
  const selection = targetContext({ container_name: '漢'.repeat(500) }, { display_name: '漢'.repeat(500) });
  participants.getTargetSetContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it.each([
  { container_updated_at: '2026-11-16T12:00:00.000Z' }, { container_name: 'Renamed' }, { generated_cycle_target_count: 2 },
  { workspace_base_currency: 'GBP' }, { current_target: storedTarget({ target_amount: 6000 }) }, { current_target: null },
  { current_target: storedTarget({ target_id: OTHER_ID }) },
])('fails confirmation after any reviewed context or stored target changed: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getTargetSetContext.mockResolvedValue(targetContext(changes));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Participant missing'), new BusinessRuleError('Money tracking off'), new ConflictError('Changed')])
('requires a fresh card when eligibility is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getTargetSetContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  participants.getTargetSetContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'PARTICIPANT_TARGET_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(participants.setReviewedTarget).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'PARTICIPANT_TARGET_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { target_amount: 7500 }, { target_currency: 'USD' }, { due_date: null }, { participant_id: OTHER_ID }, { container_id: OTHER_ID },
  { workspace_member_id: OTHER_ID }, { previous_target: null }, { previous_target: { ...targetAfterState().previous_target, target_id: OTHER_ID } },
  { scope: 'recurring_base_target' }, { existing_cycle_targets_unchanged: 9 }, { extra: 'PRIVATE' },
])('never certifies a result that differs from the reviewed card: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => ({ ...targetAfterState({ due_date: '2099-06-30' }), ...changes }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(JSON.stringify(await status(proposal).catch((error) => error.message))).not.toContain('PRIVATE');
});

it.each(['approve', 'confirm'])('finishes final auditing through %s from the saved result without fresh mutation checks', async (retry) => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_EXECUTED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('audit_pending');
  participants.getTargetSetContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: targetAfterState({ due_date: '2099-06-30' }) });
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact participant and target', async () => {
  const proposal = await create();
  expect(proposalSchema.safeParse({ ...proposal, after: { ...proposal.after, target_amount: 1 } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: { ...proposal.after, existing_cycle_targets_unchanged: 3 } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, participant_id: OTHER_ID } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, target_currency: 'USD' } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, tier: 3 }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, secondary_confirmation: undefined }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, participant_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  const saved = await stored(proposal);
  saved.record.result.target_amount = 1;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(participants.setReviewedTarget).toHaveBeenCalledTimes(1);
});

it('uses the container as the audit target and exposes only the participant identity in the status', () => {
  expect(domain.getAuditTarget({ parameters: targetParameters() })).toEqual({ targetType: 'container', targetId: CONTAINER_ID });
  expect(domain.getStatusTarget({ parameters: targetParameters() })).toEqual({ container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID });
});
