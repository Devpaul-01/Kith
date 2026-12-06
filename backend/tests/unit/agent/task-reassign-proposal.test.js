jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/task.service', () => ({ getTaskReassignmentContext: jest.fn(), reassignReviewedTask: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { ConflictError, NotFoundError, BusinessRuleError, ForbiddenError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/task-reassign-proposal.service');
const { createProposal, decideProposal, getProposalStatus } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalStatusSchema } = require('../../../src/agent/validators/proposal.validator');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const { SESSION_ID } = require('../../helpers/agent-dispute-raise');

const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '77777777-7777-4777-8777-777777777777';
const ASSIGNEE_ID = '55555555-5555-4555-8555-555555555555';
const PREVIOUS_ID = '66666666-6666-4666-8666-666666666666';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const asAdmin = (base = context()) => ({ ...base, member: { ...base.member, role: 'admin' } });
const actor = asAdmin();
const selection = (changes = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Wedding', status: 'active', enable_tasks: true, updated_at: UPDATED_AT, ...changes.container },
  task: { task_id: TASK_ID, title: 'Tent setup', status: 'pending', assigned_to: PREVIOUS_ID, updated_at: UPDATED_AT, ...changes.task },
  assignee: { member_id: ASSIGNEE_ID, display_name: 'Grace', member_role: 'member', is_active: true, is_proxy: false,
    member_updated_at: UPDATED_AT, participant_id: OTHER_ID, participant_added_at: UPDATED_AT, tasks_enabled: true, ...changes.assignee },
  ...Object.fromEntries(Object.entries(changes).filter(([key]) => !['container', 'task', 'assignee'].includes(key))) });
const reassigned = (changes = {}) => ({ task_id: TASK_ID, assigned_to: ASSIGNEE_ID, updated_at: '2026-11-26T11:00:00.000000+00:00', ...changes });

let redis;
const create = (overrides = {}) => createProposal({ context: actor, tool: 'reassign_task', selection: selection(),
  args: {}, turnId: SESSION_ID, redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue({ ...member(), role: 'admin' });
  tasks.getTaskReassignmentContext.mockReset().mockResolvedValue(selection());
  tasks.reassignReviewedTask.mockReset().mockResolvedValue(reassigned());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin Tier 3 proposal with no arguments and no immediate executor', async () => {
  expect(domain.reassignTaskDefinition).toMatchObject({ name: 'reassign_task', tier: 3, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.reassignTaskDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters.properties).toEqual({});
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  await expect(executeReadTool({ name: 'reassign_task', args: {}, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(tasks.reassignReviewedTask).not.toHaveBeenCalled();
});

it('selects a task and assignee as the authenticated admin and returns a frozen snapshot', async () => {
  const selected = await domain.selectTaskReassignment({ context: actor, containerId: CONTAINER_ID.toUpperCase(),
    taskId: TASK_ID, assigneeId: ASSIGNEE_ID });
  expect(tasks.getTaskReassignmentContext).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID,
    taskId: TASK_ID, assigneeId: ASSIGNEE_ID, callerId: actor.member.id, userId: actor.userId });
  expect(selected).toEqual(selection());
  expect([selected, selected.container, selected.task, selected.assignee].every(Object.isFrozen)).toBe(true);
});

it('refuses members, invalid contexts and mismatched service results before anything else', async () => {
  const target = { containerId: CONTAINER_ID, taskId: TASK_ID, assigneeId: ASSIGNEE_ID };
  await expect(domain.selectTaskReassignment({ context: context(), ...target })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(domain.selectTaskReassignment({ context: null, ...target })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(tasks.getTaskReassignmentContext).not.toHaveBeenCalled();
  tasks.getTaskReassignmentContext.mockResolvedValue(selection({ assignee: { member_id: OTHER_ID } }));
  await expect(domain.selectTaskReassignment({ context: actor, ...target })).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
});

it('creates the exact Tier 3 card binding the task version and the new assignee', async () => {
  const proposal = await create();
  expect(proposalSchema.parse(proposal)).toEqual(proposal);
  expect(proposal).toMatchObject({ tool: 'reassign_task', tier: 3, summary: 'Reassign the selected task to the selected member.',
    parameters: { container_id: CONTAINER_ID, task_id: TASK_ID, assignee_id: ASSIGNEE_ID }, before: selection(),
    after: { task_id: TASK_ID, assigned_to: ASSIGNEE_ID } });
  expect(tasks.reassignReviewedTask).not.toHaveBeenCalled();
});

it.each([{ assignee_id: OTHER_ID }, { note: 'x' }])('rejects arguments %j before any proposal', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('*')).toEqual([]);
});

it('creates a card for an active proxy assignee that states they are a proxy', async () => {
  const proxied = selection({ assignee: { is_proxy: true } });
  tasks.getTaskReassignmentContext.mockResolvedValue(proxied);
  const proposal = await create({ selection: proxied });
  expect(proposal.before.assignee).toMatchObject({ member_id: ASSIGNEE_ID, is_proxy: true });
  expect(proposal.after).toEqual({ task_id: TASK_ID, assigned_to: ASSIGNEE_ID });
});

it.each([
  [{ actor_member_id: OTHER_ID }], [{ workspace_id: OTHER_ID }], [{ member_role: 'member' }],
  [{ task: { status: 'in_progress' } }], [{ task: { assigned_to: ASSIGNEE_ID } }], [{ container: { status: 'archived' } }],
  [{ assignee: { tasks_enabled: false } }], [{ assignee: { is_active: false } }], [{ assignee: { is_proxy: 'yes' } }],
])('refuses a selection that is not an eligible reassignment %j', async (changes) => {
  await expect(create({ selection: selection(changes) })).rejects.toBeDefined();
  expect(await redis.keys('*')).toEqual([]);
});

it('executes after approval with the exact reviewed version and returns a receipt', async () => {
  const proposal = await create();
  const reply = await approve(proposal);
  expect(tasks.reassignReviewedTask).toHaveBeenCalledTimes(1);
  expect(tasks.reassignReviewedTask).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, taskId: TASK_ID,
    expected: proposal.before, proposalId: proposal.id, actorDisplayName: actor.member.displayName,
    actorCtx: { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null } });
  expect(reply).toMatchObject({ status: 'executed', result: reassigned() });
  const receipt = await getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });
  expect(proposalStatusSchema.parse(receipt)).toMatchObject({ proposal_id: proposal.id, status: 'executed',
    tool: 'reassign_task', task_id: TASK_ID, result: reassigned() });
  expect(audit.log.mock.calls.every(([entry]) => entry.targetId === TASK_ID && entry.targetType === 'task')).toBe(true);
});

it.each([
  ['not found', new NotFoundError('Task not found')], ['no longer reassignable', new BusinessRuleError('Only pending or overdue unconfirmed tasks can be reassigned')],
  ['no longer permitted', new ForbiddenError('Active workspace admin membership required')],
])('treats a task that is %s at approval as stale and writes nothing', async (_label, error) => {
  const proposal = await create();
  tasks.getTaskReassignmentContext.mockRejectedValue(error);
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.reassignReviewedTask).not.toHaveBeenCalled();
});

it.each([
  ['retitled', { task: { title: 'Renamed' } }], ['touched', { task: { updated_at: '2026-11-26T10:30:00.000000+00:00' } }],
  ['reassigned by someone else', { task: { assigned_to: OTHER_ID } }], ['moved to a renamed container', { container: { name: 'Other' } }],
  ['re-enrolled assignee', { assignee: { participant_id: PREVIOUS_ID } }],
])('treats a task that was %s after review as stale', async (_label, changes) => {
  const proposal = await create();
  tasks.getTaskReassignmentContext.mockResolvedValue(selection(changes));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.reassignReviewedTask).not.toHaveBeenCalled();
});

it('maps the compare-and-set conflict to stale and never retries it', async () => {
  const proposal = await create();
  tasks.reassignReviewedTask.mockRejectedValue(new ConflictError('The task changed and can no longer be reassigned'));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE', statusCode: 409 });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(tasks.reassignReviewedTask).toHaveBeenCalledTimes(1);
});

it.each([
  ['an unexpected failure', () => { tasks.reassignReviewedTask.mockRejectedValue(new Error('PRIVATE')); }],
  ['a different task', () => { tasks.reassignReviewedTask.mockResolvedValue(reassigned({ task_id: OTHER_ID })); }],
  ['a different assignee', () => { tasks.reassignReviewedTask.mockResolvedValue(reassigned({ assigned_to: PREVIOUS_ID })); }],
  ['a malformed result', () => { tasks.reassignReviewedTask.mockResolvedValue({ task_id: TASK_ID }); }],
])('keeps %s uncertain and blocks a second mutation', async (_label, script) => {
  const proposal = await create();
  script();
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(tasks.reassignReviewedTask).toHaveBeenCalledTimes(1);
});
