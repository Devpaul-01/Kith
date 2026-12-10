jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn(), getMemberDeletionContext: jest.fn(), deleteReviewedMember: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { AppError, BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/member-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalRecordSchema, proposalStatusSchema, PROPOSAL_LIMITS } = require('../../../src/agent/validators/proposal.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-member-deletion');

const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
const adminContext = h.adminContext;
const adminMember = h.adminMember;

let redis;
const create = (overrides = {}) => createProposal({
  context: adminContext(), tool: 'delete_member', selection: h.deletionContext(), args: {},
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
const setNative = (impl) => members.deleteReviewedMember.mockImplementation(impl);
const selectArgs = (overrides = {}) => ({ context: adminContext(), memberId: h.MEMBER_ID, ...overrides });
const echoResult = (overrides) => async () => h.result(overrides);
const resultFor = (overrides = {}) => h.result(overrides);

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  members.getMemberDeletionContext.mockReset().mockResolvedValue(h.deletionContext());
  members.deleteReviewedMember.mockReset().mockImplementation(echoResult());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); jest.restoreAllMocks(); });

it('registers an admin-only Tier 4 tool that takes no arguments, with no immediate executor', async () => {
  expect(domain.deleteMemberDefinition).toMatchObject({ name: 'delete_member', tier: 4, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.deleteMemberDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  expect(Object.keys(tool.function.parameters.properties ?? {})).toEqual([]);
  expect(description).toMatch(/soft delete/i);
  expect(description).toMatch(/no force or hard-delete option/i);
  expect(description).toMatch(/last active admin cannot be removed/i);
  expect(description).toMatch(/preserved/i);
  await expect(executeReadTool({ name: 'delete_member', args: {}, context: adminContext() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

const inactiveAdmin = () => ({ ...adminContext(), member: { ...adminContext().member, isActive: false } });
it.each([context(), null, inactiveAdmin()])('denies non-admin or invalid contexts before service access: %j', async (actor) => {
  await expect(domain.selectMemberDeletion(selectArgs({ context: actor }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(create({ context: actor })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getActiveMembership).not.toHaveBeenCalled();
  expect(members.getMemberDeletionContext).not.toHaveBeenCalled();
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it('normalizes the explicit ID and freezes the reviewed snapshot after fresh admin verification', async () => {
  const selected = await domain.selectMemberDeletion(selectArgs({ memberId: h.MEMBER_ID.toUpperCase() }));
  expect(selected).toEqual(h.deletionContext());
  expect([selected, selected.member, selected.effects].every(Object.isFrozen)).toBe(true);
  expect(members.getMemberDeletionContext).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, memberId: h.MEMBER_ID,
    callerId: adminContext().member.id, userId: adminContext().userId });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it.each([{ memberId: 'x' }, { memberId: undefined }])('rejects an invalid selection %j before service access', async (ids) => {
  await expect(domain.selectMemberDeletion(selectArgs(ids))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(members.getMemberDeletionContext).not.toHaveBeenCalled();
});

it('rejects a selection belonging to another admin, workspace or member', async () => {
  for (const wrong of [h.deletionContext({}, {}, { actor_member_id: OTHER_ID }), h.deletionContext({}, {}, { workspace_id: OTHER_ID })]) {
    members.getMemberDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectMemberDeletion(selectArgs())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  for (const wrong of [h.deletionContext({ member_id: OTHER_ID }), { ...h.deletionContext(), extra: 1 },
    h.deletionContext({ role: 'admin' }, { other_active_admin_count: 0 }), h.deletionContext({ member_id: adminContext().member.id })]) {
    members.getMemberDeletionContext.mockResolvedValue(wrong);
    await expect(domain.selectMemberDeletion(selectArgs())).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  }
});

it.each([
  [null], [[]],
  ...['member_id', 'force', 'hard_delete', 'deleted_at', 'is_active', 'role', 'status', 'notify', 'reason', 'confirmation_token',
    'conversation_id', 'delete_entries', 'delete_participations'].map((field) => [{ [field]: OTHER_ID }]),
])('rejects every model-supplied argument: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it('creates a complete Tier 4 card that shows the real counts and states the soft delete', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'delete_member', tier: 4, summary: 'Remove the selected member from the workspace.',
    parameters: h.parameters(), before: h.deletionContext(), after: h.after(),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
  expect(proposal.after).toEqual(proposalSchema.parse({ ...proposal }).after);
  expect(proposal.after.member).toMatchObject({ member_record: 'removed', display_name: 'Chika Okafor', is_active: false, deleted_at: 'on_approval' });
  expect(proposal.after.effects).toMatchObject({ deletion: 'soft_delete', hard_delete: 'not_performed', workspace_access: 'revoked',
    membership_cache: 'invalidation_requested', notification: { type: 'member_removed', recipient_count: 1, mode: 'best_effort_after_removal' } });
  const { record } = await stored(proposal);
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(record.secondaryConfirmation.token);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED,
    targetType: 'workspace_member', targetId: h.MEMBER_ID, metadata: expect.objectContaining({ before: proposal.before, after: proposal.after,
      sensitive_action: true, secondary_confirmation: false }) }));
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it.each([['an inactive member', { is_active: false }], ['a proxy', { is_proxy: true, has_linked_account: false }],
  ['an admin while another admin exists', { role: 'admin' }]])('creates a card for %s', async (_label, member) => {
  const selection = h.deletionContext(member);
  members.getMemberDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(proposal.before.member).toMatchObject(member);
  expect(proposal.after.member.member_record).toBe('removed');
  expect(proposal.after.effects.notification.recipient_count).toBe(member.has_linked_account === false ? 0 : 1);
});

it('stays within the storage limit even with maximum-size multi-byte names', async () => {
  const selection = h.deletionContext({ display_name: '漢'.repeat(500) });
  members.getMemberDeletionContext.mockResolvedValue(selection);
  const proposal = await create({ selection });
  expect(Buffer.byteLength(JSON.stringify((await stored(proposal)).record), 'utf8')).toBeLessThanOrEqual(PROPOSAL_LIMITS.recordBytes);
});

it('keeps an approval from executing and retains a private stable challenge and original expiry', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(await approve(proposal)).toEqual(first);
  expect(first).toMatchObject({ status: 'awaiting_confirmation', expires_at: proposal.expires_at });
  const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
  expect(receipts[0]).toMatchObject({ tool: 'delete_member', member_id: h.MEMBER_ID, status: 'awaiting_confirmation' });
  expect(JSON.stringify([proposal, receipts, audit.log.mock.calls])).not.toContain(first.confirmation_token);
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it('passes the exact admin identity, reviewed snapshot and parameters through one claimed execution', async () => {
  const proposal = await create({ conversationId: CONVERSATION_ID.toUpperCase() });
  const challenge = await approve(proposal);
  const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
  const executed = outcomes.find((outcome) => outcome.status === 'fulfilled').value;
  expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(await approve(proposal)).toEqual(executed);
  expect(await confirm(proposal, challenge)).toEqual(executed);
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
  expect(members.deleteReviewedMember).toHaveBeenCalledWith({ workspaceId: adminContext().workspace.id, memberId: h.MEMBER_ID,
    expected: proposal.before, proposalId: proposal.id, workspaceName: adminContext().workspace.name,
    actorCtx: { workspaceId: adminContext().workspace.id, actorUserId: adminContext().userId, actorMemberId: adminContext().member.id,
      ipAddress: null, userAgent: null } });
  const index = audit.log.mock.calls.findIndex(([call]) => call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED);
  expect(audit.log.mock.calls[index][0]).toMatchObject({ required: true, metadata: { secondary_confirmation: true, confirmation_method: 'typed' } });
  expect(audit.log.mock.invocationCallOrder[index]).toBeLessThan(members.deleteReviewedMember.mock.invocationCallOrder[0]);
  jest.clearAllMocks();
  const receipt = await status(proposal);
  expect(receipt).toMatchObject({ tool: 'delete_member', member_id: h.MEMBER_ID, status: 'executed', result: resultFor() });
  expect(JSON.stringify(receipt)).not.toContain(challenge.confirmation_token);
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
  expect(members.getMemberDeletionContext).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each([
  [{ display_name: 'Renamed' }, {}], [{ updated_at: '2026-12-06T00:00:00.000Z' }, {}], [{ role: 'admin' }, {}], [{ is_active: false }, {}],
  [{ has_linked_account: false }, {}], [{ is_proxy: true }, {}],
  [{}, { other_active_admin_count: 1 }], [{}, { participation_count: 9 }], [{}, { open_task_count: 0 }], [{}, { unsettled_entry_count: 7 }],
  [{}, { paid_entry_count: 6 }], [{}, { managed_proxy_count: 0 }],
])('fails confirmation after the reviewed member or counts changed: %j %j', async (member, effects) => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getMemberDeletionContext.mockResolvedValue(h.deletionContext(member, effects));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect((await status(proposal)).status).toBe('failed');
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it('fails closed without executing when the native read returns a different member than reviewed', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getMemberDeletionContext.mockResolvedValue(h.deletionContext({ member_id: OTHER_ID }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it.each([new ForbiddenError('Admin revoked'), new NotFoundError('Member missing'),
  new BusinessRuleError('Cannot remove the last active admin. Promote another member to admin first.'), new ConflictError('Changed')])
('requires a fresh card when eligibility, including the last-admin protection, is no longer valid: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getMemberDeletionContext.mockRejectedValue(error);
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
});

it('denies a revoked admin at confirmation and leaves an unavailable pre-execution read retryable', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  members.getActiveMembership.mockResolvedValue(adminMember({ role: 'member' }));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  members.getActiveMembership.mockResolvedValue(adminMember());
  members.getMemberDeletionContext.mockRejectedValueOnce(new AppError('Unavailable', 503, 'MEMBER_DELETION_UNAVAILABLE'));
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'MEMBER_DELETION_UNAVAILABLE' });
  expect((await status(proposal)).status).toBe('confirmation_pending');
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
});

it('retains the stable secondary audit when a retry is needed and cannot execute through approval alone', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  let fail = true;
  audit.log.mockImplementation(async (call) => {
    if (call.action === AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED && fail) { fail = false; throw new AppError('Unavailable', 503, 'AUDIT_UNAVAILABLE'); }
  });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_BUSY' });
  expect(members.deleteReviewedMember).not.toHaveBeenCalled();
  await expect(confirm(proposal, challenge)).resolves.toMatchObject({ status: 'executed' });
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
});

it('keeps an explicit native conflict failed and never replays the write', async () => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw new ConflictError('Atomic rejection'); });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
});

it.each([new AppError('Unavailable', 503, 'MEMBER_DELETION_UNAVAILABLE'), new Error('PRIVATE_UPSTREAM_FAILURE'), null])
('retains an irreversible claim after uncertain mutation or auditing: %j', async (error) => {
  const proposal = await create(); const challenge = await approve(proposal);
  setNative(async () => { throw error; });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect((await status(proposal)).status).toBe('indeterminate');
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(audit.log.mock.calls)).not.toContain('PRIVATE_UPSTREAM_FAILURE');
});

it.each([
  { member_id: OTHER_ID }, { member_id: null }, { member_id: 'bad' }, { is_active: true }, { deleted_at: null }, { membership_cache: 'invalidated' }, { extra: 'PRIVATE' },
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
  members.getMemberDeletionContext.mockRejectedValue(new Error('A saved result must not be revalidated'));
  const result = retry === 'approve' ? await approve(proposal) : await confirm(proposal, challenge);
  expect(result).toEqual({ proposal_id: proposal.id, status: 'executed', result: resultFor() });
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
});

it('binds the card, stored results and receipts to the exact member', async () => {
  const proposal = await create();
  const effects = proposal.after.effects;
  const bad = [
    { after: { ...proposal.after, member: { ...proposal.after.member, member_id: OTHER_ID } } },
    { after: { ...proposal.after, member: { ...proposal.after.member, display_name: 'Renamed' } } },
    { after: { ...proposal.after, member: { ...proposal.after.member, role: 'admin' } } },
    { after: { ...proposal.after, member: { ...proposal.after.member, is_active: true } } },
    { after: { ...proposal.after, effects: { ...effects, deletion: 'hard_delete' } } },
    { after: { ...proposal.after, effects: { ...effects, hard_delete: 'performed' } } },
    { after: { ...proposal.after, effects: { ...effects, notification: { ...effects.notification, recipient_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, other_active_admin_count: 9 } } },
    { after: { ...proposal.after, effects: { ...effects, preserved: { ...effects.preserved, open_task_count: 0 } } } },
    { after: { ...proposal.after, effects: { ...effects, preserved: { ...effects.preserved, ledger_entries: 'deleted' } } } },
    { parameters: { ...proposal.parameters, member_id: OTHER_ID } }, { parameters: { ...proposal.parameters, force: true } },
    { tier: 3 }, { secondary_confirmation: undefined }];
  for (const changes of bad) expect(proposalSchema.safeParse({ ...proposal, ...changes }).success).toBe(false);
  const { record } = await stored(proposal);
  expect(proposalRecordSchema.safeParse({ ...record, state: 'executing' }).success).toBe(false);
  const challenge = await approve(proposal); await confirm(proposal, challenge);
  const receipt = await status(proposal);
  expect(proposalStatusSchema.safeParse({ ...receipt, member_id: OTHER_ID }).success).toBe(false);
  const { member_id: _omitted, ...withoutMember } = receipt;
  expect(proposalStatusSchema.safeParse(withoutMember).success).toBe(false);
  const saved = await stored(proposal);
  saved.record.result.member_id = OTHER_ID;
  await redis.set(saved.key, JSON.stringify(saved.record), 'EX', PROPOSAL_LIMITS.retentionSeconds);
  await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
  expect(await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis }))
    .toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
  expect(members.deleteReviewedMember).toHaveBeenCalledTimes(1);
});

it('uses the member as the audit and status target', () => {
  expect(domain.getAuditTarget({ parameters: h.parameters() })).toEqual({ targetType: 'workspace_member', targetId: h.MEMBER_ID });
  expect(domain.getStatusTarget({ parameters: h.parameters() })).toEqual({ member_id: h.MEMBER_ID });
});
