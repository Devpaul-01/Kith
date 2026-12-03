jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/group.service', () => ({
  getGroupCreationContext: jest.fn(), createReviewedGroup: jest.fn(), getGroupContext: jest.fn(),
  updateReviewedGroup: jest.fn(), getGroupMembersContext: jest.fn(), addReviewedGroupMembers: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError, ConflictError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const groups = require('../../../src/services/group.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/group-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const {
  proposalSchema, CREATE_GROUP_SUMMARY, UPDATE_GROUP_SUMMARY, ADD_GROUP_MEMBERS_SUMMARY,
} = require('../../../src/agent/validators/proposal.validator');
const { context: memberContext, member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  GROUP_ID, M1, M2, M3, NEW_AT, adminContext, adminMember, creationContext, groupContext, membersContext,
  creationParameters, creationPlan, creationResult, updateParameters, updatePlan, updateResult,
  membersParameters, membersPlan, membersResult,
} = require('../../helpers/agent-group');

let redis;
const actor = adminContext();
const create = (tool, selection, args = {}, overrides = {}) => createProposal({ context: actor, tool, selection, args,
  turnId: randomUUID(), redisFactory: () => redis, ...overrides });
const approve = (proposal, overrides = {}) => decideProposal({ context: actor, proposalId: proposal.id, data: {},
  decision: 'approve', redisFactory: () => redis, ...overrides });
const status = (proposal) => getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
  for (const fn of Object.values(groups)) fn.mockReset();
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers three admin-only Tier 3 tools and exposes only name/description (or nothing) to the provider', async () => {
  expect(domain.definitions.map((d) => [d.name, d.tier, d.minRole])).toEqual([
    ['create_group', 3, 'admin'], ['update_group', 3, 'admin'], ['add_group_members', 3, 'admin']]);
  const tools = serializeToolDefinitions(domain.definitions.map(({ name, description, parameterSchema }) => ({ name, description, parameterSchema })));
  const props = Object.fromEntries(tools.map((tool) => [tool.function.name, Object.keys(tool.function.parameters.properties ?? {}).sort()]));
  expect(props).toEqual({ create_group: ['description', 'name'], update_group: ['description', 'name'], add_group_members: [] });
  for (const name of ['create_group', 'update_group', 'add_group_members']) {
    await expect(executeReadTool({ name, args: {}, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  expect(groups.createReviewedGroup).not.toHaveBeenCalled();
});

it.each([memberContext(), null])('denies a non-admin or invalid context before any service access', async (who) => {
  await expect(domain.selectGroup({ context: who, groupId: GROUP_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(domain.selectGroupCreation({ context: who, memberIds: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(domain.selectGroupMembers({ context: who, groupId: GROUP_ID, memberIds: [M1] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(groups.getGroupContext).not.toHaveBeenCalled();
  expect(groups.getGroupCreationContext).not.toHaveBeenCalled();
});

describe('create_group', () => {
  beforeEach(() => {
    groups.getGroupCreationContext.mockResolvedValue(creationContext());
    groups.createReviewedGroup.mockImplementation(async ({ groupId, name, description }) => ({
      group: { id: groupId, workspace_id: actor.workspace.id, name, description, created_by: actor.member.id, created_at: NEW_AT, updated_at: NEW_AT },
      member_ids: [M1, M2], idempotent: false }));
  });
  const args = (overrides = {}) => ({ name: 'Cousins', description: 'Cousins in Lagos', ...overrides });

  it('freezes the exact members after fresh verification and normalizes IDs', async () => {
    const selected = await domain.selectGroupCreation({ context: actor, memberIds: [M1.toUpperCase(), M2.toUpperCase()] });
    expect(selected).toEqual(creationContext());
    expect(Object.isFrozen(selected)).toBe(true);
    expect(groups.getGroupCreationContext).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, callerId: actor.member.id,
      userId: actor.userId, memberIds: [M1, M2] });
  });

  it('shows the exact members on a bounded Tier 3 card and creates nothing', async () => {
    const proposal = await create('create_group', creationContext(), args());
    expect(proposal).toEqual({ id: expect.any(String), tool: 'create_group', tier: 3, summary: CREATE_GROUP_SUMMARY,
      parameters: creationParameters(), before: creationContext(), after: creationPlan(), expires_at: expect.any(String) });
    expect(proposal).not.toHaveProperty('secondary_confirmation');
    expect(groups.createReviewedGroup).not.toHaveBeenCalled();
  });

  it('allows an empty group and a description-less group (stored as null)', async () => {
    groups.getGroupCreationContext.mockResolvedValue(creationContext([]));
    const proposal = await create('create_group', creationContext([]), { name: ' Friends ' });
    expect(proposal.parameters).toEqual({ name: 'Friends', description: null, member_ids: [] });
    expect(proposal.after.initial_member_count).toBe(0);
  });

  it('executes once on approval using the proposal ID as the group ID', async () => {
    const proposal = await create('create_group', creationContext(), args());
    const first = await approve(proposal);
    expect(await approve(proposal)).toEqual(first);
    expect(first).toMatchObject({ status: 'executed', result: creationResult(proposal.id) });
    expect(groups.createReviewedGroup).toHaveBeenCalledTimes(1);
    expect(groups.createReviewedGroup).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: actor.workspace.id, groupId: proposal.id, actorMemberId: actor.member.id, name: 'Cousins',
      description: 'Cousins in Lagos', reviewedCreation: { userId: actor.userId, expected: proposal.before } }));
    expect(await status(proposal)).toMatchObject({ status: 'executed', group_id: proposal.id, result: creationResult(proposal.id) });
    const receipts = await getProposalReceipts({ context: actor, proposals: [proposal], redisFactory: () => redis });
    expect(receipts[0]).toMatchObject({ tool: 'create_group', group_id: proposal.id, status: 'executed' });
  });

  it.each([
    ['member IDs', args({ member_ids: [M3] })], ['a workspace', args({ workspace_id: OTHER_ID })], ['created_by', args({ created_by: OTHER_ID })],
    ['an empty name', args({ name: '  ' })], ['a long name', args({ name: 'x'.repeat(81) })],
    ['a long description', args({ description: 'x'.repeat(301) })], ['no name', {}],
  ])('rejects %s before any lookup or card', async (_label, badArgs) => {
    await expect(create('create_group', creationContext(), badArgs)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(groups.createReviewedGroup).not.toHaveBeenCalled();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  });

  it.each([
    [{ members: [] }], [{ actor_member_id: OTHER_ID }], [{ workspace_id: OTHER_ID }], [{ member_role: 'member' }],
  ])('rejects a review outside the authenticated admin: %j', async (changes) => {
    await expect(create('create_group', { ...creationContext(), ...changes }, args())).rejects.toBeDefined();
    expect(groups.createReviewedGroup).not.toHaveBeenCalled();
  });

  it.each([
    ['a member deactivated since review', () => groups.getGroupCreationContext.mockResolvedValueOnce({
      ...creationContext(), members: [creationContext().members[0], { ...creationContext().members[1], is_active: false }] })],
    ['a member removed from the workspace', () => groups.getGroupCreationContext.mockRejectedValueOnce(
      new BusinessRuleError('One or more selected members are not valid members of this workspace'))],
  ])('makes %s final before creation', async (_label, change) => {
    const proposal = await create('create_group', creationContext(), args());
    change();
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(groups.createReviewedGroup).not.toHaveBeenCalled();
  });

  it.each([
    ['another group ID', (id) => ({ group: { id: randomUUID(), workspace_id: actor.workspace.id, name: 'Cousins', description: 'Cousins in Lagos', created_by: actor.member.id, created_at: NEW_AT }, member_ids: [M1, M2] })],
    ['another name', (id) => ({ group: { id, workspace_id: actor.workspace.id, name: 'Other', description: 'Cousins in Lagos', created_by: actor.member.id, created_at: NEW_AT }, member_ids: [M1, M2] })],
    ['another workspace', (id) => ({ group: { id, workspace_id: OTHER_ID, name: 'Cousins', description: 'Cousins in Lagos', created_by: actor.member.id, created_at: NEW_AT }, member_ids: [M1, M2] })],
    ['other members', (id) => ({ group: { id, workspace_id: actor.workspace.id, name: 'Cousins', description: 'Cousins in Lagos', created_by: actor.member.id, created_at: NEW_AT }, member_ids: [M1, M3] })],
  ])('never reports a creation result with %s', async (_label, build) => {
    const proposal = await create('create_group', creationContext(), args());
    groups.createReviewedGroup.mockImplementationOnce(async () => build(proposal.id));
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(groups.createReviewedGroup).toHaveBeenCalledTimes(1);
    const receipt = await status(proposal);
    expect(receipt.status).toBe('indeterminate');
    expect(receipt).not.toHaveProperty('result');
  });

  it('reports a service conflict as stale, failed and never replayed', async () => {
    const proposal = await create('create_group', creationContext(), args());
    groups.createReviewedGroup.mockRejectedValueOnce(new ConflictError('The selected members changed since review'));
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    await expect(approve(proposal)).rejects.toBeDefined();
    expect(groups.createReviewedGroup).toHaveBeenCalledTimes(1);
  });
});

describe('update_group', () => {
  beforeEach(() => {
    groups.getGroupContext.mockResolvedValue(groupContext());
    groups.updateReviewedGroup.mockImplementation(async ({ changes }) => ({ group: { id: GROUP_ID, workspace_id: actor.workspace.id,
      name: changes.name ?? 'Elders', description: changes.description !== undefined ? changes.description : 'Senior family members',
      created_by: actor.member.id, created_at: NEW_AT, updated_at: NEW_AT } }));
  });

  it('shows current and new values and updates only after approval', async () => {
    const proposal = await create('update_group', groupContext(), { name: 'Elders Council' });
    expect(proposal).toEqual({ id: expect.any(String), tool: 'update_group', tier: 3, summary: UPDATE_GROUP_SUMMARY,
      parameters: updateParameters(), before: groupContext(), after: updatePlan(), expires_at: expect.any(String) });
    expect(groups.updateReviewedGroup).not.toHaveBeenCalled();
    const receipt = await approve(proposal);
    expect(receipt).toMatchObject({ status: 'executed', result: updateResult() });
    expect(groups.updateReviewedGroup).toHaveBeenCalledTimes(1);
    expect(groups.updateReviewedGroup).toHaveBeenCalledWith(expect.objectContaining({
      groupId: GROUP_ID, changes: { name: 'Elders Council' }, reviewedUpdate: { userId: actor.userId, expected: proposal.before } }));
  });

  it('clears a description and treats empty text as clearing', async () => {
    const proposal = await create('update_group', groupContext(), { description: '' });
    expect(proposal.parameters).toEqual({ group_id: GROUP_ID, description: null });
    expect(proposal.after).toEqual({ group_id: GROUP_ID, changed_fields: ['description'], after: { name: 'Elders', description: null } });
  });

  it.each([
    ['no fields', {}], ['unchanged name', { name: 'Elders' }], ['unchanged description', { description: 'Senior family members' }],
    ['group_id', { name: 'X', group_id: OTHER_ID }], ['an empty name', { name: ' ' }], ['a long name', { name: 'x'.repeat(81) }],
  ])('rejects %s before a card exists', async (_label, args) => {
    await expect(create('update_group', groupContext(), args)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    expect(groups.updateReviewedGroup).not.toHaveBeenCalled();
  });

  it.each([
    ['renamed meanwhile', () => groups.getGroupContext.mockResolvedValueOnce(groupContext({ name: 'Other', updated_at: NEW_AT }))],
    ['member count changed', () => groups.getGroupContext.mockResolvedValueOnce(groupContext({ member_count: 9 }))],
    ['group removed', () => groups.getGroupContext.mockRejectedValueOnce(new (require('../../../src/utils/errors').NotFoundError)('Group not found'))],
  ])('makes a group %s final before the update', async (_label, change) => {
    const proposal = await create('update_group', groupContext(), { name: 'Elders Council' });
    change();
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect(groups.updateReviewedGroup).not.toHaveBeenCalled();
  });

  it.each([
    ['a different name stored', { name: 'Wrong' }], ['another workspace', { workspace_id: OTHER_ID }],
    ['a different group', { id: OTHER_ID }],
  ])('never reports an update with %s', async (_label, changes) => {
    const proposal = await create('update_group', groupContext(), { name: 'Elders Council' });
    groups.updateReviewedGroup.mockImplementationOnce(async () => ({ group: { id: GROUP_ID, workspace_id: actor.workspace.id,
      name: 'Elders Council', description: 'Senior family members', created_by: actor.member.id, created_at: NEW_AT, updated_at: NEW_AT, ...changes } }));
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect((await status(proposal)).status).toBe('indeterminate');
  });
});

describe('add_group_members', () => {
  const ids = [M1, M2];
  beforeEach(() => {
    groups.getGroupMembersContext.mockResolvedValue(membersContext({ already: [M2] }));
    groups.addReviewedGroupMembers.mockResolvedValue(membersResult({ added: 1 }));
  });

  it('lists each member with their already-in-group state and adds only after approval', async () => {
    const proposal = await create('add_group_members', membersContext({ already: [M2] }));
    expect(proposal).toEqual({ id: expect.any(String), tool: 'add_group_members', tier: 3, summary: ADD_GROUP_MEMBERS_SUMMARY,
      parameters: membersParameters(), before: membersContext({ already: [M2] }), after: membersPlan({ already: 1 }),
      expires_at: expect.any(String) });
    expect(groups.addReviewedGroupMembers).not.toHaveBeenCalled();
    const receipt = await approve(proposal);
    expect(receipt).toMatchObject({ status: 'executed', result: membersResult({ added: 1 }) });
    expect(groups.addReviewedGroupMembers).toHaveBeenCalledTimes(1);
    expect(groups.addReviewedGroupMembers).toHaveBeenCalledWith(expect.objectContaining({
      groupId: GROUP_ID, reviewedAddition: { userId: actor.userId, expected: proposal.before } }));
  });

  it('refuses a selection where every member is already in the group, and model arguments', async () => {
    groups.getGroupMembersContext.mockResolvedValue(membersContext({ already: ids }));
    await expect(create('add_group_members', membersContext({ already: ids }))).rejects.toBeDefined();
    groups.getGroupMembersContext.mockResolvedValue(membersContext());
    await expect(create('add_group_members', membersContext(), { member_ids: [M3] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    expect(groups.addReviewedGroupMembers).not.toHaveBeenCalled();
  });

  it('accepts a result where a concurrent writer changed the added/already split, not the set', async () => {
    const proposal = await create('add_group_members', membersContext({ already: [M2] }));
    groups.addReviewedGroupMembers.mockResolvedValueOnce(membersResult({ added: 0 }));
    expect(await approve(proposal)).toMatchObject({ status: 'executed', result: membersResult({ added: 0 }) });
  });

  it.each([
    ['another group', membersResult({ added: 1 }).member_ids && { ...membersResult({ added: 1 }), group_id: OTHER_ID }],
    ['another member set', { ...membersResult({ added: 1 }), member_ids: [M1, M3] }],
    ['a miscounted total', { ...membersResult({ added: 1 }), added_count: 2 }],
  ])('never reports a result with %s', async (_label, result) => {
    const proposal = await create('add_group_members', membersContext({ already: [M2] }));
    groups.addReviewedGroupMembers.mockResolvedValueOnce(result);
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(groups.addReviewedGroupMembers).toHaveBeenCalledTimes(1);
  });

  it('makes a member removed from the workspace final before the addition', async () => {
    const proposal = await create('add_group_members', membersContext({ already: [M2] }));
    groups.getGroupMembersContext.mockRejectedValueOnce(new BusinessRuleError('One or more selected members are not valid'));
    await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect(groups.addReviewedGroupMembers).not.toHaveBeenCalled();
  });
});

describe('group proposal contract', () => {
  const card = (tool, extra) => ({ id: randomUUID(), expires_at: '2026-11-30T13:00:00.000Z', tool, tier: 3, ...extra });
  const creation = (overrides = {}) => card('create_group', { summary: CREATE_GROUP_SUMMARY, parameters: creationParameters(),
    before: creationContext(), after: creationPlan(), ...overrides });
  const update = (overrides = {}) => card('update_group', { summary: UPDATE_GROUP_SUMMARY, parameters: updateParameters(),
    before: groupContext(), after: updatePlan(), ...overrides });
  const addition = (overrides = {}) => card('add_group_members', { summary: ADD_GROUP_MEMBERS_SUMMARY, parameters: membersParameters(),
    before: membersContext({ already: [M2] }), after: membersPlan({ already: 1 }), ...overrides });
  it('accepts consistent cards', () => {
    for (const proposal of [creation(), update(), addition()]) expect(proposalSchema.safeParse(proposal).success).toBe(true);
  });
  it.each([
    ['creation with extra members', creation({ parameters: creationParameters([M1, M2, M3]) })],
    ['creation with a miscounted plan', creation({ after: creationPlan([M1, M2], { initial_member_count: 5 }) })],
    ['creation with another creator', creation({ after: creationPlan([M1, M2], { created_by: OTHER_ID }) })],
    ['update for another group', update({ parameters: updateParameters({ group_id: OTHER_ID }) })],
    ['update with no change', update({ parameters: { group_id: GROUP_ID, name: 'Elders' }, after: updatePlan({ after: { name: 'Elders', description: 'Senior family members' } }) })],
    ['update with a plan that changes more', update({ after: updatePlan({ after: { name: 'Elders Council', description: null } }) })],
    ['addition with every member already present', addition({ before: membersContext({ already: [M1, M2] }), after: membersPlan({ already: 2 }) })],
    ['addition with a miscounted plan', addition({ after: membersPlan({ already: 0 }) })],
    ['addition with other members', addition({ parameters: membersParameters([M1, M3]) })],
    ['addition with a duplicated member', addition({ before: membersContext({ ids: [M1, M1] }), parameters: membersParameters([M1, M1]), after: membersPlan({ ids: [M1, M1] }) })],
    ['a Tier 4 card with secondary confirmation', creation({ tier: 4, secondary_confirmation: { method: 'typed', phrase: 'confirm' } })],
    ['a different summary', creation({ summary: 'Make a group.' })],
  ])('rejects %s', (_label, proposal) => expect(proposalSchema.safeParse(proposal).success).toBe(false));
});
