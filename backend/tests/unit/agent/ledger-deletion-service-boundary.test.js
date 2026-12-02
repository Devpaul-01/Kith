// Real ledger service with scripted Supabase responses. The conditional DELETE's
// behavior under concurrent writers needs a live database to prove.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/storage.service', () => ({}));
jest.mock('../../../src/services/export.service', () => ({}));

const ledger = require('../../../src/services/ledger.service');
const audit = require('../../../src/services/audit.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { context } = require('../../helpers/agent-proposal');
const { workspaceRow, containerRow, recurringContainerRow, ledgerMember } = require('../../helpers/agent-ledger-proposal');
const {
  CONTAINER_ID, ENTRY_ID, storedProofs, proofsDigest, deletionContext, entryRow,
} = require('../../helpers/agent-ledger-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const memberRow = (role) => ledgerMember({ role });
const contributorRow = (role) => ({ id: role === 'admin' ? require('../../helpers/agent-proposal').OTHER_ID : actor.member.id,
  workspace_id: actor.workspace.id, display_name: role === 'admin' ? 'Emeka' : 'Adaeze' });
const caller = (role = 'member', overrides = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
  callerId: actor.member.id, userId: actor.userId, isAdmin: role === 'admin', ...overrides });
const deleteParams = ({ role = 'member', raw = [], expected, ...overrides } = {}) => ({
  workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID, actorMemberId: actor.member.id, actorCtx,
  reviewedDeletion: { userId: actor.userId, isAdmin: role === 'admin', expected: expected ?? deletionContext({ raw, role }) },
  ...overrides,
});
// Read order: workspace, actor, container, entry, contributor, disputes, corrections.
function scriptContext({ role = 'member', raw = [], entry, container = containerRow(), actorRow, contributor, dispute = null, correction = null } = {}) {
  db.mockResponses(...[
    workspaceRow(), actorRow ?? memberRow(role), container, entry === undefined ? entryRow({ raw, role }) : entry,
    contributor === undefined ? contributorRow(role) : contributor, dispute, correction,
  ].map((data) => ({ data, error: null })));
}
const eqs = () => db.getCalls().filter((call) => call.method === 'eq' || call.method === 'is').map((call) => `${call.method}:${call.args.join('=')}`);

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('deletion context', () => {
  it.each(['member', 'admin'])('returns the reviewed entry for a %s with no proofs', async (role) => {
    scriptContext({ role });
    await expect(ledger.getDeletionContext(caller(role))).resolves.toEqual(deletionContext({ role }));
    expect(db.builder.delete).not.toHaveBeenCalled();
  });

  it('projects attached proofs without storage paths and digests the exact stored array', async () => {
    const raw = storedProofs(2);
    scriptContext({ raw });
    const result = await ledger.getDeletionContext(caller());
    expect(result).toEqual(deletionContext({ raw }));
    expect(result.proofs_digest).toBe(proofsDigest(raw));
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PROOF_PATH');
  });

  it('reads recurring-container contributions too', async () => {
    scriptContext({ container: recurringContainerRow(), entry: entryRow({ overrides: { cycle_id: DIFFERENT_ID } }) });
    await expect(ledger.getDeletionContext(caller())).resolves.toMatchObject({ container_type: 'recurring', cycle_id: DIFFERENT_ID });
  });

  it('refuses a member deleting someone else\'s entry, and a role that no longer matches', async () => {
    scriptContext({ entry: entryRow({ overrides: { contributor_id: DIFFERENT_ID, recorded_by: DIFFERENT_ID } }) });
    await expect(ledger.getDeletionContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    db.reset();
    scriptContext({ actorRow: memberRow('member') });
    await expect(ledger.getDeletionContext(caller('admin'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    ['a confirmed entry', { status: 'confirmed', confirmed_at: '2026-11-14T12:02:00.000Z', confirmed_by: actor.member.id }],
    ['a disputed entry', { status: 'disputed' }], ['a resolved entry', { status: 'resolved' }],
    ['a reversed entry', { status: 'reversed' }], ['an expense', { entry_type: 'expense' }],
    ['a correction', { entry_type: 'correction', corrects_entry_id: DIFFERENT_ID }],
    ['a crypto entry', { is_crypto: true, payment_method: 'crypto' }],
    ['a foreign-currency entry', { original_currency: 'USD' }],
    ['an entry whose base amount differs', { base_amount: 4000 }],
  ])('refuses %s', async (_label, overrides) => {
    scriptContext({ entry: entryRow({ overrides }) });
    await expect(ledger.getDeletionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([
    ['an archived container', { container: containerRow({ status: 'archived' }) }],
    ['a container without money tracking', { container: containerRow({ enable_money: false }) }],
    ['a linked dispute', { dispute: { id: DIFFERENT_ID } }],
    ['a linked correction', { correction: { id: DIFFERENT_ID } }],
    ['unreviewable proof records', { raw: [{ url: 'x' }] }],
    ['too many proofs', { raw: storedProofs(11) }],
  ])('refuses %s', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getDeletionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('does not find an entry outside the workspace and container, and treats foreign rows as unavailable', async () => {
    scriptContext({ entry: null });
    await expect(ledger.getDeletionContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${ENTRY_ID}`, `eq:workspace_id=${actor.workspace.id}`, `eq:container_id=${CONTAINER_ID}`]));
    db.reset();
    scriptContext({ entry: entryRow({ overrides: { container_id: DIFFERENT_ID } }) });
    await expect(ledger.getDeletionContext(caller())).rejects.toMatchObject({ code: 'LEDGER_DELETION_UNAVAILABLE', statusCode: 503 });
  });
});

describe('reviewed deletion', () => {
  it.each(['member', 'admin'])('deletes with one statement conditioned on every reviewed field and the exact proofs (%s)', async (role) => {
    const raw = storedProofs(2);
    scriptContext({ role, raw });
    db.mockNextResponse({ data: [entryRow({ raw, role })], error: null });
    const result = await ledger.deleteReviewedEntry(deleteParams({ role, raw }));
    expect(result.entry.id).toBe(ENTRY_ID);
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(eqs()).toEqual(expect.arrayContaining([
      `eq:status=proof_uploaded`, `eq:proofs=${JSON.stringify(raw)}`, `eq:original_amount=5000.00`, `eq:entry_type=contribution`,
      `eq:is_crypto=false`, `is:cycle_id=`, `is:corrects_entry_id=`, `is:confirmed_at=`, `is:confirmed_by=`,
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_DELETED, targetType: 'ledger_entry',
      targetId: ENTRY_ID, metadata: { proof_records_deleted: 2 } });
  });

  it.each([
    ['an added proof', () => ({ reviewed: [], current: storedProofs(1) })],
    ['a removed proof', () => ({ reviewed: storedProofs(2), current: storedProofs(1) })],
  ])('rejects %s since review before any delete', async (_label, build) => {
    const { reviewed, current } = build();
    scriptContext({ raw: current });
    await expect(ledger.deleteReviewedEntry(deleteParams({ raw: reviewed }))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['the entry confirmed', { entry: entryRow({ overrides: { status: 'confirmed', confirmed_at: '2026-11-14T12:02:00.000Z', confirmed_by: actor.member.id } }) }],
    ['a dispute linked', { dispute: { id: DIFFERENT_ID } }],
    ['the container archived', { container: containerRow({ status: 'archived' }) }],
    ['the container renamed', { container: containerRow({ name: 'Renamed', updated_at: '2026-11-15T00:00:00.000Z' }) }],
  ])('rejects a reviewed deletion after %s, before any delete', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.deleteReviewedEntry(deleteParams())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-admin claiming admin review', { reviewedDeletion: { userId: actor.userId, isAdmin: false, expected: deletionContext({ role: 'admin' }) } }, 'FORBIDDEN'],
    ['another member', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['another entry', { entryId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['a malformed review', { reviewedDeletion: { userId: actor.userId, isAdmin: false, expected: { entry_id: ENTRY_ID } } }, 'VALIDATION_FAILED'],
    ['an extra review field', { reviewedDeletion: { userId: actor.userId, isAdmin: false, expected: deletionContext(), force: true } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(ledger.deleteReviewedEntry(deleteParams(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports an empty guarded DELETE as changed since review, without audit', async () => {
    scriptContext();
    db.mockNextResponse({ data: [], error: null });
    await expect(ledger.deleteReviewedEntry(deleteParams())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a database error as unavailable (nothing deleted) and a transport failure as indeterminate', async () => {
    scriptContext();
    db.mockNextResponse({ data: null, error: { code: '23503', message: 'foreign key' } });
    await expect(ledger.deleteReviewedEntry(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_DELETION_UNAVAILABLE' });
    db.reset();
    scriptContext();
    // A lost connection on the DELETE may have committed: indeterminate, never replayed.
    db.mockNextResponse({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(ledger.deleteReviewedEntry(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_DELETION_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['more than one row', () => [entryRow(), entryRow()]],
    ['a different amount', () => [entryRow({ overrides: { original_amount: 4999, base_amount: 4999 } })]],
    ['a different contributor', () => [entryRow({ overrides: { contributor_id: DIFFERENT_ID } })]],
    ['different proofs', () => [entryRow({ raw: storedProofs(1), overrides: { status: 'pending' } })]],
    ['a confirmed status', () => [entryRow({ overrides: { status: 'confirmed' } })]],
    ['not an array', () => ({ id: ENTRY_ID })],
  ])('treats a returned deletion with %s as indeterminate and writes no audit', async (_label, rows) => {
    scriptContext();
    db.mockNextResponse({ data: rows(), error: null });
    await expect(ledger.deleteReviewedEntry(deleteParams())).rejects.toMatchObject({ code: 'LEDGER_DELETION_INDETERMINATE', statusCode: 503 });
    expect(audit.log).not.toHaveBeenCalled();
  });
});
