jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/dispute.service', () => ({
  getRaiseDisputeContext: jest.fn(), raiseDispute: jest.fn(), getResolveDisputeContext: jest.fn(), resolveDispute: jest.fn(),
}));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { BusinessRuleError } = require('../../../src/utils/errors');
const members = require('../../../src/services/member.service');
const disputes = require('../../../src/services/dispute.service');
const { createProposal, decideProposal, confirmProposal } = require('../../../src/agent/services/proposal.service');
const { proposalSchema } = require('../../../src/agent/validators/proposal.validator');
const raiseFx = require('../../helpers/agent-dispute-raise');
const resolveFx = require('../../helpers/agent-dispute-resolve');

const CYCLE_ID = '77777777-7777-4777-8777-777777777771';
let redis;
beforeEach(() => { redis = new Redis(); jest.clearAllMocks(); });
afterEach(async () => { await redis.flushall(); await redis.quit(); });

describe('raise_dispute on a recurring contribution', () => {
  const actor = raiseFx.context();
  const recurring = (cycle = CYCLE_ID, type = 'recurring') => raiseFx.raiseContext({
    container_type: type, entry: raiseFx.entrySnapshot({ cycle_id: cycle }) });
  const create = (selection) => createProposal({ context: actor, tool: 'raise_dispute', selection, args: { reason: raiseFx.REASON },
    turnId: raiseFx.SESSION_ID, redisFactory: () => redis });
  beforeEach(() => {
    members.getActiveMembership.mockResolvedValue(raiseFx.member());
    disputes.getRaiseDisputeContext.mockResolvedValue(recurring());
  });

  it('creates a complete Tier 4 card carrying the cycle in both before and after, and disputes nothing', async () => {
    const proposal = await create(recurring());
    expect(proposal).toMatchObject({ tool: 'raise_dispute', tier: 4, before: recurring(),
      after: { entry: expect.objectContaining({ cycle_id: CYCLE_ID, status: 'disputed' }) },
      secondary_confirmation: { method: 'typed', phrase: 'confirm' } });
    expect(proposalSchema.safeParse(proposal).success).toBe(true);
    expect(disputes.raiseDispute).not.toHaveBeenCalled();
  });

  it.each([
    ['a recurring container with no cycle', recurring(null)],
    ['an event container that claims a cycle', recurring(CYCLE_ID, 'event')],
  ])('rejects %s before any card exists', async (_label, selection) => {
    disputes.getRaiseDisputeContext.mockResolvedValue(selection);
    await expect(create(selection)).rejects.toBeDefined();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  });

  it('makes a cycle that no longer belongs to the container final before execution', async () => {
    const proposal = await create(recurring());
    const challenge = await decideProposal({ context: actor, proposalId: proposal.id, data: {}, decision: 'approve', redisFactory: () => redis });
    disputes.getRaiseDisputeContext.mockRejectedValueOnce(new BusinessRuleError('The contribution\'s cycle does not belong to this container'));
    await expect(confirmProposal({ context: actor, proposalId: proposal.id,
      data: { confirmation: 'confirm', confirmation_token: challenge.confirmation_token }, redisFactory: () => redis }))
      .rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect(disputes.raiseDispute).not.toHaveBeenCalled();
  });
});

describe('resolve_dispute on a recurring contribution', () => {
  const actor = resolveFx.adminContext();
  const recurring = (cycle = CYCLE_ID, type = 'recurring') => {
    const base = resolveFx.resolveContext();
    return { ...base, container_type: type, entry: { ...base.entry, cycle_id: cycle } };
  };
  const create = (selection) => createProposal({ context: actor, tool: 'resolve_dispute', selection,
    args: { resolution_note: resolveFx.RESOLUTION_NOTE }, turnId: resolveFx.SESSION_ID ?? resolveFx.PROPOSAL_ID, redisFactory: () => redis });
  beforeEach(() => {
    members.getActiveMembership.mockResolvedValue(resolveFx.adminMember());
    disputes.getResolveDisputeContext.mockResolvedValue(recurring());
  });

  it('creates a Tier 4 resolution card whose entries keep the cycle and change no money', async () => {
    const proposal = await create(recurring());
    expect(proposal).toMatchObject({ tool: 'resolve_dispute', tier: 4, before: recurring() });
    expect(proposal.after.entry).toMatchObject({ cycle_id: CYCLE_ID, status: 'resolved' });
    expect(proposal.after.entry.base_amount).toBe(proposal.before.entry.base_amount);
    expect(proposalSchema.safeParse(proposal).success).toBe(true);
    expect(disputes.resolveDispute).not.toHaveBeenCalled();
  });

  it.each([
    ['a recurring container with no cycle', recurring(null)],
    ['an event container that claims a cycle', recurring(CYCLE_ID, 'event')],
  ])('rejects %s before any card exists', async (_label, selection) => {
    disputes.getResolveDisputeContext.mockResolvedValue(selection);
    await expect(create(selection)).rejects.toBeDefined();
    expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
  });
});
