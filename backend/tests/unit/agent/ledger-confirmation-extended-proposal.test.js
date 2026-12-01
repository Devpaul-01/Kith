jest.mock('../../../src/services/member.service', () => ({ getActiveMembership: jest.fn() }));
jest.mock('../../../src/services/ledger.service', () => ({ getEntryConfirmationContext: jest.fn(), confirmEntry: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));

const Redis = require('ioredis-mock');
const { randomUUID } = require('crypto');
const { BusinessRuleError } = require('../../../src/utils/errors');
const ledger = require('../../../src/services/ledger.service');
const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const { createProposal, decideProposal, getProposalStatus, getProposalReceipts } = require('../../../src/agent/services/proposal.service');
const {
  proposalSchema, ledgerConfirmationAfter, LEDGER_CONFIRMATION_EXTENDED_SUMMARY, LEDGER_CONFIRMATION_SUMMARY,
} = require('../../../src/agent/validators/proposal.validator');
const {
  CONTAINER_ID, ENTRY_ID, adminContext, adminMember, confirmationContext, storedProofs,
  extendedContext, extendedAfter, extendedConfirmedRow, proofsDigest,
} = require('../../helpers/agent-ledger-confirmation');
const { CYCLE_ID } = require('../../helpers/agent-ledger-proposal');

describe('extended admin ledger confirmation proposals', () => {
  let redis;
  const create = (selection = extendedContext(), overrides = {}) => createProposal({
    context: adminContext(), tool: 'confirm_ledger_entry', selection, args: {},
    turnId: randomUUID(), redisFactory: () => redis, ...overrides,
  });
  const decide = (proposal, overrides = {}) => decideProposal({
    context: adminContext(), proposalId: proposal.id, data: {}, decision: 'approve',
    redisFactory: () => redis, ...overrides,
  });
  const status = (proposal) => getProposalStatus({ context: adminContext(), proposalId: proposal.id, redisFactory: () => redis });

  // Mirrors the ledger service: the stored row carries the private proof paths.
  const serviceRow = (expected, raw, recurring) => extendedConfirmedRow({
    raw, recurring, overrides: { id: expected.entry_id },
  });

  beforeEach(() => {
    redis = new Redis();
    members.getActiveMembership.mockReset().mockResolvedValue(adminMember());
    ledger.getEntryConfirmationContext.mockReset().mockResolvedValue(extendedContext());
    ledger.confirmEntry.mockReset().mockImplementation(async ({ reviewedConfirmation }) =>
      serviceRow(reviewedConfirmation.expected, storedProofs(reviewedConfirmation.expected.proofs.length),
        reviewedConfirmation.expected.container_type === 'recurring'));
    audit.log.mockReset().mockResolvedValue();
  });
  afterEach(async () => { await redis.flushall(); await redis.quit(); });

  it('shows attached proof records without storage paths on a Tier 3 card and writes nothing', async () => {
    const proposal = await create();
    expect(proposal).toMatchObject({
      tool: 'confirm_ledger_entry', tier: 3, summary: LEDGER_CONFIRMATION_EXTENDED_SUMMARY,
      parameters: { container_id: CONTAINER_ID, entry_id: ENTRY_ID },
      before: { status: 'proof_uploaded', proofs: [{ name: 'receipt-0.png', mime_type: 'image/png' }] },
      after: { status: 'confirmed', confirmed_at: 'on_approval', proofs_digest: proofsDigest(storedProofs(1)) },
    });
    expect(JSON.stringify(proposal)).not.toContain('PRIVATE_PROOF_PATH');
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });

  it('keeps the original summary for a proof-free pending event contribution', async () => {
    ledger.getEntryConfirmationContext.mockResolvedValue(confirmationContext());
    const proposal = await create(confirmationContext());
    expect(proposal.summary).toBe(LEDGER_CONFIRMATION_SUMMARY);
    expect(proposal.before).not.toHaveProperty('proofs_digest');
  });

  it('applies once, verifies the result against the card and never returns storage paths', async () => {
    const proposal = await create();
    const first = await decide(proposal);
    expect(await decide(proposal)).toEqual(first);
    expect(first.result).toMatchObject({
      entry_id: ENTRY_ID, status: 'confirmed', confirmed_by: adminContext().member.id,
      proofs: proposal.before.proofs, proofs_digest: proposal.before.proofs_digest,
    });
    expect(ledger.confirmEntry).toHaveBeenCalledTimes(1);
    expect(ledger.confirmEntry).toHaveBeenCalledWith(expect.objectContaining({
      containerId: CONTAINER_ID, entryId: ENTRY_ID,
      reviewedConfirmation: { userId: adminContext().userId, isAdmin: true, expected: proposal.before },
    }));
    const receipts = await getProposalReceipts({ context: adminContext(), proposals: [proposal], redisFactory: () => redis });
    const serialized = JSON.stringify([first, await status(proposal), receipts]);
    expect(serialized).not.toContain('PRIVATE_PROOF_PATH');
    expect(serialized).not.toContain('"url"');
  });

  it('confirms a recurring contribution in its open cycle and reports the cycle', async () => {
    const selection = extendedContext({ raw: [], recurring: true });
    ledger.getEntryConfirmationContext.mockResolvedValue(selection);
    const proposal = await create(selection);
    expect(proposal.before).toMatchObject({ container_type: 'recurring', cycle_id: CYCLE_ID, cycle_status: 'open', status: 'pending' });
    const receipt = await decide(proposal);
    expect(receipt.result).toMatchObject({ status: 'confirmed', cycle_id: CYCLE_ID, proofs: [] });
    expect(ledger.confirmEntry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an added proof', () => extendedContext({ raw: storedProofs(2) })],
    ['a closed cycle reported as eligibility loss', null],
  ])('makes %s final before confirming', async (_label, current) => {
    const proposal = await create();
    if (current) ledger.getEntryConfirmationContext.mockResolvedValueOnce(current());
    else ledger.getEntryConfirmationContext.mockRejectedValueOnce(new BusinessRuleError('Only contributions in an open cycle can be confirmed'));
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_STALE' });
    expect((await status(proposal)).status).toBe('failed');
    expect(ledger.confirmEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['different proofs', () => extendedConfirmedRow({ raw: storedProofs(2) })],
    ['a replaced proof path', () => extendedConfirmedRow({ raw: storedProofs(1).map((p) => ({ ...p, url: `${p.url}.other` })) })],
    ['a different amount', () => extendedConfirmedRow({ overrides: { original_amount: 5001, base_amount: 5001 } })],
    ['a different cycle', () => extendedConfirmedRow({ recurring: true })],
    ['an unreviewable proof record', () => extendedConfirmedRow({ raw: [{ url: 'x' }] })],
  ])('never reports an unverified confirmation result: %s', async (_label, row) => {
    const proposal = await create();
    ledger.confirmEntry.mockImplementationOnce(async () => row());
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    await expect(decide(proposal)).rejects.toMatchObject({ code: 'AGENT_PROPOSAL_INDETERMINATE' });
    expect(ledger.confirmEntry).toHaveBeenCalledTimes(1);
    const receipt = await status(proposal);
    expect(receipt.status).toBe('indeterminate');
    expect(receipt).not.toHaveProperty('result');
  });
});

describe('extended confirmation proposal contract', () => {
  const card = (selection = extendedContext(), overrides = {}) => ({
    id: randomUUID(), tool: 'confirm_ledger_entry', tier: 3, summary: LEDGER_CONFIRMATION_EXTENDED_SUMMARY,
    parameters: { container_id: selection.container_id, entry_id: selection.entry_id },
    before: selection, after: ledgerConfirmationAfter(selection),
    expires_at: '2026-11-30T13:00:00.000Z', ...overrides,
  });

  it('accepts consistent proof and recurring cards', () => {
    expect(proposalSchema.safeParse(card()).success).toBe(true);
    expect(proposalSchema.safeParse(card(extendedContext({ raw: [], recurring: true }))).success).toBe(true);
    expect(proposalSchema.safeParse(card(extendedContext({ raw: storedProofs(2), recurring: true }))).success).toBe(true);
  });

  it('rejects a card whose after does not derive from the reviewed snapshot', () => {
    expect(proposalSchema.safeParse(card(extendedContext(), { after: extendedAfter({ raw: storedProofs(2) }) })).success).toBe(false);
    const { proofs_digest, ...afterWithoutDigest } = extendedAfter();
    expect(proposalSchema.safeParse(card(extendedContext(), { after: afterWithoutDigest })).success).toBe(false);
  });

  it.each([
    ['a plain summary on an extended review', { summary: LEDGER_CONFIRMATION_SUMMARY }],
    ['a proof-uploaded review without proofs', { before: extendedContext({ raw: [], overrides: { status: 'proof_uploaded' } }) }],
    ['a pending review carrying proofs', { before: extendedContext({ overrides: { status: 'pending' } }) }],
    ['an event review that names a cycle', { before: extendedContext({ overrides: { cycle_id: CYCLE_ID } }) }],
    ['a recurring review without a cycle', { before: extendedContext({ recurring: true, overrides: { cycle_id: null } }) }],
    ['a recurring review with a closed cycle', { before: extendedContext({ recurring: true, overrides: { cycle_status: 'closed' } }) }],
    ['mismatched target IDs', { parameters: { container_id: CONTAINER_ID, entry_id: randomUUID() } }],
    ['a proof that exposes its storage path', { before: extendedContext({ overrides: { proofs: storedProofs(1) } }) }],
  ])('rejects %s', (_label, overrides) => {
    const proposal = card();
    const candidate = { ...proposal, ...overrides };
    if (overrides.before) {
      // Derive a matching after so only the review's own rule can reject it.
      try { candidate.after = ledgerConfirmationAfter(overrides.before); } catch { /* rejected structurally */ }
    }
    expect(proposalSchema.safeParse(candidate).success).toBe(false);
  });
});
