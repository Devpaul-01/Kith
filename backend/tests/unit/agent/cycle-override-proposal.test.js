jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/participant.service', () => ({
  getParticipantAdditionContext: jest.fn(), addParticipants: jest.fn(), getCycleOverrideContext: jest.fn(), applyReviewedCycleOverride: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/cycle-override-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember } = require('../../helpers/agent-participant-addition');
const h = require('../../helpers/agent-cycle-override');

const ADJUST = { override_type: 'adjust_target', amount: 7500.5, reason: h.REASON };
const SKIP = { override_type: 'skip_member', reason: h.REASON };
const PAUSE = { override_type: 'pause_pool', reason: h.REASON };
const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'override_cycle', selection: h.overrideContext(), args: ADJUST,
  turnId: SESSION_ID, redisFactory: () => redis, ...overrides,
});
const createPause = (overrides = {}) => create({ selection: h.overrideContext({}, {}, null), args: PAUSE, ...overrides });
const approve = (proposal, overrides = {}) => decideProposal({
  context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis, ...overrides,
});
const confirm = (proposal, challenge, overrides = {}) => confirmProposal({
  context: adminContext(), proposalId: proposal.id,
  data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis, ...overrides,
});
const status = (proposal) => getProposalStatus({ context: adminContext(), proposalId: proposal.id, redisFactory: () => redis });
const stored = async (proposal) => {
  const key = (await redis.keys('kith:agent-proposal:*')).find((value) => value.endsWith(`:${proposal.id}`));
  return { key, record: JSON.parse(await redis.get(key)) };
};
const setNative = (impl) => participants.applyReviewedCycleOverride.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, cycleId: h.CYCLE_ID, participantId: h.PARTICIPANT_ID, ...overrides });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  participants.getCycleOverrideContext.mockReset().mockResolvedValue(h.overrideContext());
  participants.applyReviewedCycleOverride.mockReset().mockImplementation(async () => h.adjustAfter());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool exposing only the override type, amount and reason, with no immediate executor', async () => {
  expect(domain.overrideCycleDefinition).toMatchObject({ name: 'override_cycle', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.overrideCycleDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(tool.function.parameters.required).toEqual(expect.arrayContaining(['override_type', 'reason']));
  expect(Object.keys(tool.function.parameters.properties).sort()).toEqual(['amount', 'override_type', 'reason']);
  expect(description).toMatch(/base currency/i);
  expect(description).toMatch(/never creates a target/i);
  await expect(executeReadTool({ name: 'override_cycle', args: ADJUST, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectCycleOverride(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(participants.getCycleOverrideContext).not.toHaveBeenCalled();
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('normalizes explicit IDs and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectCycleOverride(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase(), cycleId: h.CYCLE_ID.toUpperCase(),
    participantId: h.PARTICIPANT_ID.toUpperCase() }));
  expect(selected).toEqual(h.overrideContext());
  expect([selected, selected.cycle, selected.participant, selected.participant.current_target].every(Object.isFrozen)).toBe(true);
  expect(participants.getCycleOverrideContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    cycleId: h.CYCLE_ID, participantId: h.PARTICIPANT_ID, callerId: adminContext().member.id, userId: adminContext().userId });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('supports a pool-wide selection without a participant', async () => {
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext({}, {}, null));
  for (const participantId of [undefined, null]) {
    const selected = await domain.selectCycleOverride(selectArgs({ participantId }));
    expect(selected).toEqual(h.overrideContext({}, {}, null));
    expect(Object.isFrozen(selected)).toBe(true);
  }
  expect(participants.getCycleOverrideContext).toHaveBeenLastCalledWith(expect.objectContaining({ participantId: null }));
});

it.each([{ containerId: 'x' }, { cycleId: 'x' }, { participantId: 'x' }, { containerId: undefined }, { cycleId: undefined }])(
  'rejects an invalid selection %j before service access', async (ids) => {
    await expect(domain.selectCycleOverride(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(participants.getCycleOverrideContext).not.toHaveBeenCalled();
  });

it('rejects a selection belonging to another admin, workspace, container, cycle or participant', async () => {
  for (const wrong of [h.overrideContext({ actor_member_id: OTHER_ID }), h.overrideContext({ workspace_id: OTHER_ID })]) {
    participants.getCycleOverrideContext.mockResolvedValue(wrong);
    await expect(domain.selectCycleOverride(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.overrideContext({ container_id: OTHER_ID }), h.overrideContext({}, { cycle_id: OTHER_ID }),
    h.overrideContext({}, {}, { participant_id: OTHER_ID }), h.overrideContext({}, {}, null)]) {
    participants.getCycleOverrideContext.mockResolvedValue(wrong);
    await expect(domain.selectCycleOverride(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  {}, null, [], { override_type: 'pause_pool' }, { reason: 'x' }, { ...PAUSE, reason: '' }, { ...PAUSE, reason: 'x'.repeat(501) },
  { ...PAUSE, override_type: 'delete_cycle' }, { ...ADJUST, amount: 0 }, { ...ADJUST, amount: -1 }, { ...ADJUST, amount: 10.005 },
  { ...ADJUST, amount: '10' }, { ...ADJUST, amount: 1e14 }, { ...ADJUST, amount: undefined }, { ...SKIP, amount: 10 },
  ...['currency', 'new_currency', 'participant_id', 'member_id', 'container_id', 'cycle_id', 'set_by', 'new_target', 'created_by',
    'confirmation_token', 'conversation_id'].map((field) => ({ ...ADJUST, [field]: OTHER_ID })),
].map((args) => [args]))('rejects invalid arguments and model-controlled identity, currency or cycle fields: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('rejects rule violations before any state is saved', async () => {
  // pause with a participant selected, member override without one, paid cycle, paid member, no-op adjustment
  await expect(create({ args: PAUSE })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(create({ selection: h.overrideContext({}, {}, null), args: SKIP })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(create({ selection: h.overrideContext({}, {}, null), args: ADJUST })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(create({ selection: h.overrideContext({}, { paid_entry_count: 2 }, null), args: PAUSE })).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  await expect(create({ selection: h.overrideContext({}, {}, { paid_entry_count: 1 }), args: SKIP })).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  await expect(create({ args: { ...ADJUST, amount: 5000 } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('allows adjusting a member who already paid in the cycle', async () => {
  const selection = h.overrideContext({}, { paid_entry_count: 3 }, { paid_entry_count: 2 });
  participants.getCycleOverrideContext.mockResolvedValue(selection);
  await expect(create({ selection })).resolves.toMatchObject({ tool: 'override_cycle', after: h.adjustAfter() });
});

it('creates a complete Tier 4 adjustment card with the stored previous target and the exact new base-currency target', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'override_cycle', tier: 4, summary: 'Apply the selected override to the selected cycle.',
    parameters: h.adjustParameters(), before: h.overrideContext(), after: h.adjustAfter(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toMatchObject({ cycle_status_after: 'open', effect: 'member_target_replaced', reason: h.REASON,
    previous_target: { target_id: h.TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-11-30' },
    new_target: { target_amount: 7500.5, target_currency: 'NGN', due_date: '2026-11-30' } });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'container_cycle', targetId: h.CYCLE_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('creates skip and pause cards that state their real effect and do not claim target changes they do not make', async () => {
  const skip = await create({ args: SKIP });
  expect(skip.after).toEqual(h.skipAfter());
  expect(skip.after).toMatchObject({ new_target: null, effect: 'member_target_removed' });
  const selection = h.overrideContext({}, {}, null);
  participants.getCycleOverrideContext.mockResolvedValue(selection);
  const pause = await createPause();
  expect(pause.after).toEqual(h.pauseAfter());
  expect(pause.after).toMatchObject({ cycle_status_after: 'skipped', previous_target: null, new_target: null, participant_id: null,
    effect: 'cycle_skipped_member_targets_kept' });
});

it('derives the currency from the workspace and shows a stored foreign-currency previous target as stored', async () => {
  const selection = h.overrideContext({ workspace_base_currency: 'GBP' }, {}, { current_target: h.cycleTarget({ target_currency: 'USD', target_amount: 12.5 }) });
  participants.getCycleOverrideContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.parameters).toEqual(h.adjustParameters({ new_currency: 'GBP' }));
  expect(proposal.after.previous_target).toEqual({ target_id: h.TARGET_ID, target_amount: 12.5, target_currency: 'USD', due_date: '2026-11-30' });
  expect(proposal.after.new_target).toMatchObject({ target_currency: 'GBP' });
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'override_cycle', container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID,
    participant_id: h.PARTICIPANT_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('reports a null participant in the receipt of a pool-wide pause', async () => {
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext({}, {}, null));
  const proposal = await createPause();
  await approve(proposal);
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'override_cycle', cycle_id: h.CYCLE_ID, participant_id: null, status: 'awaiting_confirmation' });
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: h.adjustAfter() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    cycleId: h.CYCLE_ID, participantId: h.PARTICIPANT_ID, expected: proposal.before, parameters: proposal.parameters, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(participants.applyReviewedCycleOverride.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'override_cycle', container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: h.PARTICIPANT_ID,
    status: 'executed', result: h.adjustAfter() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
  expect(participants.getCycleOverrideContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('executes a pool-wide pause with a null participant', async () => {
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext({}, {}, null));
  setNative(async () => h.pauseAfter());
  const proposal = await createPause(); const challenge = await approve(proposal);
  await expect(confirm(proposal, challenge)).resolves.toEqual({ proposal_id: proposal.id, status: 'executed', result: h.pauseAfter() });
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledWith(expect.objectContaining({ participantId: null, cycleId: h.CYCLE_ID }));
  expect(await status(proposal)).toMatchObject({ participant_id: null, cycle_id: h.CYCLE_ID, status: 'executed', result: h.pauseAfter() });
});

it('stays within the storage limit with maximum-size text', async () => {
  const selection = h.overrideContext({ container_name: '漢'.repeat(500) }, {}, { display_name: '漢'.repeat(500) });
  participants.getCycleOverrideContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { ...ADJUST, reason: '漢'.repeat(500) } });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it.each([
  { container_updated_at: '2026-11-16T12:00:00.000Z' }, { container_name: 'Renamed' }, { workspace_base_currency: 'GBP' },
])('fails confirmation after the reviewed container context changed: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext(changes));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it.each([
  [{}, { status: 'upcoming' }, {}], [{}, { paid_entry_count: 1 }, {}], [{}, { cycle_end: '2026-12-01' }, {}],
  [{}, {}, { paid_entry_count: 1 }], [{}, {}, { current_target: h.cycleTarget({ target_amount: 6000 }) }],
  [{}, {}, { current_target: h.cycleTarget({ target_id: OTHER_ID }) }], [{}, {}, { display_name: 'Renamed' }],
])('fails confirmation after the reviewed cycle, paid counts or cycle target changed: %j %j %j', async (changes, cycle, participant) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext(changes, cycle, participant));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different selection shape than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext({}, {}, null));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Cycle missing'), new BusinessRuleError('Cycle closed'), new ConflictError('Changed')])
('requires a fresh card when eligibility is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getCycleOverrideContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  participants.getCycleOverrideContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'CYCLE_OVERRIDE_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(participants.applyReviewedCycleOverride).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'CYCLE_OVERRIDE_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { cycle_status_after: 'skipped' }, { override_type: 'skip_member' }, { effect: 'member_target_removed' }, { reason: 'other' },
  { participant_id: OTHER_ID }, { container_id: OTHER_ID }, { cycle_id: OTHER_ID }, { workspace_member_id: OTHER_ID }, { cycle_number: 12 },
  { previous_target: null }, { previous_target: { ...h.adjustAfter().previous_target, target_id: OTHER_ID } },
  { new_target: null }, { new_target: { ...h.adjustAfter().new_target, target_amount: 7500 } },
  { new_target: { ...h.adjustAfter().new_target, target_currency: 'USD' } }, { extra: 'PRIVATE' },
])('never certifies a result that differs from the reviewed card: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => ({ ...h.adjustAfter(), ...changes }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(JSON.stringify(await status(proposal).catch((error) => error.message))).not.toContain('PRIVATE');
});

it('never certifies a pause result that claims target changes', async () => {
  participants.getCycleOverrideContext.mockResolvedValue(h.overrideContext({}, {}, null));
  const proposal = await createPause(); const challenge = await approve(proposal);
  setNative(async () => h.adjustAfter({ override_type: 'pause_pool' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
});

it.each(['approve', 'confirm'])('finishes final auditing through %s from the saved result without fresh mutation checks', async (retry) => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_EXECUTED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('audit_pending');
  participants.getCycleOverrideContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: h.adjustAfter() });
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact cycle, participant and override', async () => {
  const proposal = await create();
  const bad = [{ after: { ...proposal.after, effect: 'member_target_removed' } }, { after: { ...proposal.after, reason: 'other' } },
    { after: { ...proposal.after, new_target: null } }, { parameters: { ...proposal.parameters, participant_id: OTHER_ID } },
    { parameters: { ...proposal.parameters, cycle_id: OTHER_ID } }, { parameters: { ...proposal.parameters, new_currency: 'USD' } },
    { parameters: { ...proposal.parameters, override_type: 'pause_pool' } }, { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  for (const changes of [{ participant_id: OTHER_ID }, { participant_id: null }, { container_id: OTHER_ID }, { cycle_id: OTHER_ID }]) {
    expect(proposalStatusSchema.safeParse({ ...receipt, ...changes }).success).toBe(false);
  }
  const saved = await stored(proposal);
  saved.record.result.new_target.target_amount = 1;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(participants.applyReviewedCycleOverride).toHaveBeenCalledTimes(1);
});

it('uses the cycle as the audit target and exposes only the cycle and participant identity in the status', () => {
  const parameters = h.adjustParameters();
  expect(domain.getAuditTarget({ parameters })).toEqual({ targetType: 'container_cycle', targetId: h.CYCLE_ID });
  expect(domain.getStatusTarget({ parameters })).toEqual({ container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: h.PARTICIPANT_ID });
  expect(domain.getStatusTarget({ parameters: h.pauseParameters() })).toEqual({ container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: null });
});
