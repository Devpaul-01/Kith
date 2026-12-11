jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/task.service', () => ({ getTaskDeletionContext: jest.fn(), deleteReviewedTask: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/task-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-deletion');

const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;
const adminMember = h.adminMember;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'delete_task', selection: h.deletionContext(), args: {},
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
const setNative = (impl) => tasks.deleteReviewedTask.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, taskId: h.TASK_ID, ...overrides });
const echoResult = (overrides) => async () => h.result(overrides);
const resultFor = (overrides = {}) => h.result(overrides);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  tasks.getTaskDeletionContext.mockReset().mockResolvedValue(h.deletionContext());
  tasks.deleteReviewedTask.mockReset().mockImplementation(echoResult());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool that takes no arguments, with no immediate executor', async () => {
  expect(domain.deleteTaskDefinition).toMatchObject({ name: 'delete_task', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.deleteTaskDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties ?? {})).toEqual([]);
  expect(description).toMatch(/soft delete/i);
  expect(description).toMatch(/nothing is hard-deleted/i);
  expect(description).toMatch(/files stay in storage/i);
  expect(description).toMatch(/nobody is notified/i);
  await expect(executeReadTool({ name: 'delete_task', args: {}, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectTaskDeletion(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(tasks.getTaskDeletionContext).not.toHaveBeenCalled();
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it('normalizes the explicit ID and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectTaskDeletion(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase(), taskId: h.TASK_ID.toUpperCase() }));
  expect(selected).toEqual(h.deletionContext());
  expect([selected, selected.container, selected.task, selected.effects].every(Object.isFrozen)).toBe(true);
  expect(tasks.getTaskDeletionContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    taskId: h.TASK_ID, callerId: adminContext().member.id, userId: adminContext().userId });
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it.each([{ containerId: 'x' }, { containerId: undefined }, { taskId: 'x' }, { taskId: undefined }])('rejects an invalid selection %j before service access', async (ids) => {
  await expect(domain.selectTaskDeletion(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(tasks.getTaskDeletionContext).not.toHaveBeenCalled();
});

it('rejects a selection belonging to another admin, workspace, container or task', async () => {
  for (const wrong of [h.deletionContext({}, {}, {}, { actor_member_id: OTHER_ID }), h.deletionContext({}, {}, {}, { workspace_id: OTHER_ID })]) {
    tasks.getTaskDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectTaskDeletion(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.deletionContext({ container_id: OTHER_ID }), h.deletionContext({}, { task_id: OTHER_ID }), { ...h.deletionContext(), extra: 1 },
    h.deletionContext({}, {}, { attachment_count: -1 }), h.deletionContext({}, { status: 'unknown' })]) {
    tasks.getTaskDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectTaskDeletion(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  [null], [[]],
  ...['container_id', 'task_id', 'force', 'hard_delete', 'deleted_at', 'status', 'notify', 'reason', 'confirmation_token',
    'conversation_id', 'delete_files', 'delete_proofs', 'assigned_to'].map((field) => [{ [field]: OTHER_ID }]),
])('rejects every model-supplied argument: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card that shows the real attachment count and states the soft delete', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'delete_task', tier: 4, summary: 'Delete the selected task.',
    parameters: h.parameters(), before: h.deletionContext(), after: h.after(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toEqual(proposalSchema.parse({ ...proposal }).after);
  expect(proposal.after.task).toMatchObject({ task_record: 'deleted', title: 'Collect receipts', container_name: 'Family savings pool', deleted_at: 'on_approval' });
  expect(proposal.after.effects).toMatchObject({ deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_task_views',
    attachments: { attachment_count: 3, files: 'retained_in_storage' }, notification: 'none' });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'task', targetId: h.TASK_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it.each([['a completed and confirmed task', { status: 'completed', completed_at: '2026-12-01T10:00:00.000Z', admin_confirmed_at: '2026-12-02T10:00:00.000Z' }, {}, {}],
  ['an unassigned task', { assigned_to: null }, {}, {}], ['a task with no attachments', {}, {}, { attachment_count: 0 }],
  ['a task in a completed container', {}, { status: 'completed' }, {}]])('creates a card for %s', async (_label, task, container, effects) => {
  const selection = h.deletionContext(container, task, effects);
  tasks.getTaskDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.before.task).toMatchObject(task);
  expect(proposal.after.task.task_record).toBe('deleted');
  expect(proposal.after.effects.attachments.attachment_count).toBe(effects.attachment_count ?? 3);
});

it('stays within the storage limit even with maximum-size multi-byte names', async () => {
  const selection = h.deletionContext({ name: '漢'.repeat(500) }, { title: '漢'.repeat(200) });
  tasks.getTaskDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'delete_task', container_id: h.CONTAINER_ID, task_id: h.TASK_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
  expect(tasks.deleteReviewedTask).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    taskId: h.TASK_ID, expected: proposal.before, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(tasks.deleteReviewedTask.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'delete_task', container_id: h.CONTAINER_ID, task_id: h.TASK_ID, status: 'executed', result: resultFor() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
  expect(tasks.getTaskDeletionContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  [{}, { title: 'Renamed' }, {}], [{}, { updated_at: '2026-12-06T00:00:00.000Z' }, {}], [{}, { status: 'completed' }, {}], [{}, { assigned_to: null }, {}],
  [{}, { due_date: '2026-12-25' }, {}], [{}, { completed_at: '2026-12-01T10:00:00.000Z' }, {}], [{}, { admin_confirmed_at: '2026-12-01T10:00:00.000Z' }, {}],
  [{}, {}, { attachment_count: 4 }], [{}, {}, { attachment_count: 0 }], [{ name: 'Renamed' }, {}, {}], [{ status: 'completed' }, {}, {}],
])('fails confirmation after the reviewed task, attachments or container changed: %j %j %j', async (container, task, effects) => {
  const proposal = await create(); const challenge = await approve(proposal);
  tasks.getTaskDeletionContext.mockResolvedValue(h.deletionContext(container, task, effects));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it.each([['a different task', { task: { task_id: OTHER_ID } }], ['a different container', { container: { container_id: OTHER_ID } }]])(
  'fails closed without executing when the native read returns %s than reviewed', async (_label, other) => {
    const proposal = await create(); const challenge = await approve(proposal);
    tasks.getTaskDeletionContext.mockResolvedValue(h.deletionContext(other.container ?? {}, other.task ?? {}));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
    expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
  });

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Task missing'),
  new BusinessRuleError('The container is no longer available'), new ConflictError('Changed')])
('requires a fresh card when the admin, container or task is no longer available: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  tasks.getTaskDeletionContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  tasks.getTaskDeletionContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'TASK_DELETION_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'TASK_DELETION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(tasks.deleteReviewedTask).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'TASK_DELETION_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { task_id: OTHER_ID }, { container_id: OTHER_ID }, { task_id: null }, { container_id: 'bad' }, { deleted_at: null }, { updated_at: 'bad' }, { extra: 'PRIVATE' },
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
  tasks.getTaskDeletionContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact task and container', async () => {
  const proposal = await create();
  const effects = proposal.after.effects;
  const bad = [
    { after: { ...proposal.after, task: { ...proposal.after.task, task_id: OTHER_ID } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, container_id: OTHER_ID } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, title: 'Renamed' } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, status: 'completed' } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, container_name: 'Renamed' } } },
    { after: { ...proposal.after, effects: { ...effects, deletion: 'hard_delete' } } },
    { after: { ...proposal.after, effects: { ...effects, hard_delete: 'performed' } } },
    { after: { ...proposal.after, effects: { ...effects, visibility: 'visible' } } },
    { after: { ...proposal.after, effects: { ...effects, attachments: { ...effects.attachments, attachment_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, attachments: { ...effects.attachments, files: 'deleted' } } } },
    { after: { ...proposal.after, effects: { ...effects, notification: 'sent' } } },
    { after: { ...proposal.after, effects: { ...effects, ledger_entries: 'removed' } } },
    { parameters: { ...proposal.parameters, task_id: OTHER_ID } }, { parameters: { ...proposal.parameters, container_id: OTHER_ID } },
    { parameters: { ...proposal.parameters, force: true } }, { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, task_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  const { task_id: _omitted, ...withoutTask } = receipt;
  expect(proposalStatusSchema.safeParse(withoutTask).success).toBe(false);
  const saved = await stored(proposal);
  saved.record.result.task_id = OTHER_ID;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(tasks.deleteReviewedTask).toHaveBeenCalledTimes(1);
});

it('uses the task as the audit and status target', () => {
  expect(domain.getAuditTarget({ parameters: h.parameters() })).toEqual({ targetType: 'task', targetId: h.TASK_ID });
  expect(domain.getStatusTarget({ parameters: h.parameters() })).toEqual({ container_id: h.CONTAINER_ID, task_id: h.TASK_ID });
});
