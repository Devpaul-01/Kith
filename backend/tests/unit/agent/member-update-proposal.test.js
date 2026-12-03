jest.mock('../../../src/services/member.service', () => ({
  getActiveMembership: jest.fn(), getMemberUpdateContext: jest.fn(), updateReviewedMember: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { ConflictError, NotFoundError, ForbiddenError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/member-update-proposal.service');
const { createProposal, decideProposal, getProposalStatus } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalStatusSchema } = require('../../../src/agent/validators/proposal.validator');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const { SESSION_ID } = require('../../helpers/agent-dispute-raise');

const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const asAdmin = (base = context()) => ({ ...base, member: { ...base.member, role: 'admin' } });
const actor = asAdmin();
const selection = (changes = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  member: { member_id: MEMBER_ID, display_name: 'Chika', relationship_to_head: null, relationship_category: 'other', date_of_birth: null,
    admin_notes: null, role: 'member', is_proxy: true, has_linked_account: false, updated_at: UPDATED_AT, ...changes.member },
  ...Object.fromEntries(Object.entries(changes).filter(([key]) => key !== 'member')) });
const updated = (changes = { display_name: 'Chika O' }, extra = {}) => ({ member_id: MEMBER_ID, changes,
  updated_at: '2026-11-26T11:00:00.000000+00:00', ...extra });

let redis;
const create = (overrides = {}) => createProposal({ context: actor, tool: 'update_member', selection: selection(),
  args: { display_name: 'Chika O' }, turnId: SESSION_ID, redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue({ ...member(), role: 'admin' });
  members.getMemberUpdateContext.mockReset().mockResolvedValue(selection());
  members.updateReviewedMember.mockReset().mockResolvedValue(updated());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin Tier 3 proposal with the metadata-only allowlist and no immediate executor', async () => {
  expect(domain.updateMemberDefinition).toMatchObject({ name: 'update_member', tier: 3, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.updateMemberDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(Object.keys(tool.function.parameters.properties)).toEqual(
    ['display_name', 'relationship_to_head', 'relationship_category', 'date_of_birth', 'admin_notes']);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  await expect(executeReadTool({ name: 'update_member', args: { display_name: 'Chika O' }, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(members.updateReviewedMember).not.toHaveBeenCalled();
});

it('selects a member as the authenticated admin and returns a frozen snapshot', async () => {
  const selected = await domain.selectMemberUpdate({ context: actor, memberId: MEMBER_ID.toUpperCase() });
  expect(members.getMemberUpdateContext).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, memberId: MEMBER_ID,
    callerId: actor.member.id, userId: actor.userId });
  expect(selected).toEqual(selection());
  expect(Object.isFrozen(selected) && Object.isFrozen(selected.member)).toBe(true);
});

it('refuses members and invalid contexts before reading anything', async () => {
  await expect(domain.selectMemberUpdate({ context: context(), memberId: MEMBER_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(domain.selectMemberUpdate({ context: null, memberId: MEMBER_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(members.getMemberUpdateContext).not.toHaveBeenCalled();
});

it('creates the exact Tier 3 card with before/after and binds the reviewed version', async () => {
  const proposal = await create();
  expect(proposalSchema.parse(proposal)).toEqual(proposal);
  expect(proposal).toMatchObject({ tool: 'update_member', tier: 3, summary: 'Update the selected member.',
    parameters: { member_id: MEMBER_ID, display_name: 'Chika O' }, before: selection(),
    after: { member_id: MEMBER_ID, changes: { display_name: 'Chika O' }, updated_at: 'on_approval' } });
  expect(members.updateReviewedMember).not.toHaveBeenCalled();
});

it('keeps canonical field order and supports clearing values', async () => {
  members.getMemberUpdateContext.mockResolvedValue(selection({ member: { admin_notes: 'x', date_of_birth: '1990-02-03' } }));
  const proposal = await create({ selection: selection({ member: { admin_notes: 'x', date_of_birth: '1990-02-03' } }),
    args: { admin_notes: null, date_of_birth: null, display_name: 'Chika O' } });
  expect(Object.keys(proposal.after.changes)).toEqual(['display_name', 'date_of_birth', 'admin_notes']);
  expect(proposal.after.changes).toEqual({ display_name: 'Chika O', date_of_birth: null, admin_notes: null });
});

it.each([
  [{}], [{ display_name: 'Chika' }], [{ role: 'admin' }], [{ is_active: false }], [{ is_proxy: false }], [{ proxy_managed_by: OTHER_ID }],
  [{ member_id: MEMBER_ID, display_name: 'Chika O' }], [{ date_of_birth: 'tomorrow' }], [{ admin_notes: null }],
])('rejects arguments %j before any proposal', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('*')).toEqual([]);
});

it.each([
  [{ actor_member_id: OTHER_ID }], [{ workspace_id: OTHER_ID }], [{ member_role: 'member' }],
  [{ member: { updated_at: 'not-a-time' } }], [{ member: { role: 'owner' } }],
])('refuses a selection that is not the authenticated admin or an editable member %j', async (changes) => {
  await expect(create({ selection: selection(changes) })).rejects.toBeDefined();
  expect(await redis.keys('*')).toEqual([]);
});

it('executes after approval with the exact reviewed version and changes, and returns a receipt', async () => {
  const proposal = await create();
  const reply = await approve(proposal);
  expect(members.updateReviewedMember).toHaveBeenCalledTimes(1);
  expect(members.updateReviewedMember).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, memberId: MEMBER_ID,
    expected: proposal.before, changes: { display_name: 'Chika O' }, proposalId: proposal.id,
    actorCtx: { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null } });
  expect(reply).toMatchObject({ status: 'executed', result: updated() });
  const receipt = await getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });
  expect(proposalStatusSchema.parse(receipt)).toMatchObject({ proposal_id: proposal.id, status: 'executed',
    tool: 'update_member', member_id: MEMBER_ID, result: updated() });
  expect(audit.log.mock.calls.every(([entry]) => entry.targetId === MEMBER_ID && entry.targetType === 'workspace_member')).toBe(true);
});

it.each([
  ['not found', new NotFoundError('Member not found')],
  ['no longer permitted', new ForbiddenError('Active admin membership required')],
])('treats a member that is %s at approval as stale and writes nothing', async (_label, error) => {
  const proposal = await create();
  members.getMemberUpdateContext.mockRejectedValue(error);
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(members.updateReviewedMember).not.toHaveBeenCalled();
});

it.each([
  ['renamed', { member: { display_name: 'Renamed' } }], ['touched', { member: { updated_at: '2026-11-26T10:30:00.000000+00:00' } }],
  ['promoted', { member: { role: 'admin' } }], ['linked', { member: { has_linked_account: true } }],
])('treats a member that was %s after review as stale', async (_label, changes) => {
  const proposal = await create();
  members.getMemberUpdateContext.mockResolvedValue(selection(changes));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(members.updateReviewedMember).not.toHaveBeenCalled();
});

it('maps the compare-and-set conflict to stale and never retries it', async () => {
  const proposal = await create();
  members.updateReviewedMember.mockRejectedValue(new ConflictError('The member changed and can no longer be updated'));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE', statusCode: 409 });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(members.updateReviewedMember).toHaveBeenCalledTimes(1);
});

it.each([
  ['an unexpected failure', () => { members.updateReviewedMember.mockRejectedValue(new Error('PRIVATE')); }],
  ['a different member', () => { members.updateReviewedMember.mockResolvedValue(updated(undefined, { member_id: OTHER_ID })); }],
  ['different changes', () => { members.updateReviewedMember.mockResolvedValue(updated({ display_name: 'Other' })); }],
  ['extra changes', () => { members.updateReviewedMember.mockResolvedValue(updated({ display_name: 'Chika O', admin_notes: 'x' })); }],
  ['a malformed result', () => { members.updateReviewedMember.mockResolvedValue({ member_id: MEMBER_ID }); }],
])('keeps %s uncertain and blocks a second mutation', async (_label, script) => {
  const proposal = await create();
  script();
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(members.updateReviewedMember).toHaveBeenCalledTimes(1);
});

describe('stored proposal integrity', () => {
  it.each([
    ['altered changes', (p) => ({ ...p, after: { ...p.after, changes: { display_name: 'Tampered' } } })],
    ['altered parameters', (p) => ({ ...p, parameters: { ...p.parameters, display_name: 'Tampered' } })],
    ['another member', (p) => ({ ...p, parameters: { ...p.parameters, member_id: OTHER_ID } })],
    ['a smuggled role', (p) => ({ ...p, parameters: { ...p.parameters, role: 'admin' } })],
    ['a smuggled role change', (p) => ({ ...p, after: { ...p.after, changes: { ...p.after.changes, role: 'admin' } } })],
  ])('rejects %s', async (_label, tamper) => {
    expect(proposalSchema.safeParse(tamper(await create())).success).toBe(false);
  });
});
