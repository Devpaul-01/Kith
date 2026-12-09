jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/container.service', () => ({ getContainerDeletionContext: jest.fn(), deleteReviewedContainer: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const containers = require('../../../src/services/container.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/container-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-container-deletion');

const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;
const adminMember = h.adminMember;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'delete_container', selection: h.deletionContext(), args: {},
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
const setNative = (impl) => containers.deleteReviewedContainer.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, ...overrides });
const echoResult = (overrides) => async ({ expected }) => h.result({ status: expected.container.status, ...overrides });
const resultFor = (overrides = {}) => h.result(overrides);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  containers.getContainerDeletionContext.mockReset().mockResolvedValue(h.deletionContext());
  containers.deleteReviewedContainer.mockReset().mockImplementation(echoResult());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool that takes no arguments, with no immediate executor', async () => {
  expect(domain.deleteContainerDefinition).toMatchObject({ name: 'delete_container', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.deleteContainerDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties ?? {})).toEqual([]);
  expect(description).toMatch(/soft-deleted/i);
  expect(description).toMatch(/preserved/i);
  expect(description).toMatch(/confirmed or resolved ledger entry cannot be deleted/i);
  await expect(executeReadTool({ name: 'delete_container', args: {}, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectContainerDeletion(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(containers.getContainerDeletionContext).not.toHaveBeenCalled();
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it('normalizes the explicit ID and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectContainerDeletion(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase() }));
  expect(selected).toEqual(h.deletionContext());
  expect([selected, selected.container, selected.effects].every(Object.isFrozen)).toBe(true);
  expect(containers.getContainerDeletionContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    callerId: adminContext().member.id, userId: adminContext().userId });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it.each([{ containerId: 'x' }, { containerId: undefined }])('rejects an invalid selection %j before service access', async (ids) => {
  await expect(domain.selectContainerDeletion(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(containers.getContainerDeletionContext).not.toHaveBeenCalled();
});

it('rejects a selection belonging to another admin, workspace or container', async () => {
  for (const wrong of [h.deletionContext({}, {}, { actor_member_id: OTHER_ID }), h.deletionContext({}, {}, { workspace_id: OTHER_ID })]) {
    containers.getContainerDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectContainerDeletion(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.deletionContext({ container_id: OTHER_ID }), { ...h.deletionContext(), extra: 1 }, h.deletionContext({}, { paid_entry_count: 1 })]) {
    containers.getContainerDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectContainerDeletion(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  [null], [[]],
  ...['container_id', 'force', 'hard_delete', 'deleted_at', 'updated_at', 'status', 'member_id', 'notify', 'reason', 'confirmation_token',
    'conversation_id', 'cascade', 'delete_tasks', 'delete_entries'].map((field) => [{ [field]: OTHER_ID }]),
])('rejects every model-supplied argument: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card with the real counts and without an invented deletion time', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'delete_container', tier: 4, summary: 'Delete the selected container.',
    parameters: h.parameters(), before: h.deletionContext(), after: h.after(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toEqual(proposalSchema.parse({ ...proposal }).after);
  expect(proposal.after.container).toMatchObject({ deleted_at: 'on_approval', updated_at: 'on_approval', status: 'active' });
  expect(proposal.after.effects).toMatchObject({ deletion: 'soft_delete', restore: 'existing_admin_restore', paid_entry_count: 0, notification: 'none' });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'container', targetId: h.CONTAINER_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it.each(['active', 'completed', 'archived', 'cancelled'])('creates a card for a %s container that keeps its status', async (statusValue) => {
  const selection = h.deletionContext({ status: statusValue });
  containers.getContainerDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.after.container.status).toBe(statusValue);
});

it('stays within the storage limit even with a maximum-size multi-byte name', async () => {
  const selection = h.deletionContext({ name: '漢'.repeat(200) });
  containers.getContainerDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'delete_container', container_id: h.CONTAINER_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
  expect(containers.deleteReviewedContainer).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    expected: proposal.before, parameters: proposal.parameters, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(containers.deleteReviewedContainer.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'delete_container', container_id: h.CONTAINER_ID, status: 'executed', result: resultFor() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
  expect(containers.getContainerDeletionContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  [{ name: 'Renamed' }, {}], [{ updated_at: '2026-12-06T00:00:00.000Z' }, {}], [{ status: 'archived' }, {}], [{ enable_money: false }, {}],
  [{}, { participant_count: 4 }], [{}, { task_count: 0 }], [{}, { ledger_entry_count: 9 }], [{}, { unsettled_entry_count: 7 }],
])('fails confirmation after the reviewed container or its counts changed: %j %j', async (container, effects) => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerDeletionContext.mockResolvedValue(h.deletionContext(container, effects));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different container than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerDeletionContext.mockResolvedValue(h.deletionContext({ container_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Container missing'),
  new BusinessRuleError('Cannot delete a container with confirmed (or resolved) ledger entries'), new ConflictError('Changed')])
('requires a fresh card when eligibility, including the paid-entry restriction, is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerDeletionContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  containers.getContainerDeletionContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'CONTAINER_DELETION_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'CONTAINER_DELETION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(containers.deleteReviewedContainer).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'CONTAINER_DELETION_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { container_id: OTHER_ID }, { status: 'cancelled' }, { status: 'deleted' }, { deleted_at: null }, { updated_at: 'bad' }, { extra: 'PRIVATE' },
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
  containers.getContainerDeletionContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact container', async () => {
  const proposal = await create();
  const bad = [
    { after: { ...proposal.after, container: { ...proposal.after.container, status: 'archived' } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, container_id: OTHER_ID } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, name: 'Renamed' } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, deleted_at: h.EXECUTION_TIME } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, deletion: 'hard_delete' } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, notification: 'sent' } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, preserved: { ...proposal.after.effects.preserved, task_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, preserved: { ...proposal.after.effects.preserved, tasks: 'deleted' } } } },
    { parameters: { ...proposal.parameters, container_id: OTHER_ID } }, { parameters: { ...proposal.parameters, force: true } },
    { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  const saved = await stored(proposal);
  saved.record.result.container_id = OTHER_ID;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(containers.deleteReviewedContainer).toHaveBeenCalledTimes(1);
});

it('uses the container as the audit target and exposes only the container identity in the status', () => {
  expect(domain.getAuditTarget({ parameters: h.parameters() })).toEqual({ targetType: 'container', targetId: h.CONTAINER_ID });
  expect(domain.getStatusTarget({ parameters: h.parameters() })).toEqual({ container_id: h.CONTAINER_ID });
});
