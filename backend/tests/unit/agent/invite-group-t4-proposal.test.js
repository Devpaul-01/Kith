jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/invite.service', () => ({ getInviteRevocationContext: jest.fn(), revokeReviewedInvite: jest.fn() }));
jest.mock('../../../src/services/group.service', () => ({ getGroupContext: jest.fn(), deleteReviewedGroup: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const inviteService = require('../../../src/services/invite.service');
const groupService = require('../../../src/services/group.service');
const audit = require('../../../src/services/audit.service');
const inviteDomain = require('../../../src/agent/services/invite-proposal.service');
const groupDomain = require('../../../src/agent/services/group-deletion-proposal.service');
const { createProposal, decideProposal, confirmProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, REVOKE_INVITE_SUMMARY, DELETE_GROUP_SUMMARY } = require('../../../src/agent/validators/proposal.validator');
const { context: memberContext } = require('../../helpers/agent-proposal');
const {
  INVITE_ID, GROUP_ID, OTHER_ID, NEW_AT, adminContext, adminMember, groupContext, groupRow, inviteContext, inviteRow,
  invitePlan, groupDeletionPlan,
} = require('../../helpers/agent-invite-group-t4');

const actor = adminContext();
const SPECS = [
  { tool: 'revoke_invite', domain: inviteDomain, definition: inviteDomain.revokeInviteDefinition, summary: REVOKE_INVITE_SUMMARY,
    read: inviteService.getInviteRevocationContext, apply: inviteService.revokeReviewedInvite, ctx: () => inviteContext(),
    parameters: { invite_id: INVITE_ID }, plan: () => invitePlan(), staleCtx: () => inviteContext({ status: 'expired' }),
    select: (d) => d.selectInviteRevocation({ context: actor, inviteId: INVITE_ID }), statusTarget: { invite_id: INVITE_ID },
    applyOk: () => ({ invite: inviteRow() }),
    applyBad: [['another invite', () => ({ invite: inviteRow({ id: OTHER_ID }) })], ['another workspace', () => ({ invite: inviteRow({ workspace_id: OTHER_ID }) })],
      ['another creator', () => ({ invite: inviteRow({ created_by: GROUP_ID }) })]],
    contractBad: [['another invite in parameters', { parameters: { invite_id: OTHER_ID } }], ['a used source', { before: inviteContext({ status: 'used' }) }],
      ['an after for another invite', { after: invitePlan({ invite_id: OTHER_ID }) }], ['an after that does not revoke', { after: invitePlan({ revoked: false }) }]],
    badArgs: [{ force: true }, { invite_id: OTHER_ID }, { token: 'x' }] },
  { tool: 'delete_group', domain: groupDomain, definition: groupDomain.deleteGroupDefinition, summary: DELETE_GROUP_SUMMARY,
    read: groupService.getGroupContext, apply: groupService.deleteReviewedGroup, ctx: () => groupContext(),
    parameters: { group_id: GROUP_ID }, plan: () => groupDeletionPlan(), staleCtx: () => groupContext({ member_count: 9 }),
    select: (d) => d.selectGroupDeletion({ context: actor, groupId: GROUP_ID }), statusTarget: { group_id: GROUP_ID },
    applyOk: () => ({ group: groupRow() }),
    applyBad: [['another group', () => ({ group: groupRow({ id: OTHER_ID }) })], ['another workspace', () => ({ group: groupRow({ workspace_id: OTHER_ID }) })],
      ['another name', () => ({ group: groupRow({ name: 'Wrong' }) })]],
    contractBad: [['another group in parameters', { parameters: { group_id: OTHER_ID } }], ['an after with another count', { after: groupDeletionPlan({ memberships_at_review: 1 }) }],
      ['an after that does not delete', { after: groupDeletionPlan({ deleted: false }) }]],
    badArgs: [{ force: true }, { group_id: OTHER_ID }, { keep_members: true }] },
];

let redis;
const create = (spec, overrides = {}) => createProposal({ context: actor, tool: spec.tool, selection: spec.ctx(), args: {},
  turnId: randomUUID(), redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });
const confirm = (proposal, challenge) => confirmProposal({ context: actor, proposalId: proposal.id,
  data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis });
const status = (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  for (const fn of [...Object.values(inviteService), ...Object.values(groupService)]) fn.mockReset();
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

describe.each(SPECS)('$tool', (spec) => {
  beforeEach(() => {
    spec.read.mockResolvedValue(spec.ctx());
    spec.apply.mockImplementation(async () => spec.applyOk());
  });

  it('registers an admin-only Tier 4 tool with no provider-visible parameters and no immediate executor', async () => {
    expect(spec.definition).toMatchObject({ name: spec.tool, tier: 4, minRole: 'admin' });
    const { name, description, parameterSchema } = spec.definition;
    const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
    expect(tool.function.parameters.properties ?? {}).toEqual({});
    await expect(executeReadTool({ name: spec.tool, args: {}, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('denies a non-admin or invalid context before any service access', async () => {
    for (const who of [memberContext(), null]) {
      await expect(spec.select({ ...spec.domain, selectInviteRevocation: (a) => spec.domain.selectInviteRevocation?.({ ...a, context: who }),
        selectGroupDeletion: (a) => spec.domain.selectGroupDeletion?.({ ...a, context: who }) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(spec.read).not.toHaveBeenCalled();
  });

  it('shows a complete Tier 4 card and changes nothing', async () => {
    const proposal = await create(spec);
    expect(proposal).toEqual({ id: expect.any(String), tool: spec.tool, tier: 4, summary: spec.summary, parameters: spec.parameters,
      before: spec.ctx(), after: spec.plan(), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expect.any(String) });
    expect(spec.apply).not.toHaveBeenCalled();
    expect(JSON.stringify(proposal)).not.toMatch(/token|invite_url/);
  });

  it('needs approval then a separate typed confirmation and executes exactly once', async () => {
    const proposal = await create(spec);
    const challenge = await approve(proposal);
    expect(challenge.status).toBe('awaiting_confirmation');
    expect(spec.apply).not.toHaveBeenCalled();
    const outcomes = await Promise.allSettled([confirm(proposal, challenge), confirm(proposal, challenge)]);
    const executed = outcomes.find((o) => o.status === 'fulfilled').value;
    expect(executed).toEqual({ proposal_id: proposal.id, status: 'executed', result: spec.plan() });
    expect(spec.apply).toHaveBeenCalledTimes(1);
    const receipt = await status(proposal);
    expect(receipt).toMatchObject({ status: 'executed', ...spec.statusTarget, result: spec.plan() });
    const receipts = await getProposalReceipts({ context: actor, proposals: [proposal], redisFactory: () => redis });
    expect(receipts[0]).toMatchObject({ tool: spec.tool, ...spec.statusTarget });
    expect(JSON.stringify([executed, receipt, receipts])).not.toMatch(/token|invite_url/);
  });

  it.each([['a changed selection', 'changed'], ['a missing selection', 'missing']])('makes %s final before the typed confirmation', async (_label, kind) => {
    const proposal = await create(spec);
    const challenge = await approve(proposal);
    if (kind === 'changed') spec.read.mockResolvedValueOnce(spec.staleCtx());
    else spec.read.mockRejectedValueOnce(new NotFoundError('gone'));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('never reports an unverified result', async () => {
    for (const [label, build] of spec.applyBad) {
      const proposal = await create(spec);
      const challenge = await approve(proposal);
      spec.apply.mockImplementationOnce(async () => build());
      await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
      const receipt = await status(proposal);
      expect([label, receipt.status]).toEqual([label, 'indeterminate']);
      expect(receipt).not.toHaveProperty('result');
    }
  });

  it('reports a service conflict as stale, failed and never replayed', async () => {
    const proposal = await create(spec);
    const challenge = await approve(proposal);
    spec.apply.mockRejectedValueOnce(new ConflictError('changed since review'));
    await expect(confirm(proposal, challenge)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    await expect(confirm(proposal, challenge)).rejects.toBeDefined();
    expect(spec.apply).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 2])('rejects any model argument before a card exists (%i)', async (index) => {
    await expect(create(spec, { args: spec.badArgs[index] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    expect(spec.apply).not.toHaveBeenCalled();
  });

  it('rejects reviews outside the authenticated admin', async () => {
    for (const changes of [{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }]) {
      await expect(create(spec, { selection: { ...spec.ctx(), ...changes } })).rejects.toBeDefined();
    }
    expect(spec.apply).not.toHaveBeenCalled();
  });

  describe('contract', () => {
    const card = (overrides = {}) => ({ id: randomUUID(), tool: spec.tool, tier: 4, summary: spec.summary, parameters: spec.parameters,
      before: spec.ctx(), after: spec.plan(), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
      expires_at: '2026-11-30T13:00:00.000Z', ...overrides });
    it('accepts the consistent card', () => expect(proposalSchema.safeParse(card()).success).toBe(true));
    it('rejects inconsistent cards', () => {
      for (const [label, overrides] of [...spec.contractBad, ['a Tier 3 card', { tier: 3 }], ['no secondary confirmation', { secondary_confirmation: undefined }],
        ['a different summary', { summary: 'Remove it.' }]]) {
        expect([label, proposalSchema.safeParse(card(overrides)).success]).toEqual([label, false]);
      }
    });
  });
});

it('keeps the revocation card from ever carrying an invite token or link', async () => {
  inviteService.getInviteRevocationContext.mockResolvedValue(inviteContext());
  const proposal = await create(SPECS[0]);
  expect(Object.keys(proposal.before)).not.toContain('token');
  expect(JSON.stringify(proposal)).not.toMatch(/token|invite_url/);
});
