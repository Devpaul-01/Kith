jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/task.service', () => ({ getTaskStatusOverrideContext: jest.fn(), overrideReviewedTaskStatus: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/task-status-override-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-status-override');

const COMPLETE = { status: 'completed' };
const REOPEN = { status: 'in_progress' };
const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'override_task_status', selection: h.overrideContext(), args: COMPLETE,
  turnId: SESSION_ID, redisFactory: () => redis, ...overrides,
});
const createReopen = (overrides = {}) => create({ selection: h.completedContext(), args: REOPEN, ...overrides });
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
const setNative = (impl) => tasks.overrideReviewedTaskStatus.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, taskId: h.TASK_ID, ...overrides });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(h.adminMember());
  tasks.getTaskStatusOverrideContext.mockReset().mockResolvedValue(h.overrideContext());
  tasks.overrideReviewedTaskStatus.mockReset().mockImplementation(async () => h.result());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool exposing only status and note, with no immediate executor', async () => {
  expect(domain.overrideTaskStatusDefinition).toMatchObject({ name: 'override_task_status', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.overrideTaskStatusDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(tool.function.parameters.required).toEqual(['status']);
  expect(Object.keys(tool.function.parameters.properties).sort()).toEqual(['note', 'status']);
  expect(description).toMatch(/never a\s+confirmation/i);
  expect(description).toMatch(/never changed, opened or treated as verified/i);
  await expect(executeReadTool({ name: 'override_task_status', args: COMPLETE, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectTaskStatusOverride(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(tasks.getTaskStatusOverrideContext).not.toHaveBeenCalled();
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('normalizes explicit IDs and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectTaskStatusOverride(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase(), taskId: h.TASK_ID.toUpperCase() }));
  expect(selected).toEqual(h.overrideContext());
  expect([selected, selected.container, selected.task].every(Object.isFrozen)).toBe(true);
  expect(tasks.getTaskStatusOverrideContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    taskId: h.TASK_ID, callerId: adminContext().member.id, userId: adminContext().userId });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it.each([{ containerId: 'x' }, { taskId: 'x' }, { containerId: undefined }, { taskId: undefined }])(
  'rejects an invalid selection %j before service access', async (ids) => {
    await expect(domain.selectTaskStatusOverride(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(tasks.getTaskStatusOverrideContext).not.toHaveBeenCalled();
  });

it('rejects a selection belonging to another admin, workspace, container or task', async () => {
  for (const wrong of [h.overrideContext({}, { actor_member_id: OTHER_ID }), h.overrideContext({}, { workspace_id: OTHER_ID })]) {
    tasks.getTaskStatusOverrideContext.mockResolvedValue(wrong);
    await expect(domain.selectTaskStatusOverride(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  const otherContainer = h.overrideContext();
  otherContainer.container.container_id = OTHER_ID;
  for (const wrong of [otherContainer, h.overrideContext({ task_id: OTHER_ID }), { ...h.overrideContext(), extra: 1 }]) {
    tasks.getTaskStatusOverrideContext.mockResolvedValue(wrong);
    await expect(domain.selectTaskStatusOverride(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  {}, null, [], { note: 'x' }, { status: 'overdue' }, { status: 'deleted' }, { status: 'Completed' }, { status: '' }, { status: 5 },
  { ...COMPLETE, note: '' }, { ...COMPLETE, note: '   ' }, { ...COMPLETE, note: 'x'.repeat(501) }, { ...COMPLETE, note: 5 },
  { ...COMPLETE, note: 'bad\u0000note' },
  ...['completed_at', 'completed_by', 'updated_at', 'task_id', 'container_id', 'member_id', 'assigned_to', 'admin_confirmed_at',
    'admin_note', 'proofs', 'proof_count', 'completion_note', 'confirmation_token', 'conversation_id'].map((field) => ({ ...COMPLETE, [field]: OTHER_ID })),
].map((args) => [args]))('rejects invalid arguments and model-controlled timestamps, identity or proof fields: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('rejects a request for the status the task already has before any state is saved', async () => {
  await expect(create({ args: { status: 'in_progress' } })).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  await expect(create({ selection: h.completedContext(), args: { status: 'completed', note: 'New note' } })).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  expect(audit.log).not.toHaveBeenCalled();
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 completion card without a stale or invented completion timestamp', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'override_task_status', tier: 4, summary: 'Set the selected task to the requested status.',
    parameters: h.parameters(), before: h.overrideContext(), after: h.after(), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
    expires_at: expect.any(String) });
  expect(proposal.after.task).toMatchObject({ completed_at: 'on_approval', updated_at: 'on_approval', completed_by: h.ACTOR_ID,
    admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'task', targetId: h.TASK_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('shows a reopen card that clears the completion and confirmation, keeps the note and leaves proofs unverified', async () => {
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.completedContext());
  const proposal = await createReopen();
  expect(proposal.parameters).toEqual(h.reopenParameters());
  expect(proposal.after).toEqual(h.reopenAfter());
  expect(proposal.after.effect).toEqual({ completion: 'cleared', admin_confirmation: 'cleared', proof_count: 2, proofs: 'unchanged_unverified' });
  expect(proposal.before.task).toMatchObject({ admin_confirmed_at: h.CONFIRMED_AT, admin_note: 'Looks good', proof_count: 2 });
});

it('resolves the requested note: omitted keeps, null clears and text replaces', async () => {
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.completedContext());
  expect((await createReopen({ args: { ...REOPEN, note: null } })).parameters.completion_note).toBeNull();
  expect((await createReopen({ args: { ...REOPEN, note: '  Reopened for rework  ' } })).parameters.completion_note).toBe('Reopened for rework');
  expect((await createReopen({ args: { ...REOPEN, note: 'x'.repeat(500) } })).parameters.completion_note).toHaveLength(500);
  expect((await createReopen()).parameters.completion_note).toBe('Collected everything');
});

it('allows leaving overdue and cancelling, with the real effect on each field', async () => {
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.overrideContext({ status: 'overdue' }));
  const cancelled = await create({ selection: h.overrideContext({ status: 'overdue' }), args: { status: 'cancelled' } });
  expect(cancelled.after).toEqual(h.after({ status: 'cancelled', completed_at: null, completed_by: null }, { completion: 'unchanged' }));
  const pending = await create({ selection: h.overrideContext({ status: 'overdue' }), args: { status: 'pending' } });
  expect(pending.after.task).toMatchObject({ status: 'pending', completed_at: null, completed_by: null });
});

it('reports stale completion data on a not-completed task as cleared', async () => {
  const selection = h.overrideContext({ completed_at: h.COMPLETED_AT, completed_by: h.ASSIGNEE_ID });
  tasks.getTaskStatusOverrideContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { status: 'pending' } });
  expect(proposal.after.effect).toMatchObject({ completion: 'cleared', admin_confirmation: 'unchanged' });
  expect(proposal.after.task).toMatchObject({ completed_at: null, completed_by: null });
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'override_task_status', container_id: h.CONTAINER_ID, task_id: h.TASK_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: h.result() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    taskId: h.TASK_ID, expected: proposal.before, parameters: proposal.parameters, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(tasks.overrideReviewedTaskStatus.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'override_task_status', container_id: h.CONTAINER_ID, task_id: h.TASK_ID, status: 'executed', result: h.result() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
  expect(tasks.getTaskStatusOverrideContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('executes a reopen whose result carries no completion timestamp', async () => {
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.completedContext());
  setNative(async () => h.reopenResult());
  const proposal = await createReopen(); const challenge = await approve(proposal);
  await expect(confirm(proposal, challenge)).resolves.toEqual({ proposal_id: proposal.id, status: 'executed', result: h.reopenResult() });
  expect(await status(proposal)).toMatchObject({ task_id: h.TASK_ID, status: 'executed', result: h.reopenResult() });
});

it('stays within the storage limit with maximum-size text', async () => {
  const selection = h.overrideContext({ title: '漢'.repeat(200), completion_note: '漢'.repeat(500) }, {});
  selection.container.name = '漢'.repeat(200);
  tasks.getTaskStatusOverrideContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { status: 'cancelled', note: '漢'.repeat(500) } });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('rejects a card that would not fit the stored record before it is saved', async () => {
  const selection = h.overrideContext({ title: '漢'.repeat(200), completion_note: '漢'.repeat(2000), admin_note: '漢'.repeat(2000) });
  selection.container.name = '漢'.repeat(200);
  tasks.getTaskStatusOverrideContext.mockResolvedValue(selection);
  await expect(create({ selection, args: { status: 'cancelled', note: '漢'.repeat(500) } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
});

it.each([
  [{}, { container_updated: true }], [{ status: 'pending' }, {}], [{ title: 'Renamed' }, {}], [{ assigned_to: h.OTHER_MEMBER_ID }, {}],
  [{ completed_at: h.COMPLETED_AT }, {}], [{ completion_note: 'Changed' }, {}], [{ admin_confirmed_at: h.CONFIRMED_AT }, {}],
  [{ admin_note: 'x' }, {}], [{ proof_count: 1 }, {}], [{ updated_at: '2026-12-05T00:00:00.000Z' }, {}],
])('fails confirmation after the reviewed task or container changed: %j %j', async (task, flags) => {
  const proposal = await create(); const challenge = await approve(proposal);
  const changed = h.overrideContext(task);
  if (flags.container_updated) changed.container.updated_at = '2026-12-06T00:00:00.000Z';
  tasks.getTaskStatusOverrideContext.mockResolvedValue(changed);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different task than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.overrideContext({ task_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Task missing'), new BusinessRuleError('Container archived'), new ConflictError('Changed')])
('requires a fresh card when eligibility is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  tasks.getTaskStatusOverrideContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(h.adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(h.adminMember());
  tasks.getTaskStatusOverrideContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'TASK_STATUS_OVERRIDE_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'TASK_STATUS_OVERRIDE_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(tasks.overrideReviewedTaskStatus).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'TASK_STATUS_OVERRIDE_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { status: 'cancelled' }, { status: 'in_progress' }, { completed_by: OTHER_ID }, { completed_by: null }, { completed_at: null },
  { completion_note: 'other' }, { title: 'Renamed' }, { assigned_to: null }, { task_id: OTHER_ID }, { container_id: OTHER_ID },
  { admin_confirmed_at: h.CONFIRMED_AT }, { admin_confirmed_by: h.ACTOR_ID }, { admin_note: 'Looks good' },
  { completed_at: h.COMPLETED_AT, updated_at: h.EXECUTION_TIME }, { completed_at: 'on_approval' }, { updated_at: 'on_approval' }, { extra: 'PRIVATE' },
])('never certifies a result that differs from the reviewed card: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => ({ task: { ...h.result().task, ...changes } }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(JSON.stringify(await status(proposal).catch((error) => error.message))).not.toContain('PRIVATE');
});

it('never certifies a result with extra keys or a completion that does not match the update time', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => ({ ...h.result(), extra: 1 }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
});

it('never certifies a reopen result that still carries a completion', async () => {
  tasks.getTaskStatusOverrideContext.mockResolvedValue(h.completedContext());
  const proposal = await createReopen(); const challenge = await approve(proposal);
  setNative(async () => h.reopenResult({ completed_at: h.EXECUTION_TIME, completed_by: h.ACTOR_ID }));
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
  tasks.getTaskStatusOverrideContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: h.result() });
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact container and task', async () => {
  const proposal = await create();
  const bad = [{ after: { ...proposal.after, effect: { ...proposal.after.effect, completion: 'cleared' } } },
    { after: { ...proposal.after, effect: { ...proposal.after.effect, proofs: 'verified' } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, status: 'cancelled' } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, completed_at: null } } },
    { after: { ...proposal.after, task: { ...proposal.after.task, admin_note: 'kept' } } },
    { parameters: { ...proposal.parameters, task_id: OTHER_ID } }, { parameters: { ...proposal.parameters, container_id: OTHER_ID } },
    { parameters: { ...proposal.parameters, status: 'overdue' } }, { parameters: { ...proposal.parameters, completion_note: 'other' } },
    { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  for (const changes of [{ task_id: OTHER_ID }, { container_id: OTHER_ID }]) {
    expect(proposalStatusSchema.safeParse({ ...receipt, ...changes }).success).toBe(false);
  }
  const saved = await stored(proposal);
  saved.record.result.task.title = 'Tampered';
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(tasks.overrideReviewedTaskStatus).toHaveBeenCalledTimes(1);
});

it('uses the task as the audit target and exposes only the container and task identity in the status', () => {
  const params = h.parameters();
  expect(domain.getAuditTarget({ parameters: params })).toEqual({ targetType: 'task', targetId: h.TASK_ID });
  expect(domain.getStatusTarget({ parameters: params })).toEqual({ container_id: h.CONTAINER_ID, task_id: h.TASK_ID });
});
