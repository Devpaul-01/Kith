jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/participant.service', () => ({
  getParticipantAdditionContext: jest.fn(), addParticipants: jest.fn(), getParticipantUpdateContext: jest.fn(), updateReviewedParticipant: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/participant-update-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { proposalSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember } = require('../../helpers/agent-participant-addition');
const {
  CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, updateContext, updateAfterState,
} = require('../../helpers/agent-participant-update');

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'update_participant', selection: updateContext(), args: { money_enabled: true, role: 'Host' },
  turnId: randomUUID(), redisFactory: () => redis, ...overrides,
});
const decide = (proposal, overrides = {}) => decideProposal({
  context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve',
  redisFactory: () => redis, ...overrides,
});
const status = (proposal, overrides = {}) => getProposalStatus({
  context: adminContext(), proposalId: proposal.id, redisFactory: () => redis, ...overrides,
});

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  participants.getParticipantUpdateContext.mockReset().mockResolvedValue(updateContext());
  participants.updateReviewedParticipant.mockReset().mockImplementation(async (call) => updateAfterState(
    { ...call.changes, ...Object.fromEntries(Object.entries(call.changes).filter(([, v]) => v === undefined)) }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });


const HOST_RESULT = () => updateAfterState({ money_enabled: true, role: 'Host' });
const setNative = (impl) => participants.updateReviewedParticipant.mockImplementation(impl);
const nativeHost = (changes = {}) => async () => ({ ...HOST_RESULT(), ...changes });

it('registers an admin Tier 3 tool that is not a read tool', async () => {
  expect(domain.updateParticipantDefinition).toMatchObject({ name: 'update_participant', tier: 3, minRole: 'admin' });
  expect(domain.updateParticipantDefinition.parameterSchema.safeParse({ role: 'x' }).success).toBe(true);
  expect(domain.updateParticipantDefinition.parameterSchema.safeParse({}).success).toBe(false);
  await expect(executeReadTool({ name: 'update_participant', args: { role: 'x' }, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('reads the explicit container and participant through the native service using authenticated identity', async () => {
  const selected = await domain.selectParticipantUpdate({ context: adminContext(), containerId: CONTAINER_ID, participantId: PARTICIPANT_ID });
  expect(selected).toEqual(updateContext());
  expect(Object.isFrozen(selected)).toBe(true);
  expect(participants.getParticipantUpdateContext).toHaveBeenCalledWith({ workspaceId: context().workspace.id,
    containerId: CONTAINER_ID, participantId: PARTICIPANT_ID, callerId: context().member.id, userId: context().userId });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('denies every direct handler to members before native service access', async () => {
  const proposal = await create();
  jest.clearAllMocks();
  for (const operation of [
    () => domain.selectParticipantUpdate({ context: context(), containerId: CONTAINER_ID, participantId: PARTICIPANT_ID }),
    () => domain.createProposalDraft({ context: context(), tool: 'update_participant', selection: proposal.before, args: { role: 'x' } }),
    () => domain.revalidateProposal({ context: context(), proposal }),
    () => domain.applyProposal({ context: context(), proposal }),
    () => create({ context: context() }),
  ]) await expect(operation()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(participants.getParticipantUpdateContext).not.toHaveBeenCalled();
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it.each([
  ['an empty body', {}], ['public exposure', { exclude_from_public: true }], ['a member change', { workspace_member_id: OTHER_ID, role: 'x' }],
  ['a container id', { container_id: OTHER_ID, role: 'x' }], ['a participant id', { participant_id: OTHER_ID, role: 'x' }],
  ['a target amount', { target_amount: '5000.00' }], ['a string flag', { money_enabled: 'true' }], ['an overlong role', { role: 'x'.repeat(81) }],
  ['overlong notes', { notes: 'x'.repeat(501) }], ['an unchanged value', { money_enabled: false }], ['a null body', null], ['an array body', []],
])('rejects %s before storing a draft or auditing', async (_label, args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: expect.stringMatching(/VALIDATION_FAILED/) });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ workspace_id: OTHER_ID }, { actor_member_id: OTHER_ID }])('rejects selections outside the current actor scope: %j', async (changes) => {
  await expect(create({ selection: updateContext(changes) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(participants.getParticipantUpdateContext).not.toHaveBeenCalled();
});

it.each([{ container_status: 'archived' }, { container_type: 'other' }, { open_task_count: -1 }])('rejects ineligible selection snapshots: %j', async (changes) => {
  await expect(create({ selection: updateContext(changes) })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it.each([{ container_id: OTHER_ID }, { participant: { ...updateContext().participant, participant_id: OTHER_ID } }, { container_name: null }])
('rejects mismatched or malformed native selection data: %j', async (changes) => {
  participants.getParticipantUpdateContext.mockResolvedValue(updateContext(changes));
  await expect(domain.selectParticipantUpdate({ context: adminContext(), containerId: CONTAINER_ID, participantId: PARTICIPANT_ID }))
    .rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('creates a complete card with the current row, the complete new row and the gating counts, auditing only the proposal', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'update_participant', tier: 3, summary: 'Update the selected participant.',
    parameters: { container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, money_enabled: true, role: 'Host' },
    before: updateContext(), after: HOST_RESULT(), expires_at: expect.any(String) });
  expect(proposal.after.exclude_from_public).toBe(false);
  expect(audit.log).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED, required: true, targetType: 'container', targetId: CONTAINER_ID,
    metadata: expect.objectContaining({ tool: 'update_participant', tier: 3, before: proposal.before, after: proposal.after }) }));
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('keeps a role label separate from workspace authority: the member role stays untouched in the card', async () => {
  const selection = updateContext({}, { selected_member_role: 'member' });
  participants.getParticipantUpdateContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { role: 'admin' } });
  expect(proposal.before.participant.selected_member_role).toBe('member');
  expect(proposal.after.role).toBe('admin');
  expect(proposal.after).not.toHaveProperty('selected_member_role');
  expect(Object.keys(proposal.parameters).sort()).toEqual(['container_id', 'participant_id', 'role']);
});

it('keeps public exposure unchanged in the card whatever its current value', async () => {
  const selection = updateContext({}, { exclude_from_public: true });
  participants.getParticipantUpdateContext.mockResolvedValue(selection);
  expect((await create({ selection, args: { notes: 'Hello' } })).after.exclude_from_public).toBe(true);
});

it('clears text with null and trims labels', async () => {
  const selection = updateContext({}, { role: 'Host', notes: 'Old' });
  participants.getParticipantUpdateContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { role: null, notes: '  New  ' } });
  expect(proposal.after).toMatchObject({ role: null, notes: 'New' });
});

it.each([
  ['money on with the feature disabled', { enable_money: false }, {}, { money_enabled: true }],
  ['tasks on with the feature disabled', { enable_tasks: false }, {}, { tasks_enabled: true }],
  ['money off with confirmed entries', { paid_entry_count: 2 }, { money_enabled: true }, { money_enabled: false }],
  ['tasks off with open tasks', { open_task_count: 1 }, { tasks_enabled: true }, { tasks_enabled: false }],
])('rejects %s without storing a draft', async (_label, containerChanges, participantChanges, args) => {
  const selection = updateContext(containerChanges, participantChanges);
  await expect(create({ selection, args })).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  expect(participants.getParticipantUpdateContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('revalidates the selection during draft creation before storing a card', async () => {
  participants.getParticipantUpdateContext.mockResolvedValue(updateContext({ container_name: 'Renamed' }));
  await expect(create()).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  { container_updated_at: '2026-11-15T13:00:00.000Z' }, { container_name: 'Renamed' }, { enable_money: false }, { enable_tasks: false },
  { open_task_count: 1 }, { paid_entry_count: 1 },
  { participant: { ...updateContext().participant, display_name: 'Renamed' } },
  { participant: { ...updateContext().participant, selected_member_role: 'admin' } },
  { participant: { ...updateContext().participant, selected_member_proxy: true } },
  { participant: { ...updateContext().participant, tasks_enabled: true } },
  { participant: { ...updateContext().participant, role: 'Surprise' } },
  { participant: { ...updateContext().participant, notes: 'Surprise' } },
  { participant: { ...updateContext().participant, exclude_from_public: true } },
])('fails approval when the reviewed row, container or counts changed: %j', async (changes) => {
  const proposal = await create();
  participants.getParticipantUpdateContext.mockResolvedValue(updateContext(changes));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it.each([
  ['removed participant or container', new NotFoundError('Missing')], ['revoked admin', new ForbiddenError('Admin required')],
  ['an inactive member', new BusinessRuleError('Inactive')],
])('fails approval after %s', async (_label, error) => {
  const proposal = await create();
  participants.getParticipantUpdateContext.mockRejectedValue(error);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('can retry a failed pre-execution read without issuing a write claim', async () => {
  const proposal = await create();
  participants.getParticipantUpdateContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'PARTICIPANT_UPDATE_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('approval_pending');
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
  setNative(nativeHost());
  expect((await decide(proposal)).result).toEqual(HOST_RESULT());
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('rejects stale admin membership and hides another actor\'s receipts', async () => {
  const proposal = await create();
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember({ id: OTHER_ID }));
  const other = { ...adminContext(), member: { ...adminContext().member, id: OTHER_ID } };
  await expect(status(proposal, { context: other })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_NOT_FOUND' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('executes the reviewed change once across concurrent approvals, retries and read-only receipt lookups', async () => {
  const proposal = await create();
  setNative(nativeHost());
  const results = await Promise.allSettled([decide(proposal), decide(proposal)]);
  const success = results.find((result) => result.status === 'fulfilled').value;
  expect(success).toEqual({ proposal_id: proposal.id, status: 'executed', result: HOST_RESULT() });
  expect(await decide(proposal)).toEqual(success);
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
  expect(participants.updateReviewedParticipant).toHaveBeenCalledWith({
    workspaceId: context().workspace.id, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID, expected: proposal.before,
    changes: { money_enabled: true, role: 'Host' }, proposalId: proposal.id,
    actorCtx: { workspaceId: context().workspace.id, actorUserId: context().userId, actorMemberId: context().member.id, ipAddress: null, userAgent: null } });
  jest.clearAllMocks();
  expect(await status(proposal)).toMatchObject({ ...success, tool: 'update_participant', container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([expect.objectContaining({ status: 'executed', result: HOST_RESULT() })]);
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
  expect(participants.getParticipantUpdateContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ role: 'Other' }, { money_enabled: false }, { participant_id: OTHER_ID }, { exclude_from_public: true }])
('rejects approval-body overrides %j before execution', async (data) => {
  const proposal = await create();
  await expect(decide(proposal, { data })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('expires or rejects cards without changing anything', async () => {
  const rejected = await create();
  expect(await decide(rejected, { decision: 'reject' })).toEqual({ proposal_id: rejected.id, status: 'rejected' });
  await expect(decide(rejected)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_DECIDED' });
  const expired = await create();
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(expired.expires_at) + 1);
  await expect(decide(expired)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_EXPIRED' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
});

it('records a definite compare-and-set conflict as failed and never retries the write', async () => {
  const proposal = await create();
  setNative(async () => { throw new ConflictError('Participant changed before the write'); });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_FAILED, metadata: expect.objectContaining({ execution_outcome: 'not_applied' }) }));
});

it.each([
  ['transport or required native audit failure', new AppError('Unavailable', 503, 'PARTICIPANT_UPDATE_UNAVAILABLE')],
  ['unexpected failure', new Error('Private upstream error')],
])('retains an irreversible claim after %s', async (_label, error) => {
  const proposal = await create();
  setNative(async () => { throw error; });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
});

it.each([
  ['a different participant', { participant_id: OTHER_ID }], ['a different container', { container_id: OTHER_ID }],
  ['a different member', { workspace_member_id: OTHER_ID }], ['an unapplied flag', { money_enabled: false }],
  ['an unrequested flag', { tasks_enabled: true }], ['an unapplied label', { role: 'Other' }], ['unrequested notes', { notes: 'Surprise' }],
  ['changed public exposure', { exclude_from_public: true }], ['an extra field', { extra: 1 }], ['a missing field', { role: undefined }],
])('never certifies a result with %s', async (_label, changes) => {
  const proposal = await create();
  setNative(async () => ({ ...HOST_RESULT(), ...changes }));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
});

it.each([null, [], 'ok'])('never certifies a non-object result %j', async (value) => {
  const proposal = await create();
  setNative(async () => value);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
});

it('fails required approval auditing before the write and can complete final auditing without rewriting', async () => {
  const proposal = await create();
  setNative(nativeHost());
  audit.log.mockRejectedValueOnce(new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
  audit.log.mockImplementationOnce(async () => {});
  audit.log.mockImplementationOnce(async () => { throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('audit_pending');
  expect((await decide(proposal)).status).toBe('executed');
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('rejects changed card projections and corrupted stored results', async () => {
  const proposal = await create();
  expect(proposalSchema.safeParse({ ...proposal, after: { ...proposal.after, role: 'Other' } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: { ...proposal.after, exclude_from_public: true } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, container_id: OTHER_ID } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, participant_id: OTHER_ID } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, exclude_from_public: true } }).success).toBe(false);
  setNative(nativeHost());
  await decide(proposal);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, participant_id: OTHER_ID }).success).toBe(false);
  const key = (await redis.keys('kith:agent-proposal:*'))[0];
  const record = JSON.parse(await redis.get(key));
  record.result.money_enabled = false;
  await redis.set(key, JSON.stringify(record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(participants.updateReviewedParticipant).toHaveBeenCalledTimes(1);
});

it('fits a maximum-length role and notes inside the stored record limit', async () => {
  const selection = updateContext({ container_name: 'C'.repeat(200) }, { display_name: 'N'.repeat(200) });
  participants.getParticipantUpdateContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { role: 'r'.repeat(80), notes: 'n'.repeat(500) } });
  expect(Buffer.byteLength(JSON.stringify(proposal), 'utf8')).toBeLessThan(PROPOSAL_LIMITS.recordBytes);
});

describe('direct domain execution guards', () => {
  const actorCtx = { ipAddress: null, userAgent: null };
  it('refuses to apply a card reviewed for another actor or workspace before calling the service', async () => {
    const proposal = await create();
    for (const changes of [{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }]) {
      await expect(domain.applyProposal({ context: adminContext(), proposal: { ...proposal, before: { ...proposal.before, ...changes } }, actorCtx })).rejects.toBeDefined();
    }
    const stolen = { ...adminContext(), member: { ...adminContext().member, id: OTHER_ID } };
    await expect(domain.applyProposal({ context: stolen, proposal, actorCtx })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(participants.updateReviewedParticipant).not.toHaveBeenCalled();
  });
  it('never returns a service result that differs from the reviewed plan', async () => {
    const proposal = await create();
    for (const changes of [{ money_enabled: false }, { role: 'Other' }, { exclude_from_public: true }]) {
      setNative(async () => ({ ...HOST_RESULT(), ...changes }));
      await expect(domain.applyProposal({ context: adminContext(), proposal, actorCtx })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    }
    setNative(nativeHost());
    await expect(domain.applyProposal({ context: adminContext(), proposal, actorCtx })).resolves.toEqual(HOST_RESULT());
  });
});
