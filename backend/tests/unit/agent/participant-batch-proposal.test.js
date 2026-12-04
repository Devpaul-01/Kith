jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/participant.service', () => ({
  getParticipantAdditionContext: jest.fn(), addParticipants: jest.fn(), getParticipantBatchContext: jest.fn(), addReviewedParticipantBatch: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/participant-batch-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { proposalSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { participantBatchId } = require('../../../src/validators/participant-batch.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember } = require('../../helpers/agent-participant-addition');
const {
  CONTAINER_ID, MEMBER_A, MEMBER_B, MEMBER_C, EXECUTION_TIME, memberEntry, batchContext, batchEntry, batchArgs,
  batchResult, nativeBatch, resultRow,
} = require('../../helpers/agent-participant-batch');

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'add_participants_batch', selection: batchContext(), args: batchArgs(),
  turnId: randomUUID(), redisFactory: () => redis, ...overrides,
});
const decide = (proposal, overrides = {}) => decideProposal({
  context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve',
  redisFactory: () => redis, ...overrides,
});
const status = (proposal, overrides = {}) => getProposalStatus({
  context: adminContext(), proposalId: proposal.id, redisFactory: () => redis, ...overrides,
});
const entries = (overrides = {}) => ({ participants: [MEMBER_A, MEMBER_B, MEMBER_C].map((id) => batchEntry(id, overrides[id] || {})) });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  participants.getParticipantBatchContext.mockReset().mockResolvedValue(batchContext());
  participants.addReviewedParticipantBatch.mockReset().mockImplementation(async (call) => ({
    participants: call.participants.map((row) => resultRow(call.reviewedAddition.proposalId, row.workspace_member_id, row)),
  }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers a separate admin Tier 3 batch tool that is not a read tool and leaves the single tool alone', async () => {
  expect(domain.addParticipantsBatchDefinition).toMatchObject({ name: 'add_participants_batch', tier: 3, minRole: 'admin' });
  expect(domain.addParticipantsBatchDefinition.parameterSchema.safeParse(batchArgs()).success).toBe(true);
  expect(domain.addParticipantsBatchDefinition.parameterSchema.safeParse({}).success).toBe(false);
  expect(require('../../../src/agent/services/participant-addition-proposal.service').addParticipantsDefinition.name).toBe('add_participants');
  await expect(executeReadTool({ name: 'add_participants_batch', args: batchArgs(), context: adminContext() }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('reads the explicit container and member set through the native service using authenticated identity', async () => {
  const selected = await domain.selectParticipantBatch({ context: adminContext(),
    containerId: CONTAINER_ID, memberIds: [MEMBER_A, MEMBER_B, MEMBER_C] });
  expect(selected).toEqual(batchContext());
  expect(Object.isFrozen(selected)).toBe(true);
  expect(participants.getParticipantBatchContext).toHaveBeenCalledWith({ workspaceId: context().workspace.id,
    containerId: CONTAINER_ID, memberIds: [MEMBER_A, MEMBER_B, MEMBER_C], callerId: context().member.id, userId: context().userId });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('denies every direct handler to members before native service access', async () => {
  const proposal = await create();
  jest.clearAllMocks();
  for (const operation of [
    () => domain.selectParticipantBatch({ context: context(), containerId: CONTAINER_ID, memberIds: [MEMBER_A] }),
    () => domain.createProposalDraft({ context: context(), tool: 'add_participants_batch', selection: proposal.before, args: batchArgs() }),
    () => domain.revalidateProposal({ context: context(), proposal }),
    () => domain.applyProposal({ context: context(), proposal }),
    () => create({ context: context() }),
  ]) await expect(operation()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(participants.getParticipantBatchContext).not.toHaveBeenCalled();
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it.each([
  ['a duplicate member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_A), batchEntry(MEMBER_C)] }],
  ['an omitted member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_B)] }],
  ['an extra member', { participants: [...batchArgs().participants, batchEntry(OTHER_ID)] }],
  ['a substituted member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_B), batchEntry(OTHER_ID)] }],
  ['an empty set', { participants: [] }],
  ['a container id', { container_id: OTHER_ID, ...batchArgs() }],
  ['a target amount', { participants: [{ ...batchEntry(MEMBER_A), target_amount: '5000.00' }, batchEntry(MEMBER_B), batchEntry(MEMBER_C)] }],
  ['a public-exposure flag', { participants: [{ ...batchEntry(MEMBER_A), exclude_from_public: true }, batchEntry(MEMBER_B), batchEntry(MEMBER_C)] }],
  ['a string flag', { participants: [{ ...batchEntry(MEMBER_A), money_enabled: 'true' }, batchEntry(MEMBER_B), batchEntry(MEMBER_C)] }],
  ['an overlong role', { participants: [{ ...batchEntry(MEMBER_A), role: 'x'.repeat(81) }, batchEntry(MEMBER_B), batchEntry(MEMBER_C)] }],
  ['overlong notes', { participants: [{ ...batchEntry(MEMBER_A), notes: 'x'.repeat(501) }, batchEntry(MEMBER_B), batchEntry(MEMBER_C)] }],
  ['a null body', null], ['an array body', []],
])('rejects %s before storing a draft or auditing', async (_label, args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: expect.stringMatching(/VALIDATION_FAILED/) });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ workspace_id: OTHER_ID }, { actor_member_id: OTHER_ID }])('rejects selections outside the current actor scope: %j', async (changes) => {
  await expect(create({ selection: batchContext(changes) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(participants.getParticipantBatchContext).not.toHaveBeenCalled();
});

it.each([{ container_status: 'archived' }, { container_type: 'other' }, { members: [] }])
('rejects ineligible selection snapshots: %j', async (changes) => {
  await expect(create({ selection: batchContext(changes) })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it.each([{ container_id: OTHER_ID }, { members: [memberEntry(MEMBER_B), memberEntry(MEMBER_A), memberEntry(MEMBER_C)] },
  { members: [memberEntry(MEMBER_A)] }, { container_name: null }])
('rejects mismatched, reordered or malformed native selection data: %j', async (changes) => {
  participants.getParticipantBatchContext.mockResolvedValue(batchContext(changes));
  await expect(domain.selectParticipantBatch({ context: adminContext(), containerId: CONTAINER_ID, memberIds: [MEMBER_A, MEMBER_B, MEMBER_C] }))
    .rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('creates a complete card covering every member with deterministic IDs and audits only the proposal', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'add_participants_batch', tier: 3,
    summary: 'Add the selected members to the selected container.',
    parameters: { container_id: CONTAINER_ID, participants: [MEMBER_A, MEMBER_B, MEMBER_C].map((id) => (
      { workspace_member_id: id, money_enabled: false, tasks_enabled: false, role: null, notes: null })) },
    before: batchContext(),
    after: { participants: [MEMBER_A, MEMBER_B, MEMBER_C].map((id) => ({
      participant_id: participantBatchId(proposal.id, id), container_id: CONTAINER_ID, workspace_member_id: id,
      money_enabled: false, tasks_enabled: false, role: null, notes: null, exclude_from_public: false,
      added_by: context().member.id, added_at: 'on_approval' })) },
    expires_at: expect.any(String) });
  expect(new Set(proposal.after.participants.map((row) => row.participant_id)).size).toBe(3);
  expect(audit.log).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED, required: true, targetType: 'container', targetId: CONTAINER_ID,
    metadata: expect.objectContaining({ tool: 'add_participants_batch', tier: 3, before: proposal.before, after: proposal.after }),
  }));
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('stores rows in the reviewed selection order regardless of the model entry order, with per-member flags, roles and notes', async () => {
  const args = { participants: [
    batchEntry(MEMBER_C, { role: '  Photographer  ', notes: 'Bring the camera' }),
    batchEntry(MEMBER_A, { money_enabled: true }),
    batchEntry(MEMBER_B, { tasks_enabled: true, role: '' }),
  ] };
  const proposal = await create({ args });
  expect(proposal.parameters.participants).toEqual([
    { workspace_member_id: MEMBER_A, money_enabled: true, tasks_enabled: false, role: null, notes: null },
    { workspace_member_id: MEMBER_B, money_enabled: false, tasks_enabled: true, role: null, notes: null },
    { workspace_member_id: MEMBER_C, money_enabled: false, tasks_enabled: false, role: 'Photographer', notes: 'Bring the camera' },
  ]);
  expect(proposal.after.participants.map((row) => row.workspace_member_id)).toEqual([MEMBER_A, MEMBER_B, MEMBER_C]);
});

it('preserves existing admin membership roles in the card: a participant role label never changes authority', async () => {
  const selection = batchContext({ members: [memberEntry(MEMBER_A, { selected_member_role: 'admin' }), memberEntry(MEMBER_B), memberEntry(MEMBER_C)] });
  participants.getParticipantBatchContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: entries({ [MEMBER_B]: { role: 'admin' } }) });
  expect(proposal.before.members[0].selected_member_role).toBe('admin');
  expect(proposal.before.members[1].selected_member_role).toBe('member');
  expect(proposal.parameters.participants[1].role).toBe('admin');
  expect(proposal.after.participants[1].role).toBe('admin');
  expect(JSON.stringify(proposal)).not.toContain('"member_role":"member"');
});

it('allows a recurring container and proxy members', async () => {
  const selection = batchContext({ container_type: 'recurring' });
  participants.getParticipantBatchContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.before.container_type).toBe('recurring');
  expect(proposal.before.members[2].selected_member_proxy).toBe(true);
});

it.each([['money_enabled', 'enable_money'], ['tasks_enabled', 'enable_tasks']])
('rejects %s when %s is disabled instead of silently changing the approved request', async (flag, feature) => {
  await expect(create({ selection: batchContext({ [feature]: false }), args: entries({ [MEMBER_B]: { [flag]: true } }) }))
    .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  expect(participants.getParticipantBatchContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('revalidates the selection during draft creation before storing a card', async () => {
  participants.getParticipantBatchContext.mockResolvedValue(batchContext({ container_name: 'Renamed' }));
  await expect(create()).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  { workspace_name: 'Renamed family' }, { workspace_updated_at: EXECUTION_TIME },
  { container_name: 'Renamed event' }, { container_updated_at: EXECUTION_TIME }, { enable_money: false }, { enable_tasks: false },
  { members: [memberEntry(MEMBER_A, { display_name: 'Renamed' }), memberEntry(MEMBER_B), memberEntry(MEMBER_C)] },
  { members: [memberEntry(MEMBER_A), memberEntry(MEMBER_B, { selected_member_role: 'admin' }), memberEntry(MEMBER_C)] },
  { members: [memberEntry(MEMBER_A), memberEntry(MEMBER_B), memberEntry(MEMBER_C, { selected_member_updated_at: EXECUTION_TIME })] },
  { members: [memberEntry(MEMBER_A), memberEntry(MEMBER_B), memberEntry(MEMBER_C, { selected_member_proxy: false })] },
])('fails approval when the reviewed container or any member changed: %j', async (changes) => {
  const proposal = await create();
  participants.getParticipantBatchContext.mockResolvedValue(batchContext(changes));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it.each([
  ['removed member or container', new NotFoundError('Missing')],
  ['revoked admin', new ForbiddenError('Admin required')],
  ['an existing participant among the members', new BusinessRuleError('Already participates')],
])('fails approval after %s', async (_label, error) => {
  const proposal = await create();
  participants.getParticipantBatchContext.mockRejectedValue(error);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('can retry a failed pre-execution read without issuing a write claim', async () => {
  const proposal = await create();
  participants.getParticipantBatchContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'PARTICIPANT_ADDITION_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('approval_pending');
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
  expect((await decide(proposal)).result).toEqual(batchResult(proposal));
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
});

it('rejects stale admin membership and hides another actor\'s receipts', async () => {
  const proposal = await create();
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember({ id: OTHER_ID }));
  const other = { ...adminContext(), member: { ...adminContext().member, id: OTHER_ID } };
  await expect(status(proposal, { context: other })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_NOT_FOUND' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('executes the exact member set once across concurrent approvals, retries and read-only receipt lookups', async () => {
  const proposal = await create({ args: entries({ [MEMBER_A]: { money_enabled: true, role: 'Treasurer' } }) });
  const results = await Promise.allSettled([decide(proposal), decide(proposal)]);
  const success = results.find((result) => result.status === 'fulfilled').value;
  const expected = batchResult(proposal);
  expect(expected.participants[0]).toMatchObject({ money_enabled: true, role: 'Treasurer' });
  expect(success).toEqual({ proposal_id: proposal.id, status: 'executed', result: expected });
  expect(await decide(proposal)).toEqual(success);
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledWith({
    workspaceId: context().workspace.id, containerId: CONTAINER_ID, participants: proposal.parameters.participants,
    actorMemberId: context().member.id,
    actorCtx: { workspaceId: context().workspace.id, actorUserId: context().userId,
      actorMemberId: context().member.id, ipAddress: null, userAgent: null },
    reviewedAddition: { userId: context().userId, proposalId: proposal.id, expected: proposal.before },
  });
  jest.clearAllMocks();
  expect(await status(proposal)).toMatchObject({ ...success, tool: 'add_participants_batch', container_id: CONTAINER_ID,
    participant_ids: proposal.after.participants.map((row) => row.participant_id), workspace_member_ids: [MEMBER_A, MEMBER_B, MEMBER_C] });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([expect.objectContaining({ status: 'executed', result: expected })]);
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
  expect(participants.getParticipantBatchContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ money_enabled: true }, { participants: [] }, { participant_id: OTHER_ID }, { isAdmin: true }])
('rejects approval-body overrides %j before execution', async (data) => {
  const proposal = await create();
  await expect(decide(proposal, { data })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('expires or rejects cards without adding anyone', async () => {
  const rejected = await create();
  expect(await decide(rejected, { decision: 'reject' })).toEqual({ proposal_id: rejected.id, status: 'rejected' });
  await expect(decide(rejected)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_DECIDED' });
  const expired = await create();
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(expired.expires_at) + 1);
  await expect(decide(expired)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_EXPIRED' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
});

it('records a definite duplicate-ignore conflict as failed and never retries insertion', async () => {
  const proposal = await create();
  participants.addReviewedParticipantBatch.mockRejectedValue(new ConflictError('Already added before INSERT'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_FAILED, metadata: expect.objectContaining({ execution_outcome: 'not_applied' }),
  }));
});

it.each([
  ['transport, partial insert or required native audit failure', new AppError('Unavailable', 503, 'PARTICIPANT_ADDITION_UNAVAILABLE')],
  ['unexpected failure', new Error('Private upstream error')],
])('retains an irreversible claim after %s', async (_label, error) => {
  const proposal = await create();
  participants.addReviewedParticipantBatch.mockRejectedValue(error);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
});

const alter = (index, changes) => (proposal) => {
  const result = nativeBatch(proposal);
  result.participants[index] = { ...result.participants[index], ...changes };
  return result;
};
it.each([
  ['a different participant id', alter(1, { participant_id: OTHER_ID })], ['a different container', alter(2, { container_id: OTHER_ID })],
  ['a different member', alter(0, { workspace_member_id: OTHER_ID })], ['a different adder', alter(1, { added_by: OTHER_ID })],
  ['money tracking changed', alter(0, { money_enabled: true })], ['tasks tracking changed', alter(2, { tasks_enabled: true })],
  ['a role added', alter(1, { role: 'Treasurer' })], ['a note added', alter(0, { notes: 'Unexpected' })],
  ['public exposure changed', alter(2, { exclude_from_public: true })], ['a missing timestamp', alter(0, { added_at: null })],
  ['inconsistent timestamps', alter(1, { added_at: '2026-11-15T12:03:00.000Z' })],
  ['a missing row', (proposal) => ({ participants: nativeBatch(proposal).participants.slice(0, 2) })],
  ['an extra row', (proposal) => ({ participants: [...nativeBatch(proposal).participants, resultRow(proposal.id, OTHER_ID)] })],
  ['reordered rows', (proposal) => ({ participants: [...nativeBatch(proposal).participants].reverse() })],
  ['a null result', () => null], ['an empty result', () => ({ participants: [] })],
])('never certifies a batch result with %s', async (_label, build) => {
  const proposal = await create();
  participants.addReviewedParticipantBatch.mockImplementation(async () => build(proposal));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
});

it('fails required approval auditing before insertion and can complete final auditing without reinserting', async () => {
  const proposal = await create();
  audit.log.mockRejectedValueOnce(new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
  audit.log.mockImplementationOnce(async () => {});
  audit.log.mockImplementationOnce(async () => { throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('audit_pending');
  expect((await decide(proposal)).status).toBe('executed');
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
});

it('rejects changed full-card projections and corrupted stored results', async () => {
  const proposal = await create();
  const rows = (changes) => ({ ...proposal.after, participants: proposal.after.participants.map((row, i) => (i === 1 ? { ...row, ...changes } : row)) });
  expect(proposalSchema.safeParse({ ...proposal, after: rows({ participant_id: OTHER_ID }) }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: rows({ tasks_enabled: true }) }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: { participants: proposal.after.participants.slice(0, 2) } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, container_id: OTHER_ID } }).success).toBe(false);
  await decide(proposal);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, participant_ids: [...receipt.participant_ids].reverse() }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, workspace_member_ids: [MEMBER_A] }).success).toBe(false);
  const key = (await redis.keys('kith:agent-proposal:*'))[0];
  const record = JSON.parse(await redis.get(key));
  record.result.participants[1].money_enabled = true;
  await redis.set(key, JSON.stringify(record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(participants.addReviewedParticipantBatch).toHaveBeenCalledTimes(1);
});

const bigSelection = (count, nameLength = 200) => {
  const ids = Array.from({ length: count }, (_v, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`);
  return { ids, selection: batchContext({ members: ids.map((id) => memberEntry(id, { display_name: 'N'.repeat(nameLength) })),
    container_name: 'C'.repeat(60), workspace_name: 'W'.repeat(40) }) };
};
it('keeps a 10-member card with realistic names, roles and no notes inside the stored record limit', async () => {
  const { ids, selection } = bigSelection(10, 40);
  participants.getParticipantBatchContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { participants: ids.map((id) => batchEntry(id, { role: 'r'.repeat(40) })) } });
  expect(proposal.after.participants).toHaveLength(10);
  expect(Buffer.byteLength(JSON.stringify(proposal), 'utf8')).toBeLessThan(PROPOSAL_LIMITS.recordBytes);
  expect((await decide(proposal)).status).toBe('executed');
});

it.each([
  ['10 members with maximum roles and notes', 10, 80, 500],
  ['10 members with maximum-length names', 10, 80, 100],
])('rejects a card whose worst-case stored record would exceed the limit (%s) instead of storing an unreadable receipt', async (_label, count, role, notes) => {
  const { ids, selection } = bigSelection(count);
  participants.getParticipantBatchContext.mockResolvedValue(selection);
  await expect(create({ selection, args: { participants: ids.map((id) => batchEntry(id, { role: 'r'.repeat(role), notes: 'n'.repeat(notes) })) } }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('too large') });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

describe('direct domain execution guards', () => {
  const actorCtx = { ipAddress: null, userAgent: null };
  it('refuses to apply a card reviewed for another actor or workspace before calling the service', async () => {
    const proposal = await create();
    for (const changes of [{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }]) {
      const tampered = { ...proposal, before: { ...proposal.before, ...changes } };
      await expect(domain.applyProposal({ context: adminContext(), proposal: tampered, actorCtx })).rejects.toBeDefined();
    }
    const stolen = { ...adminContext(), member: { ...adminContext().member, id: OTHER_ID } };
    await expect(domain.applyProposal({ context: stolen, proposal, actorCtx })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(participants.addReviewedParticipantBatch).not.toHaveBeenCalled();
  });

  it('never returns a service result that differs from the reviewed plan', async () => {
    const proposal = await create();
    for (const build of [
      (p) => batchResult(p, { money_enabled: true }),
      (p) => ({ participants: batchResult(p).participants.slice(1) }),
      (p) => ({ participants: [...batchResult(p).participants].reverse() }),
    ]) {
      participants.addReviewedParticipantBatch.mockResolvedValueOnce(build(proposal));
      await expect(domain.applyProposal({ context: adminContext(), proposal, actorCtx })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    }
    participants.addReviewedParticipantBatch.mockResolvedValueOnce(batchResult(proposal));
    await expect(domain.applyProposal({ context: adminContext(), proposal, actorCtx })).resolves.toEqual(batchResult(proposal));
  });
});
