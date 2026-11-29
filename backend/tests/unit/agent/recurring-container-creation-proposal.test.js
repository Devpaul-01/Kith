jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/container.service', () => ({ getContainerCreationContext: jest.fn(), createContainer: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const containers = require('../../../src/services/container.service');
const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const containerProposals = require('../../../src/agent/services/container-creation-proposal.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const {
  proposalSchema, containerCreationParametersFromArgs, RECURRING_CONTAINER_CREATION_SUMMARY, PROPOSAL_LIMITS,
} = require('../../../src/agent/validators/proposal.validator');
const { utcCalendarDate } = require('../../../src/validators/workspace.validator');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const {
  adminContext, adminMember, creationContext, recurringArguments, recurringData,
  recurringAfter, recurringResult, createdPool,
} = require('../../helpers/agent-container-creation');

describe('admin recurring-pool creation proposals', () => {
  let redis;
  const create = (args = recurringArguments(), overrides = {}) => createProposal({
    context: adminContext(), tool: 'create_container', args,
    turnId: randomUUID(), redisFactory: () => redis, ...overrides,
  });
  const decide = (proposal, overrides = {}) => decideProposal({
    context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve',
    redisFactory: () => redis, ...overrides,
  });
  const status = (proposal) => getProposalStatus({
    context: adminContext(), proposalId: proposal.id, redisFactory: () => redis,
  });
  const serviceResult = ({ workspaceId, data, actorMemberId, reviewedCreation }, overrides = {}) => createdPool({
    ...data, id: reviewedCreation.containerId, workspace_id: workspaceId, created_by: actorMemberId,
    budget_currency: reviewedCreation.expected.workspace_base_currency,
    event_date: null, event_type: null, event_type_category: 'other', carry_forward_unpaid: false,
    ...overrides,
  });

  beforeEach(() => {
    redis = new Redis();
    members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
    containers.getContainerCreationContext.mockReset().mockResolvedValue(creationContext());
    containers.createContainer.mockReset().mockImplementation(async (options) => serviceResult(options));
    audit.log.mockReset().mockResolvedValue();
  });
  afterEach(async () => {
    jest.useRealTimers();
    await redis.flushall();
    await redis.quit();
    jest.restoreAllMocks();
  });

  describe('argument contract', () => {
    const schema = containerProposals.createContainerDefinition.parameterSchema;

    it('accepts an explicit schedule and keeps the event default', () => {
      expect(schema.safeParse(recurringArguments()).success).toBe(true);
      expect(schema.safeParse({ name: 'Picnic' }).success).toBe(true);
    });

    it.each([
      ['missing cadence', { recurrence_cadence: undefined }], ['missing start', { recurrence_start: undefined }],
      ['relative start', { recurrence_start: 'next month' }], ['impossible start', { recurrence_start: '2099-02-30' }],
      ['custom without days', { recurrence_cadence: 'custom' }], ['days on monthly', { recurrence_days: 14 }],
      ['end before start', { recurrence_end: '2098-12-31' }], ['budget without money', { enable_money: false }],
      ['excess decimals', { budget_target: 10.005 }], ['zero budget', { budget_target: 0 }],
      ['model currency', { budget_currency: 'USD' }], ['exchange rate', { exchange_rate: 1.3 }],
      ['carry-forward', { carry_forward_unpaid: true }], ['cycle toggle', { auto_generate_cycles: false }],
      ['event date', { event_date: '2099-02-01' }], ['event type', { event_type: 'Trip' }],
      ['participants', { member_ids: [OTHER_ID] }], ['public link', { public_token: 'tok' }],
      ['workspace', { workspace_id: OTHER_ID }], ['status', { status: 'active' }],
    ])('rejects %s before any read or persistence', async (_label, changes) => {
      const args = recurringArguments(changes);
      expect(schema.safeParse(args).success).toBe(false);
      await expect(create(args)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
      expect(containers.createContainer).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
      expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    });

    it('rejects event arguments mixed with recurring fields', () => {
      for (const extra of [{ recurrence_cadence: 'monthly' }, { recurrence_start: '2099-01-01' }, { budget_target: 5 }]) {
        expect(schema.safeParse({ name: 'Picnic', ...extra }).success).toBe(false);
      }
    });

    it('derives normalized parameters with explicit defaults', () => {
      expect(containerCreationParametersFromArgs({
        name: '  Pool  ', container_type: 'recurring', recurrence_cadence: 'custom', recurrence_days: 10,
        recurrence_start: '2099-01-01',
      })).toEqual({
        name: 'Pool', subtitle: null, description: null, container_type: 'recurring', enable_money: false,
        enable_tasks: false, recurrence_cadence: 'custom', recurrence_days: 10,
        recurrence_start: '2099-01-01', recurrence_end: null, budget_target: null,
      });
    });
  });

  describe('card', () => {
    it('shows the complete absent-to-active pool state without inserting', async () => {
      const proposal = await create();
      expect(proposal).toEqual({
        id: expect.any(String), tool: 'create_container', tier: 3, summary: RECURRING_CONTAINER_CREATION_SUMMARY,
        parameters: recurringData(), before: { ...creationContext(), container: null },
        after: recurringAfter({ container_id: proposal.id }), expires_at: expect.any(String),
      });
      expect(proposal.summary).toMatch(/generated afterwards in the background/);
      expect(proposal.after).toMatchObject({
        container_type: 'recurring', status: 'active', budget_target: 1500.5, budget_currency: 'GBP',
        recurrence_cadence: 'monthly', recurrence_start: '2099-01-01', recurrence_end: null,
        carry_forward_unpaid: false, auto_generate_cycles: true, public_token: null, event_date: null,
        created_at: 'on_approval', updated_at: 'on_approval',
      });
      expect(containers.createContainer).not.toHaveBeenCalled();
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: AUDIT_ACTIONS.AGENT_ACTION_PROPOSED, targetType: 'container', targetId: proposal.id,
        metadata: expect.objectContaining({ tier: 3, before: proposal.before, after: proposal.after }),
      }));
    });

    it('takes the budget currency from the reviewed workspace, not the model', async () => {
      containers.getContainerCreationContext.mockResolvedValue(creationContext({ workspace_base_currency: 'NGN' }));
      const proposal = await create();
      expect(proposal.before.workspace_base_currency).toBe('NGN');
      expect(proposal.after.budget_currency).toBe('NGN');
      expect(proposal.parameters).not.toHaveProperty('budget_currency');
    });

    it('stores no currency when there is no budget', async () => {
      const proposal = await create(recurringArguments({ budget_target: undefined }));
      expect(proposal.after).toMatchObject({ budget_target: null, budget_currency: null });
    });

    it('supports a custom cadence with an end date', async () => {
      const proposal = await create(recurringArguments({
        recurrence_cadence: 'custom', recurrence_days: 10, recurrence_end: '2099-12-31',
      }));
      expect(proposal.after).toMatchObject({ recurrence_cadence: 'custom', recurrence_days: 10, recurrence_end: '2099-12-31' });
    });
  });

  describe('start-date floor', () => {
    it('rejects a past start before any persistence', async () => {
      await expect(create(recurringArguments({ recurrence_start: '2020-01-01' })))
        .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
      expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    });

    it("accepts today's date", async () => {
      const proposal = await create(recurringArguments({ recurrence_start: utcCalendarDate() }));
      expect(proposal.after.recurrence_start).toBe(utcCalendarDate());
    });

    it('invalidates an approved card whose start passed, without creating', async () => {
      // Fake only Date: crossing UTC midnight inside the 5-minute proposal lifetime.
      jest.useFakeTimers({
        now: new Date('2099-01-01T23:59:00.000Z'),
        doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame',
          'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate',
          'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
      });
      const proposal = await create(recurringArguments({ recurrence_start: '2099-01-01' }));
      jest.setSystemTime(new Date('2099-01-02T00:00:30.000Z'));
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
      expect((await status(proposal)).status).toBe('failed');
      expect(containers.createContainer).not.toHaveBeenCalled();
    });
  });

  describe('approval', () => {
    it('creates once through the separate endpoint and returns the stored pool', async () => {
      const proposal = await create();
      const first = await decide(proposal);
      expect(await decide(proposal)).toEqual(first);
      expect(first).toEqual({
        proposal_id: proposal.id, status: 'executed',
        result: { ...proposal.after, created_at: recurringResult().created_at, updated_at: recurringResult().updated_at },
      });
      const actor = adminContext();
      expect(containers.createContainer).toHaveBeenCalledTimes(1);
      expect(containers.createContainer).toHaveBeenCalledWith(expect.objectContaining({
        workspaceId: actor.workspace.id, data: recurringData(), actorMemberId: actor.member.id,
        reviewedCreation: { userId: actor.userId, isAdmin: true, expected: creationContext(), containerId: proposal.id },
      }));
      expect(audit.log.mock.calls.map(([entry]) => entry.action)).toEqual([
        AUDIT_ACTIONS.AGENT_ACTION_PROPOSED, AUDIT_ACTIONS.AGENT_ACTION_APPROVED, AUDIT_ACTIONS.AGENT_ACTION_EXECUTED,
      ]);
      expect(await status(proposal)).toMatchObject({ status: 'executed', container_id: proposal.id, result: first.result });
    });

    it.each([
      { workspace_base_currency: 'USD' }, { workspace_name: 'Renamed' }, { workspace_updated_at: '2026-11-14T12:01:00.000Z' },
    ])('invalidates a changed reviewed workspace before creating: %j', async (changes) => {
      const proposal = await create();
      containers.getContainerCreationContext.mockResolvedValueOnce(creationContext(changes));
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
      expect(containers.createContainer).not.toHaveBeenCalled();
    });

    it.each([
      { container_type: 'event' }, { recurrence_cadence: 'weekly' }, { recurrence_start: '2099-01-02' },
      { recurrence_end: '2099-12-31' }, { recurrence_days: 30 }, { budget_target: 1500.51 },
      { budget_currency: 'USD' }, { budget_currency: null }, { carry_forward_unpaid: true },
      { auto_generate_cycles: false }, { public_token: 'PRIVATE_TOKEN' }, { event_date: '2099-02-01' },
      { enable_money: false }, { name: 'Wrong' }, { created_by: OTHER_ID }, { status: 'archived' },
    ])('retains uncertainty for an unverified inserted pool: %j', async (changes) => {
      const proposal = await create();
      containers.createContainer.mockImplementationOnce(async (options) => serviceResult(options, changes));
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
      const receipt = await status(proposal);
      expect(receipt.status).toBe('indeterminate');
      expect(receipt).not.toHaveProperty('result');
      expect(containers.createContainer).toHaveBeenCalledTimes(1);
    });

    it('rejects altered approval data without changing the pending card', async () => {
      const proposal = await create();
      await expect(decide(proposal, { data: { budget_target: 1 } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect((await status(proposal)).status).toBe('pending');
      expect(containers.createContainer).not.toHaveBeenCalled();
    });
  });

  describe('saved results', () => {
    async function replaceRecord(proposal, update) {
      const key = (await redis.keys('kith:agent-proposal:*')).find((candidate) => candidate.endsWith(proposal.id));
      const record = JSON.parse(await redis.get(key));
      await redis.set(key, JSON.stringify({ ...record, ...update }), 'EX', PROPOSAL_LIMITS.retentionSeconds);
    }
    const resultFor = (proposal, overrides = {}) => ({
      ...proposal.after, created_at: recurringResult().created_at, updated_at: recurringResult().updated_at, ...overrides,
    });

    it.each([
      { container_id: OTHER_ID }, { recurrence_cadence: 'weekly' }, { recurrence_start: '2099-02-01' },
      { budget_target: 1 }, { budget_currency: 'USD' }, { budget_currency: null }, { carry_forward_unpaid: true },
      { container_type: 'event' }, { created_at: 'on_approval' },
    ])('treats a saved result that differs from the approved pool as unavailable: %j', async (changes) => {
      const proposal = await create();
      await decide(proposal);
      await replaceRecord(proposal, { state: 'executed', result: resultFor(proposal, changes) });
      jest.clearAllMocks();
      await expect(status(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
      const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
      expect(receipts).toEqual([{ proposal_id: proposal.id, status: 'unavailable', checked_at: expect.any(String) }]);
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_UNAVAILABLE' });
      expect(containers.createContainer).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('finishes a pending execution audit from the saved result without creating the pool again', async () => {
      const proposal = await create();
      audit.log.mockImplementation(async (entry) => {
        if (entry.action === AUDIT_ACTIONS.AGENT_ACTION_EXECUTED) throw new Error('Audit unavailable');
      });
      await expect(decide(proposal)).rejects.toBeDefined();
      expect((await status(proposal)).status).toBe('audit_pending');
      audit.log.mockResolvedValue();
      await expect(decide(proposal)).resolves.toMatchObject({ status: 'executed', result: resultFor(proposal) });
      expect(containers.createContainer).toHaveBeenCalledTimes(1);
    });
  });

  describe('tampering', () => {
    it.each([
      ['event summary on a pool', (p) => ({ ...p, summary: 'Create a new event container in this workspace.' })],
      ['changed parameters', (p) => ({ ...p, parameters: { ...p.parameters, recurrence_cadence: 'weekly' } })],
      ['changed budget', (p) => ({ ...p, parameters: { ...p.parameters, budget_target: 5 } })],
      ['different currency', (p) => ({ ...p, after: { ...p.after, budget_currency: 'USD' } })],
      ['carry-forward in after', (p) => ({ ...p, after: { ...p.after, carry_forward_unpaid: true } })],
      ['changed start in after', (p) => ({ ...p, after: { ...p.after, recurrence_start: '2099-02-01' } })],
      ['other identity', (p) => ({ ...p, after: { ...p.after, container_id: OTHER_ID } })],
      ['stored timestamp', (p) => ({ ...p, after: { ...p.after, created_at: '2026-11-14T12:02:00.000Z' } })],
      ['model-supplied currency parameter', (p) => ({ ...p, parameters: { ...p.parameters, budget_currency: 'GBP' } })],
    ])('rejects a card with %s', async (_label, change) => {
      const proposal = await create();
      expect(proposalSchema.safeParse(change(proposal)).success).toBe(false);
      expect(containers.createContainer).not.toHaveBeenCalled();
    });
  });

  it('keeps recurring pools admin-only', async () => {
    const { context } = require('../../helpers/agent-proposal');
    await expect(create(recurringArguments(), { context: context() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(containers.getContainerCreationContext).not.toHaveBeenCalled();
    expect(containers.createContainer).not.toHaveBeenCalled();
  });
});
