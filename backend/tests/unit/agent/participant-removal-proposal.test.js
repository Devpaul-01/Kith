jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/participant.service', () => ({ getParticipantRemovalContext: jest.fn(), removeReviewedParticipant: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/participant-removal-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-participant-removal');

const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;
const adminMember = h.adminMember;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'remove_participant', selection: h.removalContext(), args: {},
  turnId: SESSION_ID, redisFactory: () => redis, ...overrides,
});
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
const setNative = (impl) => participants.removeReviewedParticipant.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, participantId: h.PARTICIPANT_ID, ...overrides });
const echoResult = (overrides) => async () => h.result(overrides);
const resultFor = (overrides = {}) => h.result(overrides);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  participants.getParticipantRemovalContext.mockReset().mockResolvedValue(h.removalContext());
  participants.removeReviewedParticipant.mockReset().mockImplementation(echoResult());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool that takes no arguments, with no immediate executor', async () => {
  expect(domain.removeParticipantDefinition).toMatchObject({ name: 'remove_participant', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.removeParticipantDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties ?? {})).toEqual([]);
  expect(description).toMatch(/permanently deleted/i);
  expect(description).toMatch(/preserved/i);
  expect(description).toMatch(/confirmed or resolved ledger entry in the container cannot be removed/i);
  await expect(executeReadTool({ name: 'remove_participant', args: {}, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectParticipantRemoval(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(participants.getParticipantRemovalContext).not.toHaveBeenCalled();
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it('normalizes the explicit ID and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectParticipantRemoval(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase(), participantId: h.PARTICIPANT_ID.toUpperCase() }));
  expect(selected).toEqual(h.removalContext());
  expect([selected, selected.container, selected.participant, selected.effects].every(Object.isFrozen)).toBe(true);
  expect(participants.getParticipantRemovalContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    participantId: h.PARTICIPANT_ID, callerId: adminContext().member.id, userId: adminContext().userId });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it.each([{ containerId: 'x' }, { containerId: undefined }, { participantId: 'x' }, { participantId: undefined }])('rejects an invalid selection %j before service access', async (ids) => {
  await expect(domain.selectParticipantRemoval(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.getParticipantRemovalContext).not.toHaveBeenCalled();
});

it('rejects a selection belonging to another admin, workspace or container', async () => {
  for (const wrong of [h.removalContext({}, {}, {}, { actor_member_id: OTHER_ID }), h.removalContext({}, {}, {}, { workspace_id: OTHER_ID })]) {
    participants.getParticipantRemovalContext.mockResolvedValue(wrong);
    await expect(domain.selectParticipantRemoval(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.removalContext({ container_id: OTHER_ID }), h.removalContext({}, { participant_id: OTHER_ID }), { ...h.removalContext(), extra: 1 },
    h.removalContext({}, {}, { paid_entry_count: 1 })]) {
    participants.getParticipantRemovalContext.mockResolvedValue(wrong);
    await expect(domain.selectParticipantRemoval(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  [null], [[]],
  ...['container_id', 'participant_id', 'workspace_member_id', 'force', 'hard_delete', 'removed_at', 'status', 'member_id', 'notify', 'reason',
    'confirmation_token', 'conversation_id', 'keep_targets', 'delete_tasks', 'delete_entries'].map((field) => [{ [field]: OTHER_ID }]),
])('rejects every model-supplied argument: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card that shows the real counts and the history deleted with the participant', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'remove_participant', tier: 4, summary: 'Remove the selected participant.',
    parameters: h.parameters(), before: h.removalContext(), after: h.after(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toEqual(proposalSchema.parse({ ...proposal }).after);
  expect(proposal.after.participant).toMatchObject({ participant_record: 'removed', display_name: 'Tunde Bello', container_name: 'Family savings pool' });
  expect(proposal.after.effects).toMatchObject({ member_account: 'unchanged', paid_entry_count: 0, notification: 'none',
    deleted_with_participant: { target_count: 4, carry_forward_count: 1, irreversible: true } });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'container', targetId: h.CONTAINER_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it.each(['active', 'completed', 'archived', 'cancelled'])('creates a card for a participant of a %s container', async (statusValue) => {
  const selection = h.removalContext({ status: statusValue });
  participants.getParticipantRemovalContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.before.container.status).toBe(statusValue);
  expect(proposal.after.participant.participant_record).toBe('removed');
});

it('stays within the storage limit even with maximum-size multi-byte names', async () => {
  const selection = h.removalContext({ name: '漢'.repeat(500) }, { display_name: '漢'.repeat(500), role: '漢'.repeat(2000) });
  participants.getParticipantRemovalContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'remove_participant', container_id: h.CONTAINER_ID, participant_id: h.PARTICIPANT_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
  expect(participants.removeReviewedParticipant).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    participantId: h.PARTICIPANT_ID, expected: proposal.before, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(participants.removeReviewedParticipant.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'remove_participant', container_id: h.CONTAINER_ID, participant_id: h.PARTICIPANT_ID, status: 'executed', result: resultFor() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
  expect(participants.getParticipantRemovalContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  [{ name: 'Renamed' }, {}, {}], [{ updated_at: '2026-12-06T00:00:00.000Z' }, {}, {}], [{ status: 'archived' }, {}, {}], [{ enable_money: false }, {}, {}],
  [{}, { role: 'Chair' }, {}], [{}, { money_enabled: false }, {}], [{}, { tasks_enabled: false }, {}], [{}, { display_name: 'Renamed' }, {}],
  [{}, { member_active: false }, {}], [{}, { exclude_from_public: true }, {}],
  [{}, {}, { unsettled_entry_count: 7 }], [{}, {}, { open_task_count: 0 }], [{}, {}, { target_count: 9 }], [{}, {}, { carry_forward_count: 0 }],
])('fails confirmation after the reviewed participant, container or counts changed: %j %j %j', async (container, participant, effects) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getParticipantRemovalContext.mockResolvedValue(h.removalContext(container, participant, effects));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different container or participant than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getParticipantRemovalContext.mockResolvedValue(h.removalContext({ container_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  participants.getParticipantRemovalContext.mockResolvedValue(h.removalContext({}, { participant_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Participant missing'),
  new BusinessRuleError('Cannot remove participant with confirmed (or resolved) ledger entries'), new ConflictError('Changed')])
('requires a fresh card when eligibility, including the paid-entry restriction, is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  participants.getParticipantRemovalContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  participants.getParticipantRemovalContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'PARTICIPANT_REMOVAL_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'PARTICIPANT_REMOVAL_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(participants.removeReviewedParticipant).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'PARTICIPANT_REMOVAL_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { container_id: OTHER_ID }, { participant_id: OTHER_ID }, { workspace_member_id: OTHER_ID }, { workspace_member_id: null }, { participant_id: 'bad' }, { extra: 'PRIVATE' },
])('never certifies a result that differs from the reviewed card: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => ({ ...h.result(), ...changes }));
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
  participants.getParticipantRemovalContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact participant', async () => {
  const proposal = await create();
  const effects = proposal.after.effects;
  const bad = [
    { after: { ...proposal.after, participant: { ...proposal.after.participant, participant_id: OTHER_ID } } },
    { after: { ...proposal.after, participant: { ...proposal.after.participant, container_id: OTHER_ID } } },
    { after: { ...proposal.after, participant: { ...proposal.after.participant, workspace_member_id: OTHER_ID } } },
    { after: { ...proposal.after, participant: { ...proposal.after.participant, display_name: 'Renamed' } } },
    { after: { ...proposal.after, participant: { ...proposal.after.participant, container_name: 'Renamed' } } },
    { after: { ...proposal.after, effects: { ...effects, member_account: 'deleted' } } },
    { after: { ...proposal.after, effects: { ...effects, notification: 'sent' } } },
    { after: { ...proposal.after, effects: { ...effects, deleted_with_participant: { ...effects.deleted_with_participant, target_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, deleted_with_participant: { ...effects.deleted_with_participant, carry_forward_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, preserved: { ...effects.preserved, open_task_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, preserved: { ...effects.preserved, tasks: 'deleted' } } } },
    { parameters: { ...proposal.parameters, container_id: OTHER_ID } }, { parameters: { ...proposal.parameters, participant_id: OTHER_ID } },
    { parameters: { ...proposal.parameters, force: true } }, { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, participant_id: OTHER_ID }).success).toBe(false);
  const { participant_id: _omitted, ...withoutParticipant } = receipt;
  expect(proposalStatusSchema.safeParse(withoutParticipant).success).toBe(false);
  for (const field of ['container_id', 'participant_id', 'workspace_member_id']) {
    const saved = await stored(proposal);
    saved.record.result[field] = OTHER_ID;
    await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
    await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
    expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
      .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
    saved.record.result[field] = h.result()[field];
    await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  }
  expect(participants.removeReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('uses the container as the audit target and exposes only the container and participant identity in the status', () => {
  expect(domain.getAuditTarget({ parameters: h.parameters() })).toEqual({ targetType: 'container', targetId: h.CONTAINER_ID });
  expect(domain.getStatusTarget({ parameters: h.parameters() })).toEqual({ container_id: h.CONTAINER_ID, participant_id: h.PARTICIPANT_ID });
});
