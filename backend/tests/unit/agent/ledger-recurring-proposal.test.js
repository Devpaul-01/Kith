jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getSelfSubmissionContext: jest.fn(), createEntry: jest.fn(), assertNoRecentDuplicate: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const ledger = require('../../../src/services/ledger.service');
const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const ledgerProposals = require('../../../src/agent/services/ledger-proposal.service');
const { createProposal, decideProposal, getProposalStatus } = require('../../../src/agent/services/proposal.service');
const { proposalSchema, selfLedgerParametersFromArgs, selfLedgerAfter } = require('../../../src/agent/validators/proposal.validator');
const { context, member, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, CYCLE_ID, ENTRY_ID, ledgerContext, recurringLedgerContext, ledgerArguments, recurringSubmittedEntry,
} = require('../../helpers/agent-ledger-proposal');

describe('recurring self contribution proposals', () => {
  let redis;
  const create = (args = ledgerArguments(), overrides = {}) => createProposal({
    context: context(), tool: 'create_ledger_entry', selection: recurringLedgerContext(), args,
    turnId: randomUUID(), redisFactory: () => redis, ...overrides,
  });
  const decide = (proposal, overrides = {}) => decideProposal({
    context: context(), proposalId: proposal.id, data: {}, decision: 'approve',
    redisFactory: () => redis, ...overrides,
  });
  const status = (proposal) => getProposalStatus({ context: context(), proposalId: proposal.id, redisFactory: () => redis });

  beforeEach(() => {
    redis = new Redis();
    members.getActiveMembership.mockReset().mockResolvedValue(member());
    ledger.assertNoRecentDuplicate.mockReset().mockResolvedValue();
    ledger.getSelfSubmissionContext.mockReset().mockResolvedValue(recurringLedgerContext());
    ledger.createEntry.mockReset().mockImplementation(async ({ data, idempotencyKey }) => ({
      entry: recurringSubmittedEntry({ ...data, idempotency_key: idempotencyKey }), idempotent: false,
    }));
    audit.log.mockReset().mockResolvedValue();
  });
  afterEach(async () => { await redis.flushall(); await redis.quit(); });

  it('reads the selection with the explicit cycle and the authenticated identity', async () => {
    const selected = await ledgerProposals.selectLedgerContainer({ context: context(), containerId: CONTAINER_ID, cycleId: CYCLE_ID });
    expect(selected).toEqual(recurringLedgerContext());
    expect(Object.isFrozen(selected)).toBe(true);
    expect(ledger.getSelfSubmissionContext).toHaveBeenCalledWith({
      workspaceId: context().workspace.id, containerId: CONTAINER_ID,
      callerId: context().member.id, userId: context().userId, isAdmin: false, cycleId: CYCLE_ID,
    });
  });

  it('rejects a selection whose cycle the service did not echo back', async () => {
    ledger.getSelfSubmissionContext.mockResolvedValue(recurringLedgerContext({ cycle_id: OTHER_ID }));
    await expect(ledgerProposals.selectLedgerContainer({ context: context(), containerId: CONTAINER_ID, cycleId: CYCLE_ID }))
      .rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
  });

  it('rejects a malformed cycle ID before reading eligibility', async () => {
    await expect(ledgerProposals.selectLedgerContainer({ context: context(), containerId: CONTAINER_ID, cycleId: 'not-a-uuid' }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(ledger.getSelfSubmissionContext).not.toHaveBeenCalled();
  });

  it('creates a card that names the server-bound cycle and writes nothing', async () => {
    const proposal = await create();
    expect(proposal).toMatchObject({
      tool: 'create_ledger_entry', tier: 2, summary: 'Submit your contribution to the selected cycle for admin review.',
      before: recurringLedgerContext(),
      parameters: {
        container_id: CONTAINER_ID, contributor_id: context().member.id, entry_type: 'contribution',
        original_amount: '5000.00', base_amount: '5000.00', original_currency: 'NGN', cycle_id: CYCLE_ID, is_crypto: false,
      },
      after: { cycle_id: CYCLE_ID, status: 'pending', confirmed_at: null, confirmed_by: null },
    });
    expect(ledger.createEntry).not.toHaveBeenCalled();
  });

  it('still produces the unchanged event card for an event selection', async () => {
    ledger.getSelfSubmissionContext.mockResolvedValue(ledgerContext());
    const proposal = await create(undefined, { selection: ledgerContext() });
    expect(proposal.summary).toBe('Submit your contribution to the selected container for admin review.');
    expect(proposal.parameters.cycle_id).toBeNull();
  });

  it.each([['cycle', { cycle_id: OTHER_ID }], ['cycle dates', { cycle_start: '2026-01-01' }], ['cycle number', { cycle_number: 9 }]])(
    'rejects a model-supplied %s', async (_label, fields) => {
      await expect(create({ ...ledgerArguments(), ...fields })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(ledger.createEntry).not.toHaveBeenCalled();
      expect(await redis.keys('kith:agent-proposal:*')).toEqual([]);
    });

  it.each(['member', 'admin'])('applies a %s recurring contribution once, pending, linked to the reviewed cycle', async (role) => {
    const actor = context();
    actor.member.role = role;
    const selection = recurringLedgerContext({ member_role: role });
    members.getActiveMembership.mockResolvedValue({ ...member(), role });
    ledger.getSelfSubmissionContext.mockResolvedValue(selection);
    const proposal = await create(undefined, { context: actor, selection });
    const first = await decide(proposal, { context: actor });
    expect(await decide(proposal, { context: actor })).toEqual(first);
    expect(first.result).toMatchObject({
      entry_id: ENTRY_ID, cycle_id: CYCLE_ID, status: 'pending', confirmed_at: null, confirmed_by: null,
    });
    expect(ledger.createEntry).toHaveBeenCalledTimes(1);
    expect(ledger.createEntry).toHaveBeenCalledWith(expect.objectContaining({
      containerId: CONTAINER_ID, isAdmin: role === 'admin', force: false, idempotencyKey: `agent:${proposal.id}`,
      data: expect.objectContaining({ cycle_id: CYCLE_ID }),
      selfSubmission: { userId: actor.userId, expected: selection },
    }));
    const receipt = await getProposalStatus({ context: actor, proposalId: proposal.id, redisFactory: () => redis });
    expect(receipt).toMatchObject({ status: 'executed', container_id: CONTAINER_ID, cycle_id: CYCLE_ID, result: first.result });
  });

  it.each([
    { cycle_end: '2026-12-05' }, { cycle_start: '2026-11-02' }, { cycle_number: 4 },
  ])('makes a changed cycle final before insertion: %j', async (changes) => {
    const proposal = await create();
    ledger.getSelfSubmissionContext.mockResolvedValueOnce(recurringLedgerContext(changes));
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(ledger.createEntry).not.toHaveBeenCalled();
  });

  it('never executes when the service answers with a different cycle than the reviewed one', async () => {
    const proposal = await create();
    ledger.getSelfSubmissionContext.mockResolvedValueOnce(recurringLedgerContext({ cycle_id: OTHER_ID }));
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_SELECTION_UNAVAILABLE' });
    expect(ledger.createEntry).not.toHaveBeenCalled();
  });

  it('invalidates a cycle that is no longer open rather than executing', async () => {
    const proposal = await create();
    const { BusinessRuleError } = require('../../../src/utils/errors');
    ledger.getSelfSubmissionContext.mockRejectedValueOnce(new BusinessRuleError('Contributions can only be submitted to an open cycle'));
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect(ledger.createEntry).not.toHaveBeenCalled();
  });

  it.each([{ cycle_id: null }, { cycle_id: OTHER_ID }, { original_amount: 5001 }, { status: 'confirmed' }])(
    'never reports an unverified recurring result: %j', async (changes) => {
      const proposal = await create();
      ledger.createEntry.mockImplementationOnce(async ({ data, idempotencyKey }) => ({
        entry: recurringSubmittedEntry({ ...data, idempotency_key: idempotencyKey, ...changes }),
      }));
      await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
      const receipt = await status(proposal);
      expect(receipt.status).toBe('indeterminate');
      expect(receipt).not.toHaveProperty('result');
      expect(ledger.createEntry).toHaveBeenCalledTimes(1);
    });
});

describe('recurring self contribution validators', () => {
  const draft = async () => {
    const parameters = selfLedgerParametersFromArgs(recurringLedgerContext(), ledgerArguments());
    return {
      id: randomUUID(), tool: 'create_ledger_entry', tier: 2,
      summary: 'Submit your contribution to the selected cycle for admin review.',
      parameters, before: recurringLedgerContext(), after: selfLedgerAfter(parameters),
      expires_at: '2026-11-30T13:00:00.000Z',
    };
  };

  it('binds the cycle from the selection and ignores nothing the model supplies', () => {
    expect(selfLedgerParametersFromArgs(recurringLedgerContext(), ledgerArguments()).cycle_id).toBe(CYCLE_ID);
    expect(() => selfLedgerParametersFromArgs(recurringLedgerContext(), { ...ledgerArguments(), cycle_id: OTHER_ID })).toThrow();
  });

  it('accepts a consistent recurring proposal', async () => {
    expect(proposalSchema.safeParse(await draft()).success).toBe(true);
  });

  it('rejects a proposal whose parameters point at a different cycle than the review', async () => {
    const proposal = await draft();
    proposal.parameters = { ...proposal.parameters, cycle_id: OTHER_ID };
    proposal.after = { ...proposal.after, cycle_id: OTHER_ID };
    expect(proposalSchema.safeParse(proposal).success).toBe(false);
  });

  it('rejects a recurring review that carries an event-style summary or an after without the cycle', async () => {
    const proposal = await draft();
    expect(proposalSchema.safeParse({ ...proposal, summary: 'Submit your contribution to the selected container for admin review.' }).success).toBe(false);
    const { cycle_id, ...afterWithoutCycle } = proposal.after;
    expect(proposalSchema.safeParse({ ...proposal, after: afterWithoutCycle }).success).toBe(false);
  });

  it('rejects a recurring review with a non-open cycle status', async () => {
    const proposal = await draft();
    expect(proposalSchema.safeParse({ ...proposal, before: { ...proposal.before, cycle_status: 'closed' } }).success).toBe(false);
  });
});
