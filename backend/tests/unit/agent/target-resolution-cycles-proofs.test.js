jest.mock('../../../src/services/search.service');
jest.mock('../../../src/services/container.service');
jest.mock('../../../src/agent/services/tool-registry.service', () => ({ executeReadTool: jest.fn() }));

const search = require('../../../src/services/search.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { resolveTarget } = require('../../../src/agent/services/target-resolution.service');
const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { context } = require('../../helpers/agent-proposal');

const actor = context();
const admin = { ...actor, member: { ...actor.member, role: 'admin' } };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const found = (candidates) => ({ query: 'q', status: 'ok', candidates, has_more: false });
const accepted = (field, payload) => chatInputSchema.safeParse({ message: 'That one.', [field]: payload }).success;
const spy = (module, name, impl) => jest.spyOn(require(`../../../src/agent/services/${module}`), name).mockImplementation(impl);

beforeEach(() => { jest.resetAllMocks(); });
afterEach(() => jest.restoreAllMocks());

describe('override_cycle', () => {
  const pool = { id: id(1), name: 'Monthly Dues', container_type: 'recurring', status: 'active', match_type: 'exact', score: 1 };
  const event = { id: id(2), name: 'Wedding 2027', container_type: 'event', status: 'active', match_type: 'substring', score: 0.5 };
  const bayo = { id: id(3), display_name: 'Bayo Okafor', match_type: 'exact', score: 1 };
  const cycle = (n, status) => ({ id: id(10 + n), container_id: pool.id, cycle_number: n, cycle_start: `2027-0${n}-01T00:00:00Z`, cycle_end: `2027-0${n}-28T00:00:00Z`, status });
  beforeEach(() => {
    search.findContainers.mockResolvedValue(found([pool, event]));
    search.findMembers.mockResolvedValue(found([bayo]));
    executeReadTool.mockImplementation(async ({ name, args }) => {
      if (name === 'list_cycles') return { cycles: args.status === 'open' ? [cycle(1, 'open')] : [cycle(2, 'upcoming'), cycle(3, 'upcoming')], pagination: { next_page: null } };
      return { participants: [{ id: id(50), workspace_member_id: bayo.id }], pagination: { next_page: null } };
    });
    spy('cycle-override-proposal.service', 'selectCycleOverride', async () => ({ ok: true }));
  });

  it('is unavailable to a member', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'override_cycle', query: 'dues' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
  });

  it('needs the pool', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'override_cycle' })).toEqual({ kind: 'needs_details' });
  });

  it('offers the open and upcoming cycles of recurring pools only, as a picker', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'override_cycle', query: 'dues' });
    expect(result.kind).toBe('choose');
    expect(executeReadTool.mock.calls.map(([call]) => call.args.container_id)).toEqual([pool.id, pool.id]);
    expect(result.request.candidates.map((c) => c.selection)).toEqual([
      { container_id: pool.id, cycle_id: id(11) }, { container_id: pool.id, cycle_id: id(12) }, { container_id: pool.id, cycle_id: id(13) }]);
    expect(result.request.candidates[0].title).toBe('Cycle 1 of Monthly Dues');
    expect(result.request.candidates[0].subtitle).toContain('2027-01-01 to 2027-01-28');
    expect(accepted('selected_cycle_override', result.request.candidates[0].selection)).toBe(true);
  });

  it('adds the participant when a member is named', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'override_cycle', query: 'dues', memberQuery: 'Bayo Okafor' });
    expect(result.request.candidates[0].selection).toEqual({ container_id: pool.id, cycle_id: id(11), participant_id: id(50) });
    expect(result.request.candidates[0].subtitle).toContain('Bayo Okafor');
    expect(accepted('selected_cycle_override', result.request.candidates[0].selection)).toBe(true);
  });

  it('is not eligible when the named member does not take part', async () => {
    executeReadTool.mockImplementation(async ({ name }) => (name === 'list_cycles'
      ? { cycles: [cycle(1, 'open')], pagination: { next_page: null } } : { participants: [], pagination: { next_page: null } }));
    expect(await resolveTarget({ context: admin, purpose: 'override_cycle', query: 'dues', memberQuery: 'Bayo Okafor' })).toMatchObject({ kind: 'not_found' });
  });

  it('says the pool is missing when only events match', async () => {
    search.findContainers.mockResolvedValue(found([event]));
    expect(await resolveTarget({ context: admin, purpose: 'override_cycle', query: 'wedding' })).toEqual({ kind: 'not_found', ineligible_matches: 0, missing: 'pool' });
  });
});

describe('delete_proof', () => {
  const entry = { id: id(5), container_id: id(1), contributor_name: 'Bayo Okafor', original_amount: '5000.00', original_currency: 'NGN', status: 'pending', match_type: 'substring', score: 0.5 };
  const probe = { proofs: [{ name: 'receipt.jpg' }, { name: 'bank-transfer.pdf' }], contributor_display_name: 'Bayo Okafor', original_amount: '5000.00', original_currency: 'NGN', status: 'pending' };
  beforeEach(() => {
    search.findLedgerEntries.mockResolvedValue(found([entry]));
    spy('ledger-proof-deletion-proposal.service', 'selectLedgerProof', async () => probe);
  });

  it('needs something to search for', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'delete_proof' })).toEqual({ kind: 'needs_details' });
  });

  it('offers one candidate per attached proof, by index, and never binds on its own', async () => {
    const result = await resolveTarget({ context: actor, purpose: 'delete_proof', query: '5000' });
    expect(result.kind).toBe('choose');
    expect(result.request.candidates.map((c) => c.selection)).toEqual([
      { container_id: id(1), entry_id: id(5), proof_index: 0 }, { container_id: id(1), entry_id: id(5), proof_index: 1 }]);
    expect(result.request.candidates[1].title).toBe('Proof 2: bank-transfer.pdf');
    expect(result.request.candidates[0].subtitle).toContain('5000.00 NGN');
    expect(accepted('selected_ledger_proof', result.request.candidates[1].selection)).toBe(true);
  });

  it('skips entries that have no removable proof', async () => {
    spy('ledger-proof-deletion-proposal.service', 'selectLedgerProof', async () => { throw new BusinessRuleError('No proofs'); });
    expect(await resolveTarget({ context: actor, purpose: 'delete_proof', query: '5000' })).toMatchObject({ kind: 'not_found' });
  });

  it('does not hide an unexpected failure', async () => {
    spy('ledger-proof-deletion-proposal.service', 'selectLedgerProof', async () => { throw new Error('boom'); });
    await expect(resolveTarget({ context: actor, purpose: 'delete_proof', query: '5000' })).rejects.toThrow('boom');
  });
});
