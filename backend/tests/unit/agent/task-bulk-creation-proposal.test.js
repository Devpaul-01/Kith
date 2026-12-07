jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/task.service', () => ({ getTaskBulkCreationContext: jest.fn(), bulkCreateTasks: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/task-bulk-creation-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { proposalSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { taskBulkId } = require('../../../src/validators/task-bulk-creation.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-bulk');

const { MEMBER_A, MEMBER_B, CONTAINER_ID } = h;
const selection = (overrides = {}) => h.bulkContext({ assignees: [h.assignee(MEMBER_A), h.assignee(MEMBER_B)], ...overrides });
const rowsArgs = () => [
  h.bulkArgsRow({ title: 'Buy groceries', assignee_id: MEMBER_A }),
  h.bulkArgsRow({ title: '  Book venue  ', description: 'Hall near the church', assignee_id: MEMBER_B, due_date: '2099-03-01' }),
  h.bulkArgsRow({ title: 'Clean up' }),
];
let redis;
const create = (overrides = {}) => createProposal({
  context: h.adminContext(), tool: 'bulk_create_tasks', selection: selection(), args: h.bulkArgs(rowsArgs()),
  turnId: randomUUID(), redisFactory: () => redis, ...overrides,
});
const decide = (proposal, overrides = {}) => decideProposal({
  context: h.adminContext(), proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis, ...overrides,
});
const status = (proposal, overrides = {}) => getProposalStatus({
  context: h.adminContext(), proposalId: proposal.id, redisFactory: () => redis, ...overrides,
});
const nativeResult = (proposal) => h.bulkResult(proposal.id, proposal.parameters.tasks);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(h.adminMember());
  tasks.getTaskBulkCreationContext.mockReset().mockResolvedValue(selection());
  tasks.bulkCreateTasks.mockReset().mockImplementation(async (call) => h.bulkResult(call.reviewedCreation.proposalId, call.tasks));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers a separate admin Tier 3 tool that is not a read tool and leaves create_task alone', async () => {
  expect(domain.bulkCreateTasksDefinition).toMatchObject({ name: 'bulk_create_tasks', tier: 3, minRole: 'admin' });
  expect(domain.bulkCreateTasksDefinition.parameterSchema.safeParse(h.bulkArgs(rowsArgs())).success).toBe(true);
  expect(domain.bulkCreateTasksDefinition.parameterSchema.safeParse({}).success).toBe(false);
  expect(domain.bulkCreateTasksDefinition.description).toMatch(/all-or-nothing/);
  expect(domain.bulkCreateTasksDefinition.description).toMatch(/never split/);
  expect(require('../../../src/agent/services/task-creation-proposal.service').createTaskDefinition.name).toBe('create_task');
  await expect(executeReadTool({ name: 'bulk_create_tasks', args: h.bulkArgs(rowsArgs()), context: h.adminContext() }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('reads the explicit container and assignee set through the native service using authenticated identity', async () => {
  const selected = await domain.selectTaskBulkCreation({ context: h.adminContext(), containerId: CONTAINER_ID, assigneeIds: [MEMBER_A, MEMBER_B] });
  expect(selected).toEqual(selection());
  expect(Object.isFrozen(selected)).toBe(true);
  expect(Object.isFrozen(selected.assignees)).toBe(true);
  expect(tasks.getTaskBulkCreationContext).toHaveBeenCalledWith({ workspaceId: context().workspace.id, containerId: CONTAINER_ID,
    assigneeIds: [MEMBER_A, MEMBER_B], callerId: context().member.id, userId: context().userId, isAdmin: true });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('allows a selection with no assignees for unassigned tasks', async () => {
  tasks.getTaskBulkCreationContext.mockResolvedValue(h.bulkContext({ assignees: [] }));
  const selected = await domain.selectTaskBulkCreation({ context: h.adminContext(), containerId: CONTAINER_ID });
  expect(selected.assignees).toEqual([]);
  const proposal = await create({ selection: selected, args: h.bulkArgs([h.bulkArgsRow(), h.bulkArgsRow({ title: 'Second' })]) });
  expect(proposal.parameters.tasks.map((row) => row.assigned_to)).toEqual([null, null]);
});

it('denies every direct handler to members before native service access', async () => {
  const proposal = await create();
  jest.clearAllMocks();
  for (const operation of [
    () => domain.selectTaskBulkCreation({ context: context(), containerId: CONTAINER_ID, assigneeIds: [] }),
    () => domain.createProposalDraft({ context: context(), tool: 'bulk_create_tasks', selection: proposal.before, args: h.bulkArgs(rowsArgs()) }),
    () => domain.revalidateProposal({ context: context(), proposal }),
    () => domain.applyProposal({ context: context(), proposal }),
    () => create({ context: context() }),
  ]) await expect(operation()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(tasks.getTaskBulkCreationContext).not.toHaveBeenCalled();
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it.each([
  ['an empty list', { tasks: [] }], ['no list', {}], ['a null body', null], ['an array body', []],
  ['an oversized list', { tasks: Array.from({ length: 51 }, (_, i) => ({ title: `T${i}` })) }],
  ['a blank title', { tasks: [{ title: '   ' }] }], ['an overlong title', { tasks: [{ title: 'x'.repeat(201) }] }],
  ['a relative date', { tasks: [{ title: 'A', due_date: 'tomorrow' }] }], ['an impossible date', { tasks: [{ title: 'A', due_date: '2026-02-30' }] }],
  ['an unselected assignee', { tasks: [{ title: 'A', assignee_id: OTHER_ID }] }],
  ['a container id', { ...h.bulkArgs(rowsArgs()), container_id: OTHER_ID }],
  ['a direct assigned_to', { tasks: [{ title: 'A', assigned_to: MEMBER_A }] }],
  ['a status', { tasks: [{ title: 'A', status: 'completed' }] }], ['a sort order', { tasks: [{ title: 'A', sort_order: 3 }] }],
  ['a task id', { tasks: [{ title: 'A', id: OTHER_ID }] }], ['a creator', { tasks: [{ title: 'A', created_by: OTHER_ID }] }],
  ['proofs', { tasks: [{ title: 'A', proofs: [] }] }], ['a completion note', { tasks: [{ title: 'A', completion_note: 'x' }] }],
])('rejects %s before storing a draft or auditing', async (_label, args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: expect.stringMatching(/VALIDATION_FAILED/) });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it.each([{ workspace_id: OTHER_ID }, { actor_member_id: OTHER_ID }, { member_role: 'member' }])('rejects selections outside the current actor scope: %j', async (changes) => {
  await expect(create({ selection: selection(changes) })).rejects.toBeDefined();
  expect(tasks.getTaskBulkCreationContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ container_status: 'archived' }, { enable_tasks: false }, { container_type: 'other' },
  { assignees: [h.assignee(MEMBER_A, { is_proxy: true })] }, { assignees: [h.assignee(MEMBER_A, { tasks_enabled: false })] }])
('rejects ineligible selection snapshots: %j', async (changes) => {
  await expect(create({ selection: selection(changes) })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it.each([
  { container_id: OTHER_ID }, { assignees: [h.assignee(MEMBER_B), h.assignee(MEMBER_A)] }, { assignees: [h.assignee(MEMBER_A)] },
  { assignees: [] }, { container_name: null },
])('rejects mismatched, reordered or malformed native selection data: %j', async (changes) => {
  tasks.getTaskBulkCreationContext.mockResolvedValue(selection(changes));
  await expect(domain.selectTaskBulkCreation({ context: h.adminContext(), containerId: CONTAINER_ID, assigneeIds: [MEMBER_A, MEMBER_B] }))
    .rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('creates a complete card listing every task, assignment, date and default, with deterministic IDs, and audits only the proposal', async () => {
  const proposal = await create();
  const rows = [
    h.bulkData({ title: 'Buy groceries', assigned_to: MEMBER_A }),
    h.bulkData({ title: 'Book venue', description: 'Hall near the church', assigned_to: MEMBER_B, due_date: '2099-03-01' }),
    h.bulkData({ title: 'Clean up' }),
  ];
  expect(proposal).toEqual({ id: expect.any(String), tool: 'bulk_create_tasks', tier: 3,
    summary: 'Create the listed tasks in the selected container as one all-or-nothing batch.',
    parameters: { container_id: CONTAINER_ID, tasks: rows }, before: selection(), after: h.bulkAfter(proposal.id, rows),
    expires_at: expect.any(String) });
  expect(proposal.after.tasks.map((row) => row.task_id)).toEqual([0, 1, 2].map((i) => taskBulkId(proposal.id, i)));
  expect(proposal.after.tasks.map((row) => row.sort_order)).toEqual([0, 1, 2]);
  expect(audit.log).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED, required: true, targetType: 'container', targetId: CONTAINER_ID,
    metadata: expect.objectContaining({ tool: 'bulk_create_tasks', tier: 3, before: proposal.before, after: proposal.after }),
  }));
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('revalidates the selection during draft creation before storing a card', async () => {
  tasks.getTaskBulkCreationContext.mockResolvedValue(selection({ container_name: 'Renamed' }));
  await expect(create()).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  { workspace_name: 'Renamed family' }, { workspace_updated_at: h.EXECUTION_TIME }, { container_name: 'Renamed event' },
  { container_updated_at: h.EXECUTION_TIME }, { container_type: 'recurring' },
  { assignees: [h.assignee(MEMBER_A, { display_name: 'Renamed' }), h.assignee(MEMBER_B)] },
  { assignees: [h.assignee(MEMBER_A), h.assignee(MEMBER_B, { member_role: 'admin' })] },
  { assignees: [h.assignee(MEMBER_A), h.assignee(MEMBER_B, { participant_added_at: h.EXECUTION_TIME })] },
])('fails approval when the reviewed container or any assignee changed: %j', async (changes) => {
  const proposal = await create();
  tasks.getTaskBulkCreationContext.mockResolvedValue(selection(changes));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it.each([
  ['a removed container or assignee', new NotFoundError('Missing')],
  ['revoked admin', new ForbiddenError('Admin required')],
  ['an assignee who lost task tracking', new BusinessRuleError('Task tracking must be enabled')],
])('fails approval after %s', async (_label, error) => {
  const proposal = await create();
  tasks.getTaskBulkCreationContext.mockRejectedValue(error);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('can retry a failed pre-execution read without issuing a write claim', async () => {
  const proposal = await create();
  tasks.getTaskBulkCreationContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'TASK_CREATION_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'TASK_CREATION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('approval_pending');
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
  expect((await decide(proposal)).result).toEqual(nativeResult(proposal));
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
});

it('rejects stale admin membership and hides another actor\'s receipts', async () => {
  const proposal = await create();
  members.getActiveMembership.mockResolvedValue(h.adminMember({ role: 'member' }));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(h.adminMember({ id: OTHER_ID }));
  const other = { ...h.adminContext(), member: { ...h.adminContext().member, id: OTHER_ID } };
  await expect(status(proposal, { context: other })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_NOT_FOUND' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('executes the exact task list once across concurrent approvals, retries and read-only receipt lookups', async () => {
  const proposal = await create();
  const results = await Promise.allSettled([decide(proposal), decide(proposal)]);
  const success = results.find((result) => result.status === 'fulfilled').value;
  expect(success).toEqual({ proposal_id: proposal.id, status: 'executed', result: nativeResult(proposal) });
  expect(await decide(proposal)).toEqual(success);
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
  expect(tasks.bulkCreateTasks).toHaveBeenCalledWith({
    workspaceId: context().workspace.id, containerId: CONTAINER_ID, tasks: proposal.parameters.tasks,
    actorMemberId: context().member.id, actorDisplayName: context().member.displayName,
    actorCtx: { workspaceId: context().workspace.id, actorUserId: context().userId,
      actorMemberId: context().member.id, ipAddress: null, userAgent: null },
    reviewedCreation: { userId: context().userId, isAdmin: true, proposalId: proposal.id, expected: proposal.before },
  });
  jest.clearAllMocks();
  expect(await status(proposal)).toMatchObject({ ...success, tool: 'bulk_create_tasks', container_id: CONTAINER_ID,
    task_ids: proposal.after.tasks.map((row) => row.task_id) });
  expect(await getProposalReceipts({ context: h.adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([expect.objectContaining({ status: 'executed', result: nativeResult(proposal) })]);
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
  expect(tasks.getTaskBulkCreationContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([{ tasks: [] }, { title: 'Other' }, { task_ids: [OTHER_ID] }, { isAdmin: true }, { split: true }])
('rejects approval-body overrides %j before execution', async (data) => {
  const proposal = await create();
  await expect(decide(proposal, { data })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('expires or rejects cards without creating any task', async () => {
  const rejected = await create();
  expect(await decide(rejected, { decision: 'reject' })).toEqual({ proposal_id: rejected.id, status: 'rejected' });
  await expect(decide(rejected)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_DECIDED' });
  const expired = await create();
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(expired.expires_at) + 1);
  await expect(decide(expired)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_EXPIRED' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
});

it('records a definite pre-insert conflict as failed with nothing applied and never retries', async () => {
  const proposal = await create();
  tasks.bulkCreateTasks.mockRejectedValue(new ConflictError('Eligibility changed before INSERT'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
    action: AUDIT_ACTIONS.AGENT_ACTION_FAILED, metadata: expect.objectContaining({ execution_outcome: 'not_applied' }),
  }));
});

it.each([
  ['transport, uncertain insert or required native audit failure', new AppError('Unavailable', 503, 'TASK_CREATION_UNAVAILABLE')],
  ['unexpected failure', new Error('Private upstream error')],
])('retains an irreversible claim after %s and never replays the batch', async (_label, error) => {
  const proposal = await create();
  tasks.bulkCreateTasks.mockRejectedValue(error);
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
});

const alter = (index, changes) => (proposal) => {
  const result = nativeResult(proposal);
  result.tasks[index] = { ...result.tasks[index], ...changes };
  return result;
};
it.each([
  ['a different task id', alter(1, { task_id: OTHER_ID })], ['a different container', alter(2, { container_id: OTHER_ID })],
  ['a changed title', alter(0, { title: 'Changed' })], ['a changed assignee', alter(1, { assigned_to: MEMBER_A })],
  ['an added assignee', alter(2, { assigned_to: MEMBER_B })], ['a changed due date', alter(1, { due_date: '2099-04-01' })],
  ['a changed description', alter(0, { description: 'Unexpected' })], ['a completed status', alter(0, { status: 'completed' })],
  ['a changed sort order', alter(1, { sort_order: 5 })], ['a changed creator', alter(1, { created_by: OTHER_ID })],
  ['added proofs', alter(0, { proofs: [{}] })], ['an admin confirmation', alter(2, { admin_confirmed_at: h.EXECUTION_TIME })],
  ['a deleted row', alter(0, { deleted_at: h.EXECUTION_TIME })], ['a missing timestamp', alter(0, { created_at: null })],
  ['inconsistent timestamps', alter(1, { updated_at: '2026-11-15T12:03:00.500Z' })],
  ['a different batch timestamp', alter(1, { created_at: '2026-11-15T12:03:01.000Z', updated_at: '2026-11-15T12:03:01.000Z' })],
  ['a missing row', (proposal) => ({ tasks: nativeResult(proposal).tasks.slice(0, 2) })],
  ['an extra row', (proposal) => ({ tasks: [...nativeResult(proposal).tasks, h.resultRow(proposal.id, 3)] })],
  ['reordered rows', (proposal) => ({ tasks: [...nativeResult(proposal).tasks].reverse() })],
  ['extra keys', (proposal) => ({ ...nativeResult(proposal), created: [] })],
  ['partial-success shape', () => ({ created: [], failed: [{ index: 0, error: 'x' }] })],
  ['a null result', () => null], ['an empty result', () => ({ tasks: [] })],
])('never certifies a batch result with %s', async (_label, build) => {
  const proposal = await create();
  tasks.bulkCreateTasks.mockImplementation(async () => build(proposal));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
});

it('fails required approval auditing before insertion and can complete final auditing without reinserting', async () => {
  const proposal = await create();
  audit.log.mockRejectedValueOnce(new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'));
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
  audit.log.mockImplementationOnce(async () => {});
  audit.log.mockImplementationOnce(async () => { throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); });
  await expect(decide(proposal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('audit_pending');
  expect((await decide(proposal)).status).toBe('executed');
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
});

it('rejects changed full-card projections and corrupted stored results and receipts', async () => {
  const proposal = await create();
  const rows = (changes) => ({ tasks: proposal.after.tasks.map((row, i) => (i === 1 ? { ...row, ...changes } : row)) });
  expect(proposalSchema.safeParse({ ...proposal, after: rows({ task_id: OTHER_ID }) }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: rows({ assigned_to: MEMBER_A }) }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: rows({ sort_order: 2 }) }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, after: { tasks: proposal.after.tasks.slice(0, 2) } }).success).toBe(false);
  expect(proposalSchema.safeParse({ ...proposal, parameters: { ...proposal.parameters, container_id: OTHER_ID } }).success).toBe(false);
  const outside = { ...proposal.parameters, tasks: proposal.parameters.tasks.map((row, i) => (i === 2 ? { ...row, assigned_to: OTHER_ID } : row)) };
  expect(proposalSchema.safeParse({ ...proposal, parameters: outside }).success).toBe(false);
  const pending = await status(proposal);
  expect(proposalStatusSchema.safeParse(pending).success).toBe(true);
  expect(proposalStatusSchema.safeParse({ ...pending, task_ids: [...pending.task_ids].reverse() }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...pending, task_ids: [OTHER_ID] }).success).toBe(false);
  await decide(proposal);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, task_ids: [...receipt.task_ids].reverse() }).success).toBe(false);
  expect(proposalStatusSchema.safeParse({ ...receipt, task_ids: receipt.task_ids.slice(0, 2) }).success).toBe(false);
  const key = (await redis.keys('kith:agent-proposal:*'))[0];
  const record = JSON.parse(await redis.get(key));
  record.result.tasks[1].title = 'Tampered';
  await redis.set(key, JSON.stringify(record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: h.adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
});

describe('bounded card size', () => {
  const longRows = (count, titleLength, descriptionLength) => Array.from({ length: count }, (_, i) => h.bulkArgsRow({
    title: `${i}`.padStart(3, '0') + 'T'.repeat(titleLength), description: 'd'.repeat(descriptionLength), due_date: '2099-01-01', assignee_id: MEMBER_A }));
  it.each([[8, 40, 60], [10, 20, 0]])('keeps a realistic %s-task card inside the stored record limit and executes it as one batch', async (count, title, description) => {
    const proposal = await create({ args: h.bulkArgs(longRows(count, title, description)) });
    expect(proposal.after.tasks).toHaveLength(count);
    expect(Buffer.byteLength(JSON.stringify(proposal), 'utf8')).toBeLessThan(PROPOSAL_LIMITS.recordBytes);
    expect((await decide(proposal)).status).toBe('executed');
    expect(tasks.bulkCreateTasks).toHaveBeenCalledTimes(1);
    expect(tasks.bulkCreateTasks.mock.calls[0][0].tasks).toHaveLength(count);
  });
  it.each([
    ['50 short tasks (the validator maximum)', 50, 10, 0], ['20 tasks with maximum-length text', 20, 190, 1900],
    ['maximum-length titles and descriptions', 50, 190, 1900],
  ])('rejects %s before storing anything, never splitting one approval into several batches', async (_label, count, title, description) => {
    await expect(create({ args: h.bulkArgs(longRows(count, title, description)) }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('too large') });
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    expect(audit.log).not.toHaveBeenCalled();
    expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
  });
});

describe('direct domain execution guards', () => {
  const actorCtx = { ipAddress: null, userAgent: null };
  it('refuses to apply a card reviewed for another actor or workspace before calling the service', async () => {
    const proposal = await create();
    for (const changes of [{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }]) {
      const tampered = { ...proposal, before: { ...proposal.before, ...changes } };
      await expect(domain.applyProposal({ context: h.adminContext(), proposal: tampered, actorCtx })).rejects.toBeDefined();
    }
    const stolen = { ...h.adminContext(), member: { ...h.adminContext().member, id: OTHER_ID } };
    await expect(domain.applyProposal({ context: stolen, proposal, actorCtx })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(tasks.bulkCreateTasks).not.toHaveBeenCalled();
  });
  it('never returns a service result that differs from the reviewed plan', async () => {
    const proposal = await create();
    for (const build of [
      (p) => h.bulkResult(p.id, p.parameters.tasks, { status: 'completed' }),
      (p) => ({ tasks: nativeResult(p).tasks.slice(1) }),
      (p) => ({ tasks: [...nativeResult(p).tasks].reverse() }),
    ]) {
      tasks.bulkCreateTasks.mockResolvedValueOnce(build(proposal));
      await expect(domain.applyProposal({ context: h.adminContext(), proposal, actorCtx })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    }
    tasks.bulkCreateTasks.mockResolvedValueOnce(nativeResult(proposal));
    await expect(domain.applyProposal({ context: h.adminContext(), proposal, actorCtx })).resolves.toEqual(nativeResult(proposal));
  });
});
