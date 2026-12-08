jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/container.service', () => ({ getContainerCompletionContext: jest.fn(), completeReviewedContainer: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const containers = require('../../../src/services/container.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/container-completion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-container-completion');

const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;
const adminMember = h.adminMember;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'complete_container', selection: h.completionContext(), args: {},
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
const setNative = (impl) => containers.completeReviewedContainer.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), containerId: h.CONTAINER_ID, ...overrides });
// The receipt is bound to the card's own milestone id, which is fixed by the proposal id.
const resultFor = (proposal, overrides = {}, milestone = {}) => ({
  container_id: h.CONTAINER_ID, status: 'completed', completed_at: h.EXECUTION_TIME, updated_at: h.DB_CLOCK_TIME, outcome_details: proposal.parameters.outcome_details,
  milestone: { milestone_id: proposal.after.effects.milestone.milestone_id, outcome: 'created', ...milestone }, ...overrides,
});
const echoResult = (overrides, milestone) => async ({ proposalId, parameters }) => ({
  ...h.result({ updated_at: h.DB_CLOCK_TIME, outcome_details: parameters.outcome_details, ...overrides }),
  milestone: { milestone_id: require('../../../src/validators/container-completion.validator').containerCompletionMilestoneId(proposalId),
    outcome: 'created', ...milestone },
});

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  containers.getContainerCompletionContext.mockReset().mockResolvedValue(h.completionContext());
  containers.completeReviewedContainer.mockReset().mockImplementation(echoResult());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool exposing only optional outcome details, with no immediate executor', async () => {
  expect(domain.completeContainerDefinition).toMatchObject({ name: 'complete_container', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.completeContainerDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(tool.function.parameters.required ?? []).toEqual([]);
  expect(Object.keys(tool.function.parameters.properties)).toEqual(['outcome_details']);
  expect(description).toMatch(/does not close, cancel, confirm or resolve/i);
  expect(description).toMatch(/Outcome files cannot be added/i);
  expect(description).toMatch(/best-effort/i);
  await expect(executeReadTool({ name: 'complete_container', args: {}, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectContainerCompletion(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(containers.getContainerCompletionContext).not.toHaveBeenCalled();
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it('normalizes the explicit ID and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectContainerCompletion(selectArgs({ containerId: h.CONTAINER_ID.toUpperCase() }));
  expect(selected).toEqual(h.completionContext());
  expect([selected, selected.container, selected.effects].every(Object.isFrozen)).toBe(true);
  expect(containers.getContainerCompletionContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    callerId: adminContext().member.id, userId: adminContext().userId });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it.each([{ containerId: 'x' }, { containerId: undefined }])('rejects an invalid selection %j before service access', async (ids) => {
  await expect(domain.selectContainerCompletion(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(containers.getContainerCompletionContext).not.toHaveBeenCalled();
});

it('rejects a selection belonging to another admin, workspace or container', async () => {
  for (const wrong of [h.completionContext({}, {}, { actor_member_id: OTHER_ID }), h.completionContext({}, {}, { workspace_id: OTHER_ID })]) {
    containers.getContainerCompletionContext.mockResolvedValue(wrong);
    await expect(domain.selectContainerCompletion(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.completionContext({ container_id: OTHER_ID }), { ...h.completionContext(), extra: 1 }, h.completionContext({ status: 'completed' })]) {
    containers.getContainerCompletionContext.mockResolvedValue(wrong);
    await expect(domain.selectContainerCompletion(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  null, [], { outcome_details: '' }, { outcome_details: '   ' }, { outcome_details: 'x'.repeat(2001) }, { outcome_details: 5 }, { outcome_details: 'bad\u0000note' },
  ...['outcome_files', 'files', 'completed_at', 'updated_at', 'container_id', 'member_id', 'created_by', 'milestone', 'milestone_id', 'notify',
    'recipients', 'status', 'confirmation_token', 'conversation_id', 'close_tasks', 'resolve_entries'].map((field) => ({ [field]: OTHER_ID })),
].map((args) => [args]))('rejects invalid arguments and model-controlled files, identity, timestamps or side effects: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card with the real counts and without a stale or invented completion time', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'complete_container', tier: 4, summary: 'Complete the selected container.',
    parameters: h.parameters(), before: h.completionContext(), after: expect.any(Object),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toEqual(proposalSchema.parse({ ...proposal }).after);
  expect(proposal.after.container).toEqual({ ...h.after().container });
  expect(proposal.after.effects).toEqual({ ...h.after({}, { milestone: { milestone_id: proposal.after.effects.milestone.milestone_id } }).effects });
  expect(proposal.after.container).toMatchObject({ completed_at: 'on_approval', updated_at: 'on_approval', outcome_files: 'unchanged' });
  expect(proposal.after.effects.left_unchanged).toEqual({ open_task_count: 2, unsettled_entry_count: 1, tasks: 'unchanged',
    ledger_entries: 'unchanged', participants: 'unchanged' });
  expect(proposal.after.effects.notification).toEqual({ type: 'container_completed', recipient_count: 3, mode: 'best_effort_after_completion' });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'container', targetId: h.CONTAINER_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it('fixes the milestone id from the proposal id and titles the milestone after the container', async () => {
  const first = await create(); const second = await create();
  expect(first.after.effects.milestone.milestone_id).not.toBe(second.after.effects.milestone.milestone_id);
  expect(first.after.effects.milestone).toMatchObject({ title: 'Family savings pool completed', milestone_type: 'custom',
    milestone_date: 'on_approval', created_by: h.ACTOR_ID, description_from_outcome_details: false });
});

it('carries trimmed outcome details to the card and flags the milestone description', async () => {
  const proposal = await create({ args: { outcome_details: '  Raised 4,000 for the trip  ' } });
  expect(proposal.parameters.outcome_details).toBe('Raised 4,000 for the trip');
  expect(proposal.after.container.outcome_details).toBe('Raised 4,000 for the trip');
  expect(proposal.after.effects.milestone.description_from_outcome_details).toBe(true);
  expect((await create({ args: { outcome_details: null } })).parameters.outcome_details).toBeNull();
});

it('completes a recurring container with nothing to notify and nothing open', async () => {
  const selection = h.completionContext({ container_type: 'recurring' }, { participant_count: 0, open_task_count: 0, unsettled_entry_count: 0 });
  containers.getContainerCompletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.after.container.container_type).toBe('recurring');
  expect(proposal.after.effects.notification.recipient_count).toBe(0);
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'complete_container', container_id: h.CONTAINER_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase(), args: { outcome_details: 'Raised 4,000' } });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor(proposal) });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
  expect(containers.completeReviewedContainer).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, containerId: h.CONTAINER_ID,
    expected: proposal.before, parameters: proposal.parameters, proposalId: proposal.id,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(containers.completeReviewedContainer.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'complete_container', container_id: h.CONTAINER_ID, status: 'executed', result: resultFor(proposal) });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
  expect(containers.getContainerCompletionContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('certifies the completion and reports an unconfirmed milestone honestly', async () => {
  setNative(echoResult({}, { outcome: 'unconfirmed' }));
  const proposal = await create(); const challenge = await approve(proposal);
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed',
    result: { status: 'completed', milestone: { outcome: 'unconfirmed' } } });
  expect((await status(proposal)).result.milestone.outcome).toBe('unconfirmed');
});

it('stays within the storage limit with maximum ASCII outcome details and maximum-size names', async () => {
  const selection = h.completionContext({ name: 'n'.repeat(200) });
  containers.getContainerCompletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { outcome_details: 'x'.repeat(2000) } });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('stays within the storage limit with long multi-byte text that fits', async () => {
  const selection = h.completionContext({ name: '漢'.repeat(200) });
  containers.getContainerCompletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection, args: { outcome_details: '漢'.repeat(900) } });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('rejects a card that would not fit the stored record before it is saved', async () => {
  const selection = h.completionContext({ name: '漢'.repeat(200) });
  containers.getContainerCompletionContext.mockResolvedValue(selection);
  await expect(create({ selection, args: { outcome_details: '漢'.repeat(2000) } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
});

it.each([
  [{ name: 'Renamed' }, {}], [{ updated_at: '2026-12-06T00:00:00.000Z' }, {}], [{ enable_money: false }, {}], [{ container_type: 'recurring' }, {}],
  [{}, { participant_count: 4 }], [{}, { open_task_count: 0 }], [{}, { unsettled_entry_count: 7 }],
])('fails confirmation after the reviewed container or its counts changed: %j %j', async (container, effects) => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerCompletionContext.mockResolvedValue(h.completionContext(container, effects));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different container than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerCompletionContext.mockResolvedValue(h.completionContext({ container_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Container missing'), new BusinessRuleError('Container no longer active'), new ConflictError('Changed')])
('requires a fresh card when eligibility is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  containers.getContainerCompletionContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  containers.getContainerCompletionContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'CONTAINER_COMPLETION_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'CONTAINER_COMPLETION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(containers.completeReviewedContainer).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'CONTAINER_COMPLETION_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { container_id: OTHER_ID }, { outcome_details: 'other' }, { status: 'cancelled' }, { status: 'active' }, { completed_at: null }, { updated_at: 'bad' },
  { milestone: { milestone_id: OTHER_ID, outcome: 'created' } }, { milestone: { milestone_id: h.MILESTONE_ID, outcome: 'delivered' } },
  { milestone: undefined }, { extra: 'PRIVATE' }, { outcome_files: [] },
])('never certifies a result that differs from the reviewed card: %j', async (changes) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async (args) => ({ ...(await echoResult()(args)), ...changes }));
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
  containers.getContainerCompletionContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor(proposal) });
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact container and milestone', async () => {
  const proposal = await create();
  const bad = [{ after: { ...proposal.after, container: { ...proposal.after.container, status: 'archived' } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, outcome_files: 'cleared' } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, outcome_details: 'other' } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, container_id: OTHER_ID } } },
    { after: { ...proposal.after, container: { ...proposal.after.container, name: 'Renamed' } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, notification: { ...proposal.after.effects.notification, recipient_count: 99 } } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, left_unchanged: { ...proposal.after.effects.left_unchanged, open_task_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, left_unchanged: { ...proposal.after.effects.left_unchanged, tasks: 'closed' } } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, milestone: { ...proposal.after.effects.milestone, milestone_id: OTHER_ID } } } },
    { after: { ...proposal.after, effects: { ...proposal.after.effects, milestone: { ...proposal.after.effects.milestone, created_by: OTHER_ID } } } },
    { parameters: { ...proposal.parameters, container_id: OTHER_ID } }, { parameters: { ...proposal.parameters, outcome_details: 'other' } },
    { parameters: { ...proposal.parameters, outcome_files: [] } }, { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, container_id: OTHER_ID }).success).toBe(false);
  const saved = await stored(proposal);
  saved.record.result.milestone.milestone_id = OTHER_ID;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(containers.completeReviewedContainer).toHaveBeenCalledTimes(1);
});

it('uses the container as the audit target and exposes only the container identity in the status', () => {
  const params = h.parameters();
  expect(domain.getAuditTarget({ parameters: params })).toEqual({ targetType: 'container', targetId: h.CONTAINER_ID });
  expect(domain.getStatusTarget({ parameters: params })).toEqual({ container_id: h.CONTAINER_ID });
});
