// Real ledger service with scripted Supabase responses. The conditional UPDATE under
// concurrent writers (and PostgREST's jsonb equality) needs a live database to prove.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/storage.service', () => ({}));
jest.mock('../../../src/services/export.service', () => ({}));

const ledger = require('../../../src/services/ledger.service');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { workspaceRow, containerRow, recurringContainerRow, ledgerMember } = require('../../helpers/agent-ledger-proposal');
const {
  CONTAINER_ID, ENTRY_ID, storedProofs, proofsDigest, without, proofContext, proofEntryRow,
} = require('../../helpers/agent-ledger-proof-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const memberRow = (role) => ledgerMember({ role });
const contributorRow = (role) => ({ id: role === 'admin' ? OTHER_ID : actor.member.id, workspace_id: actor.workspace.id,
  display_name: role === 'admin' ? 'Emeka' : 'Adaeze' });
const caller = ({ role = 'member', index = 0, ...overrides } = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID,
  entryId: ENTRY_ID, proofIndex: index, callerId: actor.member.id, userId: actor.userId, isAdmin: role === 'admin', ...overrides });
const deleteParams = ({ role = 'member', raw = storedProofs(2), index = 0, confirmed = false, expected, ...overrides } = {}) => ({
  workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID, actorMemberId: actor.member.id,
  reviewedProofDeletion: { userId: actor.userId, isAdmin: role === 'admin', expected: expected ?? proofContext({ raw, index, role, confirmed }) },
  ...overrides,
});
// Read order: workspace, actor, container, entry, contributor.
function scriptContext({ role = 'member', raw = storedProofs(2), confirmed = false, entry, container = containerRow(), actorRow, contributor } = {}) {
  db.mockResponses(...[workspaceRow(), actorRow ?? memberRow(role), container,
    entry === undefined ? proofEntryRow({ raw, role, confirmed }) : entry,
    contributor === undefined ? contributorRow(role) : contributor].map((data) => ({ data, error: null })));
}
const eqs = () => db.getCalls().filter((call) => call.method === 'eq' || call.method === 'is').map((call) => `${call.method}:${call.args.join('=')}`);

beforeEach(() => { db.reset(); });

describe('proof removal context', () => {
  it.each([
    ['a member on their own proof_uploaded entry', { role: 'member', index: 0 }],
    ['a member selecting the second proof', { role: 'member', index: 1 }],
    ['an admin on another member\'s entry', { role: 'admin', index: 1 }],
    ['an admin on a confirmed entry', { role: 'admin', index: 0, confirmed: true }],
  ])('returns the exact reviewed proof for %s, without storage paths', async (_label, options) => {
    const raw = storedProofs(2);
    scriptContext({ role: options.role, raw, confirmed: options.confirmed });
    const result = await ledger.getProofDeletionContext(caller(options));
    expect(result).toEqual(proofContext({ raw, ...options }));
    expect(result.proof).toEqual(proofContext({ raw, ...options }).proofs[options.index]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PROOF_PATH');
    expect(db.builder.update).not.toHaveBeenCalled();
  });

  it('allows removing the only proof and binds the empty remaining digest', async () => {
    const raw = storedProofs(1);
    scriptContext({ raw });
    const result = await ledger.getProofDeletionContext(caller());
    expect(result).toEqual(proofContext({ raw }));
    expect(result.remaining_proofs_digest).toBe(proofsDigest([]));
  });

  it('refuses a member on a confirmed entry or on someone else\'s entry', async () => {
    scriptContext({ confirmed: true });
    await expect(ledger.getProofDeletionContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    db.reset();
    scriptContext({ entry: proofEntryRow({ overrides: { contributor_id: DIFFERENT_ID, recorded_by: DIFFERENT_ID } }) });
    await expect(ledger.getProofDeletionContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    db.reset();
    scriptContext({ actorRow: memberRow('member') });
    await expect(ledger.getProofDeletionContext(caller({ role: 'admin' }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    ['a disputed entry', { entry: proofEntryRow({ role: 'admin', overrides: { status: 'disputed' } }), role: 'admin' }],
    ['a resolved entry', { entry: proofEntryRow({ role: 'admin', overrides: { status: 'resolved' } }), role: 'admin' }],
    ['an expense', { entry: proofEntryRow({ overrides: { entry_type: 'expense' } }) }],
    ['a crypto entry', { entry: proofEntryRow({ overrides: { is_crypto: true, payment_method: 'crypto' } }) }],
    ['a foreign-currency entry', { entry: proofEntryRow({ overrides: { original_currency: 'USD' } }) }],
    ['an archived container', { container: containerRow({ status: 'archived' }) }],
    ['unreviewable proof records', { raw: [{ url: 'x' }] }],
  ])('refuses %s', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getProofDeletionContext(caller({ role: options.role }))).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([2, 5, 9])('does not find a proof at index %i of two', async (index) => {
    scriptContext();
    await expect(ledger.getProofDeletionContext(caller({ index }))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([-1, 10, 1.5, '0'])('rejects an invalid proof index %j before any database access', async (index) => {
    await expect(ledger.getProofDeletionContext(caller({ index }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it('reads recurring contributions and does not find an entry outside the workspace and container', async () => {
    scriptContext({ container: recurringContainerRow(), entry: proofEntryRow({ overrides: { cycle_id: DIFFERENT_ID } }) });
    await expect(ledger.getProofDeletionContext(caller())).resolves.toMatchObject({ container_type: 'recurring', cycle_id: DIFFERENT_ID });
    db.reset();
    scriptContext({ entry: null });
    await expect(ledger.getProofDeletionContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${ENTRY_ID}`, `eq:workspace_id=${actor.workspace.id}`, `eq:container_id=${CONTAINER_ID}`]));
  });
});

describe('reviewed proof removal', () => {
  it.each([
    ['a member', { role: 'member', index: 0 }], ['a member removing the second proof', { role: 'member', index: 1 }],
    ['an admin on a confirmed entry', { role: 'admin', index: 0, confirmed: true }],
  ])('updates only the proofs array, conditioned on every reviewed field and the exact proofs (%s)', async (_label, options) => {
    const raw = storedProofs(2);
    const remaining = without(raw, options.index);
    scriptContext({ role: options.role, raw, confirmed: options.confirmed });
    db.mockNextResponse({ data: [proofEntryRow({ raw: remaining, role: options.role, confirmed: options.confirmed })], error: null });
    const result = await ledger.deleteReviewedProof(deleteParams({ ...options, raw }));
    expect(result.entry.proofs).toEqual(remaining);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.update).toHaveBeenCalledWith({ proofs: remaining }); // never status, amounts or files
    expect(eqs()).toEqual(expect.arrayContaining([
      `eq:status=${options.confirmed ? 'confirmed' : 'proof_uploaded'}`, `eq:proofs=${JSON.stringify(raw)}`,
      `eq:original_amount=5000.00`, 'is:corrects_entry_id=',
    ]));
    expect(db.builder.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['an added proof', () => ({ reviewed: storedProofs(2), current: storedProofs(3) })],
    ['a replaced proof file', () => ({ reviewed: storedProofs(2), current: storedProofs(2).map((p, i) => (i === 0 ? { ...p, url: `${p.url}.new` } : p)) })],
    ['a reordered list', () => ({ reviewed: storedProofs(2), current: [...storedProofs(2)].reverse() })],
  ])('rejects %s since review before any update', async (_label, build) => {
    const { reviewed, current } = build();
    scriptContext({ raw: current });
    await expect(ledger.deleteReviewedProof(deleteParams({ raw: reviewed }))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.update).not.toHaveBeenCalled();
  });

  it.each([
    ['the entry disputed', { entry: proofEntryRow({ overrides: { status: 'disputed' } }) }],
    ['the container archived', { container: containerRow({ status: 'archived' }) }],
    ['the container renamed', { container: containerRow({ name: 'Renamed', updated_at: '2026-11-15T00:00:00.000Z' }) }],
  ])('rejects a reviewed removal after %s, before any update', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.deleteReviewedProof(deleteParams())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-admin presenting an admin review', { reviewedProofDeletion: { userId: actor.userId, isAdmin: false, expected: proofContext({ role: 'admin' }) } }, 'FORBIDDEN'],
    ['another member', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['another entry', { entryId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['a malformed review', { reviewedProofDeletion: { userId: actor.userId, isAdmin: false, expected: { entry_id: ENTRY_ID } } }, 'VALIDATION_FAILED'],
    ['an extra review field', { reviewedProofDeletion: { userId: actor.userId, isAdmin: false, expected: proofContext(), force: true } }, 'VALIDATION_FAILED'],
    ['a proof that is not at the reviewed position', { reviewedProofDeletion: { userId: actor.userId, isAdmin: false,
      expected: proofContext({ overrides: { proof: proofContext({ index: 1 }).proof } }) } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(ledger.deleteReviewedProof(deleteParams(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it('reports an empty guarded UPDATE as changed since review', async () => {
    scriptContext();
    db.mockNextResponse({ data: [], error: null });
    await expect(ledger.deleteReviewedProof(deleteParams())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('treats a database error as unavailable and a lost connection as indeterminate', async () => {
    scriptContext();
    db.mockNextResponse({ data: null, error: { code: '40001', message: 'serialization' } });
    await expect(ledger.deleteReviewedProof(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_PROOF_DELETION_UNAVAILABLE' });
    db.reset();
    scriptContext();
    db.mockNextResponse({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(ledger.deleteReviewedProof(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_PROOF_DELETION_INDETERMINATE' });
  });

  it.each([
    ['more than one row', () => [proofEntryRow(), proofEntryRow()]],
    ['the original proofs still present', () => [proofEntryRow({ raw: storedProofs(2) })]],
    ['the wrong proof removed', () => [proofEntryRow({ raw: [storedProofs(2)[0]] })]],
    ['a changed status', () => [proofEntryRow({ raw: [storedProofs(2)[1]], overrides: { status: 'pending' } })]],
    ['a changed amount', () => [proofEntryRow({ raw: [storedProofs(2)[1]], overrides: { base_amount: 1 } })]],
    ['not an array', () => ({ id: ENTRY_ID })],
  ])('treats a returned update with %s as indeterminate', async (_label, rows) => {
    scriptContext();
    db.mockNextResponse({ data: rows(), error: null });
    await expect(ledger.deleteReviewedProof(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_PROOF_DELETION_INDETERMINATE', statusCode: 503 });
  });
});
