jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/invite.service', () => ({ getInviteCreationContext: jest.fn(), createReviewedInvite: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const invites = require('../../../src/services/invite.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/invite-creation-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, CREATE_INVITE_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { context: memberContext } = require('../../helpers/agent-proposal');
const { adminContext, adminMember, createdInviteRow, inviteCreationContext, inviteCreationPlan } = require('../../helpers/agent-invite-group-t4');

const actor = adminContext();
const SECRET = 'SECRET_INVITE_TOKEN_abc123';
const URL_ = `https://app.kith.test/invite/${SECRET}`;
let redis;
const create = (overrides = {}) => createProposal({ context: actor, tool: 'create_invite', selection: inviteCreationContext(), args: {},
  turnId: randomUUID(), redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });
const status = (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });
const everyRedisValue = async () => {
  const out = [];
  for (const key of await redis.keys('*')) { out.push(key, JSON.stringify(await redis.get(key).catch(() => null)), JSON.stringify(await redis.hgetall(key).catch(() => null))); }
  return out.join('\n');
};

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  invites.getInviteCreationContext.mockReset().mockResolvedValue(inviteCreationContext());
  invites.createReviewedInvite.mockReset().mockImplementation(async ({ inviteId }) => ({
    invite: createdInviteRow({ id: inviteId }), idempotent: false, token: SECRET, invite_url: URL_ }));
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin-only Tier 3 tool with no model parameters and no immediate executor', async () => {
  expect(domain.createInviteDefinition).toMatchObject({ name: 'create_invite', tier: 3, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.createInviteDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(tool.function.parameters.properties ?? {}).toEqual({});
  expect(description).toMatch(/never see, receive or can repeat the link/);
  await expect(executeReadTool({ name: 'create_invite', args: {}, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(invites.createReviewedInvite).not.toHaveBeenCalled();
});

it.each([memberContext(), null])('denies a non-admin or invalid context before any service access', async (who) => {
  await expect(domain.selectInviteCreation({ context: who })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(invites.getInviteCreationContext).not.toHaveBeenCalled();
});

it.each([{ expires_in_days: 30 }, { validity_days: 30 }, { token: 'x' }, { invite_id: 'x' }])('rejects model arguments before a card exists: %j', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
});

it('shows a Tier 3 card that says the link is shown once, and creates nothing', async () => {
  const proposal = await create();
  expect(proposal).toEqual({ id: expect.any(String), tool: 'create_invite', tier: 3, summary: CREATE_INVITE_SUMMARY, parameters: {},
    before: inviteCreationContext(), after: inviteCreationPlan(), expires_at: expect.any(String) });
  expect(proposal).not.toHaveProperty('secondary_confirmation');
  expect(invites.createReviewedInvite).not.toHaveBeenCalled();
});

it('returns the link ONLY in the first approval response and nowhere durable', async () => {
  const proposal = await create();
  const first = await approve(proposal);
  expect(first).toMatchObject({ proposal_id: proposal.id, status: 'executed', one_time: { invite_url: URL_, shown_once: true } });
  expect(first.result).toEqual({ ...inviteCreationPlan(), invite_id: proposal.id, expires_at: expect.any(String) });
  expect(JSON.stringify(first.result)).not.toContain(SECRET);
  expect(invites.createReviewedInvite).toHaveBeenCalledTimes(1);
  expect(invites.createReviewedInvite).toHaveBeenCalledWith(expect.objectContaining({ inviteId: proposal.id, actorMemberId: actor.member.id,
    reviewedCreation: { userId: actor.userId, expected: proposal.before } }));

  // Nothing durable or re-readable carries it.
  const dump = await everyRedisValue();
  expect(dump).toContain(proposal.id); // the scan really reads the stored record
  expect(dump).toContain('executed');
  expect(dump).not.toContain(SECRET);
  const repeat = await approve(proposal);
  const receipt = await status(proposal);
  const receipts = await getProposalReceipts({ context: actor, proposals: [proposal], redisFactory: () => redis });
  for (const view of [repeat, receipt, receipts]) expect(JSON.stringify(view)).not.toContain(SECRET);
  expect(repeat).not.toHaveProperty('one_time');
  expect(repeat.result).toEqual(first.result);
  expect(receipt).toMatchObject({ status: 'executed', invite_id: proposal.id });
  expect(JSON.stringify([proposal, audit.log.mock.calls])).not.toContain(SECRET);
  expect(invites.createReviewedInvite).toHaveBeenCalledTimes(1);
});

it('never exposes a link when the service replayed an existing invite', async () => {
  const proposal = await create();
  invites.createReviewedInvite.mockImplementationOnce(async ({ inviteId }) => ({ invite: createdInviteRow({ id: inviteId }), idempotent: true }));
  const reply = await approve(proposal);
  expect(reply.status).toBe('executed');
  expect(reply).not.toHaveProperty('one_time');
});

it('makes a changed admin final before creating, and reports conflicts as stale and never replayed', async () => {
  const proposal = await create();
  invites.getInviteCreationContext.mockResolvedValueOnce(inviteCreationContext({ validity_days: 7, actor_member_id: randomUUID() }));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(invites.createReviewedInvite).not.toHaveBeenCalled();
  const second = await create();
  invites.createReviewedInvite.mockRejectedValueOnce(new ConflictError('The invite request changed since review'));
  await expect(approve(second)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  await expect(approve(second)).rejects.toBeDefined();
  expect(invites.createReviewedInvite).toHaveBeenCalledTimes(1);
});

it.each([
  ['another invite', (id) => ({ invite: createdInviteRow({ id: randomUUID() }), idempotent: false, invite_url: URL_ })],
  ['another workspace', (id) => ({ invite: createdInviteRow({ id, workspace_id: randomUUID() }), idempotent: false, invite_url: URL_ })],
])('never reports or reveals a link for %s', async (_label, build) => {
  const proposal = await create();
  invites.createReviewedInvite.mockImplementationOnce(async () => build(proposal.id));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  expect(await everyRedisValue()).not.toContain(SECRET);
  expect((await status(proposal)).status).toBe('indeterminate');
});

describe('contract', () => {
  const card = (overrides = {}) => ({ id: randomUUID(), tool: 'create_invite', tier: 3, summary: CREATE_INVITE_SUMMARY, parameters: {},
    before: inviteCreationContext(), after: inviteCreationPlan(), expires_at: '2026-11-30T13:00:00.000Z', ...overrides });
  it('accepts the consistent card', () => expect(proposalSchema.safeParse(card()).success).toBe(true));
  it.each([
    ['a 30-day plan', { after: inviteCreationPlan({ expires_in_days: 30 }) }], ['a plan that does not promise one-time display', { after: inviteCreationPlan({ link_shown_once: false }) }],
    ['a plan for another admin', { after: inviteCreationPlan({ created_by: randomUUID() }) }], ['parameters', { parameters: { token: 'x' } }],
    ['a Tier 4 card', { tier: 4 }], ['a different summary', { summary: 'Create an invite.' }],
  ])('rejects %s', (_label, overrides) => expect(proposalSchema.safeParse(card(overrides)).success).toBe(false));
});
