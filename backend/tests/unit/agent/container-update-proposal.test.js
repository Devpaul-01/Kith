jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/container.service', () => ({ getContainerUpdateContext: jest.fn(), updateReviewedContainer: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { ConflictError, NotFoundError, BusinessRuleError, ForbiddenError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const containers = require('../../../src/services/container.service');
const audit = require('../../../src/services/audit.service');
const domain = require('../../../src/agent/services/container-update-proposal.service');
const { createProposal, decideProposal, getProposalStatus } = require('../../../src/agent/services/proposal.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');
const { proposalSchema, proposalStatusSchema } = require('../../../src/agent/validators/proposal.validator');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const { SESSION_ID } = require('../../helpers/agent-dispute-raise');

const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const asAdmin = (base = context()) => ({ ...base, member: { ...base.member, role: 'admin' } });
const actor = asAdmin();
const selection = (changes = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  workspace_base_currency: 'GBP',
  container: { container_id: CONTAINER_ID, name: 'Wedding', subtitle: null, description: null, container_type: 'event',
    status: 'active', event_date: null, event_type: null, event_type_category: 'other', recurrence_start: null,
    recurrence_end: null, carry_forward_unpaid: false, budget_target: null, budget_currency: null, public_show_names: true,
    enable_money: false, enable_tasks: false, updated_at: UPDATED_AT, ...changes.container },
  ...Object.fromEntries(Object.entries(changes).filter(([key]) => key !== 'container')) });
const pool = (container = {}) => selection({ container: { container_type: 'recurring', recurrence_start: '2026-12-01', ...container } });
const updated = (changes = { name: 'Big wedding' }, extra = {}) => ({ container_id: CONTAINER_ID, changes,
  updated_at: '2026-11-26T11:00:00.000000+00:00', ...extra });

let redis;
const create = (overrides = {}) => createProposal({ context: actor, tool: 'update_container', selection: selection(),
  args: { name: 'Big wedding' }, turnId: SESSION_ID, redisFactory: () => redis, ...overrides });
const approve = (proposal) => decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });

beforeEach(() => {
  redis = new Redis();
  members.getActiveMembership.mockReset().mockResolvedValue({ ...member(), role: 'admin' });
  containers.getContainerUpdateContext.mockReset().mockResolvedValue(selection());
  containers.updateReviewedContainer.mockReset().mockResolvedValue(updated());
  audit.log.mockReset().mockResolvedValue();
});
afterEach(async () => { await redis.flushall(); await redis.quit(); });

it('registers an admin Tier 3 proposal with the narrow field allowlist and no immediate executor', async () => {
  expect(domain.updateContainerDefinition).toMatchObject({ name: 'update_container', tier: 3, minRole: 'admin' });
  const { name, description, parameterSchema } = domain.updateContainerDefinition;
  const [tool] = serializeToolDefinitions([{ name, description, parameterSchema }]);
  expect(Object.keys(tool.function.parameters.properties)).toEqual(['name', 'subtitle', 'description', 'event_date', 'event_type',
    'event_type_category', 'recurrence_end', 'carry_forward_unpaid', 'budget_target', 'public_show_names', 'enable_money', 'enable_tasks']);
  expect(tool.function.parameters).toMatchObject({ additionalProperties: false });
  await expect(executeReadTool({ name: 'update_container', args: { name: 'x1' }, context: actor })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(containers.updateReviewedContainer).not.toHaveBeenCalled();
});

it('selects a container as the authenticated admin and returns a frozen snapshot', async () => {
  const selected = await domain.selectContainerUpdate({ context: actor, containerId: CONTAINER_ID.toUpperCase() });
  expect(containers.getContainerUpdateContext).toHaveBeenCalledWith({ workspaceId: actor.workspace.id,
    containerId: CONTAINER_ID, callerId: actor.member.id, userId: actor.userId });
  expect(selected).toEqual(selection());
  expect(Object.isFrozen(selected) && Object.isFrozen(selected.container)).toBe(true);
});

it('refuses members and invalid contexts before reading anything', async () => {
  await expect(domain.selectContainerUpdate({ context: context(), containerId: CONTAINER_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(domain.selectContainerUpdate({ context: null, containerId: CONTAINER_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(containers.getContainerUpdateContext).not.toHaveBeenCalled();
});

it('creates the exact Tier 3 card with before/after and binds the reviewed version', async () => {
  const proposal = await create();
  expect(proposalSchema.parse(proposal)).toEqual(proposal);
  expect(proposal).toMatchObject({ tool: 'update_container', tier: 3, summary: 'Update the selected container.',
    parameters: { container_id: CONTAINER_ID, name: 'Big wedding' }, before: selection(),
    after: { container_id: CONTAINER_ID, changes: { name: 'Big wedding' }, updated_at: 'on_approval' } });
  expect(containers.updateReviewedContainer).not.toHaveBeenCalled();
});

it('derives the base-currency budget and keeps tracking enable-only', async () => {
  const proposal = await create({ args: { enable_money: true, budget_target: 250 } });
  expect(proposal.after.changes).toEqual({ budget_target: 250, budget_currency: 'GBP', enable_money: true });
});

it.each([
  [{}], [{ name: 'Wedding' }], [{ cover_photos: [] }], [{ budget_currency: 'USD' }], [{ enable_money: false }],
  [{ container_id: CONTAINER_ID, name: 'Big wedding' }], [{ carry_forward_unpaid: true }], [{ budget_target: 50 }],
  [{ recurrence_end: '2099-01-01' }],
])('rejects arguments %j before any proposal', async (args) => {
  await expect(create({ args })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('*')).toEqual([]);
});

it('rejects an end date in the past on a pool at draft time', async () => {
  containers.getContainerUpdateContext.mockResolvedValue(pool());
  await expect(create({ selection: pool(), args: { recurrence_end: '2020-01-01' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await redis.keys('*')).toEqual([]);
});

it('accepts a future end date on a pool', async () => {
  containers.getContainerUpdateContext.mockResolvedValue(pool());
  const proposal = await create({ selection: pool(), args: { recurrence_end: '2099-01-01' } });
  expect(proposal.after.changes).toEqual({ recurrence_end: '2099-01-01' });
});

it.each([
  [{ actor_member_id: OTHER_ID }], [{ workspace_id: OTHER_ID }], [{ member_role: 'member' }],
  [{ container: { status: 'archived' } }], [{ container: { updated_at: 'not-a-time' } }], [{ workspace_base_currency: 'XXX' }],
])('refuses a selection that is not the authenticated admin or an editable container %j', async (changes) => {
  await expect(create({ selection: selection(changes) })).rejects.toBeDefined();
  expect(await redis.keys('*')).toEqual([]);
});

it('executes after approval with the exact reviewed version and changes, and returns a receipt', async () => {
  const proposal = await create();
  const reply = await approve(proposal);
  expect(containers.updateReviewedContainer).toHaveBeenCalledTimes(1);
  expect(containers.updateReviewedContainer).toHaveBeenCalledWith({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID,
    expected: proposal.before, changes: { name: 'Big wedding' }, proposalId: proposal.id,
    actorCtx: { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null } });
  expect(reply).toMatchObject({ status: 'executed', result: updated() });
  const receipt = await getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });
  expect(proposalStatusSchema.parse(receipt)).toMatchObject({ proposal_id: proposal.id, status: 'executed',
    tool: 'update_container', container_id: CONTAINER_ID, result: updated() });
  expect(audit.log.mock.calls.every(([entry]) => entry.targetId === CONTAINER_ID && entry.targetType === 'container')).toBe(true);
});

it.each([
  ['not found', new NotFoundError('Container not found')], ['no longer active', new BusinessRuleError('Only active containers can be updated')],
  ['no longer permitted', new ForbiddenError('Only an active workspace admin can update containers')],
])('treats a container that is %s at approval as stale and writes nothing', async (_label, error) => {
  const proposal = await create();
  containers.getContainerUpdateContext.mockRejectedValue(error);
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.updateReviewedContainer).not.toHaveBeenCalled();
});

it.each([
  ['renamed', { container: { name: 'Renamed' } }], ['touched', { container: { updated_at: '2026-11-26T10:30:00.000000+00:00' } }],
  ['re-budgeted', { container: { budget_target: 5, budget_currency: 'GBP' } }], ['re-currencied', { workspace_base_currency: 'USD' }],
])('treats a container that was %s after review as stale', async (_label, changes) => {
  const proposal = await create();
  containers.getContainerUpdateContext.mockResolvedValue(selection(changes));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
  expect(containers.updateReviewedContainer).not.toHaveBeenCalled();
});

it('maps the compare-and-set conflict to stale and never retries it', async () => {
  const proposal = await create();
  containers.updateReviewedContainer.mockRejectedValue(new ConflictError('The container changed and can no longer be updated'));
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE', statusCode: 409 });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(containers.updateReviewedContainer).toHaveBeenCalledTimes(1);
});

it.each([
  ['an unexpected failure', () => { containers.updateReviewedContainer.mockRejectedValue(new Error('PRIVATE')); }],
  ['a different container', () => { containers.updateReviewedContainer.mockResolvedValue(updated(undefined, { container_id: OTHER_ID })); }],
  ['different changes', () => { containers.updateReviewedContainer.mockResolvedValue(updated({ name: 'Other' })); }],
  ['a malformed result', () => { containers.updateReviewedContainer.mockResolvedValue({ container_id: CONTAINER_ID }); }],
])('keeps %s uncertain and blocks a second mutation', async (_label, script) => {
  const proposal = await create();
  script();
  await expect(approve(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
  await expect(approve(proposal)).rejects.toBeDefined();
  expect(containers.updateReviewedContainer).toHaveBeenCalledTimes(1);
});

describe('stored proposal integrity', () => {
  const valid = async () => create();
  it.each([
    ['altered changes', (p) => ({ ...p, after: { ...p.after, changes: { name: 'Tampered' } } })],
    ['altered parameters', (p) => ({ ...p, parameters: { ...p.parameters, name: 'Tampered' } })],
    ['another container', (p) => ({ ...p, parameters: { ...p.parameters, container_id: OTHER_ID } })],
    ['a smuggled field', (p) => ({ ...p, parameters: { ...p.parameters, cover_photos: [] } })],
  ])('rejects %s', async (_label, tamper) => {
    expect(proposalSchema.safeParse(tamper(await valid())).success).toBe(false);
  });

  it('re-parses a stored pool proposal after its end date has passed', async () => {
    containers.getContainerUpdateContext.mockResolvedValue(pool());
    const proposal = await create({ selection: pool(), args: { recurrence_end: '2099-01-01' } });
    jest.useFakeTimers({ now: new Date('2100-06-01T00:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      expect(proposalSchema.safeParse(proposal).success).toBe(true);
    } finally { jest.useRealTimers(); }
  });

  it('treats a pool end date that has passed by approval time as stale', async () => {
    containers.getContainerUpdateContext.mockResolvedValue(pool());
    const proposal = await create({ selection: pool(), args: { recurrence_end: '2099-01-01' } });
    containers.getContainerUpdateContext.mockResolvedValue(pool());
    jest.useFakeTimers({ now: new Date('2100-06-01T00:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      await expect(domain.revalidateProposal({ context: actor, proposal })).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    } finally { jest.useRealTimers(); }
    expect(containers.updateReviewedContainer).not.toHaveBeenCalled();
  });
});
