// Real ledger service with scripted Supabase responses. Native transaction races
// and the unique-key behavior of a live database need separate integration runs.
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
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const { workspaceRow, ledgerMember, containerRow, participantRow, recurringContainerRow } = require('../../helpers/agent-ledger-proposal');
const { contributor } = require('../../helpers/agent-ledger-confirmation');
const {
  CONTAINER_ID, ENTRY_ID, CORRECTION_AMOUNT, CORRECTION_NOTE, correctionContext, correctionRow, sourceRow,
} = require('../../helpers/agent-ledger-correction');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const KEY = 'agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const caller = (overrides = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
  callerId: actor.member.id, userId: actor.userId, isAdmin: true, ...overrides });
const addParams = (overrides = {}) => ({
  workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
  data: { amount: CORRECTION_AMOUNT, note: CORRECTION_NOTE }, actorMemberId: actor.member.id, actorCtx,
  idempotencyKey: KEY, reviewedCorrection: { userId: actor.userId, isAdmin: true, expected: correctionContext() }, ...overrides,
});
// Read order: workspace, actor, container, entry, contributor, participant.
function scriptContext({ container = containerRow(), entry = sourceRow(), contributorRow = contributor(), participant = participantRow({ workspace_member_id: OTHER_ID }), workspace = workspaceRow(), admin = ledgerMember({ role: 'admin' }) } = {}) {
  const responses = [workspace, admin, container, entry, contributorRow, participant].map((data) => ({ data, error: null }));
  db.mockResponses(...responses);
}
const stored = (overrides = {}) => correctionRow({ idempotency_key: KEY, ...overrides });
const calls = (table) => db.getCalls().filter((call) => call.method === 'from' && call.args[0] === table);

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('correction context', () => {
  it('returns the exact reviewed confirmed source and eligibility', async () => {
    scriptContext();
    await expect(ledger.getCorrectionContext(caller())).resolves.toEqual(correctionContext());
    expect(db.builder.update).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('refuses a non-admin before any database access', async () => {
    await expect(ledger.getCorrectionContext(caller({ isAdmin: false }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    ['a pending source', { entry: sourceRow({ status: 'pending', confirmed_at: null, confirmed_by: null }) }],
    ['a proof-uploaded source', { entry: sourceRow({ status: 'proof_uploaded', confirmed_at: null, confirmed_by: null }) }],
    ['a disputed source', { entry: sourceRow({ status: 'disputed' }) }],
    ['a resolved source', { entry: sourceRow({ status: 'resolved' }) }],
    ['an expense', { entry: sourceRow({ entry_type: 'expense' }) }],
    ['a correction (no corrections of corrections)', { entry: sourceRow({ entry_type: 'correction', corrects_entry_id: DIFFERENT_ID }) }],
    ['a reversal', { entry: sourceRow({ entry_type: 'reversal' }) }],
    ['a crypto entry', { entry: sourceRow({ is_crypto: true, payment_method: 'crypto' }) }],
    ['a foreign-currency entry', { entry: sourceRow({ original_currency: 'USD' }) }],
    ['an entry whose base amount differs', { entry: sourceRow({ base_amount: 4000 }) }],
    ['an entry in a cycle', { entry: sourceRow({ cycle_id: DIFFERENT_ID }) }],
    ['a source without recorded confirmation', { entry: sourceRow({ confirmed_at: null }) }],
    ['a recurring container', { container: recurringContainerRow() }],
    ['an archived container', { container: containerRow({ status: 'archived' }) }],
    ['a container without money tracking', { container: containerRow({ enable_money: false }) }],
  ])('refuses %s', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getCorrectionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([
    ['a proxy contributor', { contributorRow: null }],
    ['a non-participant', { participant: null }],
    ['money tracking off for the contributor', { participant: participantRow({ workspace_member_id: OTHER_ID, money_enabled: false }) }],
  ])('refuses %s', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getCorrectionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('does not find an entry outside the workspace and container', async () => {
    scriptContext({ entry: null });
    await expect(ledger.getCorrectionContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const entryCall = calls('ledger_entries')[0];
    expect(entryCall).toBeDefined();
    const eqs = db.getCalls().filter((call) => call.method === 'eq').map((call) => call.args.join('='));
    expect(eqs).toEqual(expect.arrayContaining([`id=${ENTRY_ID}`, `workspace_id=${actor.workspace.id}`, `container_id=${CONTAINER_ID}`]));
  });

  it.each([
    ['malformed entry', { entry: { id: ENTRY_ID } }],
    ['entry of another container', { entry: sourceRow({ container_id: DIFFERENT_ID }) }],
  ])('treats a %s as unavailable', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getCorrectionContext(caller())).rejects.toMatchObject({ code: 'LEDGER_CORRECTION_UNAVAILABLE', statusCode: 503 });
  });
});

describe('reviewed correction creation', () => {
  it('records one additional positive confirmed correction linked to the source and audits it', async () => {
    db.mockNextResponse({ data: null, error: null }); // Replay lookup: none yet.
    scriptContext();
    db.mockNextResponse({ data: stored(), error: null });
    const result = await ledger.addReviewedCorrection(addParams());
    expect(result).toMatchObject({ idempotent: false, entry: { entry_type: 'correction', corrects_entry_id: ENTRY_ID, status: 'confirmed' } });
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).toHaveBeenCalledWith(expect.objectContaining({
      workspace_id: actor.workspace.id, container_id: CONTAINER_ID, entry_type: 'correction', contributor_id: OTHER_ID,
      original_amount: CORRECTION_AMOUNT, original_currency: 'NGN', base_amount: CORRECTION_AMOUNT, note: CORRECTION_NOTE,
      status: 'confirmed', recorded_by: actor.member.id, confirmed_by: actor.member.id, corrects_entry_id: ENTRY_ID,
      idempotency_key: KEY,
    }));
    expect(db.builder.update).not.toHaveBeenCalled(); // The original is never edited.
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CORRECTED, targetType: 'ledger_entry',
      targetId: ENTRY_ID, metadata: { correction_entry_id: stored().id } });
  });

  it('replays the stored correction without a second write or audit', async () => {
    db.mockNextResponse({ data: stored(), error: null });
    const result = await ledger.addReviewedCorrection(addParams());
    expect(result).toMatchObject({ idempotent: true, entry: { id: stored().id } });
    expect(db.client.from).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('refuses a key that belongs to a different or changed correction', async () => {
    db.mockNextResponse({ data: stored({ original_amount: 2000, base_amount: 2000 }), error: null });
    await expect(ledger.addReviewedCorrection(addParams())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['source disputed since review', { entry: sourceRow({ status: 'disputed' }) }, 'CONFLICT'],
    ['contributor money tracking turned off', { participant: participantRow({ workspace_member_id: OTHER_ID, money_enabled: false }) }, 'CONFLICT'],
    ['container renamed', { container: containerRow({ name: 'Renamed', updated_at: '2026-11-15T00:00:00.000Z' }) }, 'CONFLICT'],
    ['contributor renamed', { contributorRow: contributor({ display_name: 'Someone Else' }) }, 'CONFLICT'],
  ])('rejects a reviewed correction when the %s, before any write', async (_label, options, code) => {
    db.mockNextResponse({ data: null, error: null });
    scriptContext(options);
    await expect(ledger.addReviewedCorrection(addParams())).rejects.toMatchObject({ code });
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['non-admin', { reviewedCorrection: { userId: actor.userId, isAdmin: false, expected: correctionContext() } }, 'FORBIDDEN'],
    ['another admin', { reviewedCorrection: { userId: actor.userId, isAdmin: true, expected: correctionContext({ actor_member_id: OTHER_ID }) } }, 'FORBIDDEN'],
    ['another entry', { entryId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['a malformed key', { idempotencyKey: 'not-an-agent-key' }, 'VALIDATION_FAILED'],
    ['a negative amount', { data: { amount: '-5.00', note: CORRECTION_NOTE } }, 'VALIDATION_FAILED'],
    ['a zero amount', { data: { amount: '0.00', note: CORRECTION_NOTE } }, 'VALIDATION_FAILED'],
    ['a short note', { data: { amount: CORRECTION_AMOUNT, note: 'short' } }, 'VALIDATION_FAILED'],
    ['an extra field', { data: { amount: CORRECTION_AMOUNT, note: CORRECTION_NOTE, force: true } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(ledger.addReviewedCorrection(addParams(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('verifies a concurrent winner of the unique key instead of inserting twice', async () => {
    db.mockNextResponse({ data: null, error: null });
    scriptContext();
    db.mockResponses({ data: null, error: { code: '23505', message: 'duplicate key' } }, { data: stored(), error: null });
    await expect(ledger.addReviewedCorrection(addParams())).resolves.toMatchObject({ idempotent: true });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('keeps a database failure a plain unavailable error and a transport failure indeterminate', async () => {
    db.mockNextResponse({ data: null, error: null });
    scriptContext();
    db.mockNextResponse({ data: null, error: { code: '40001', message: 'serialization' } });
    await expect(ledger.addReviewedCorrection(addParams())).rejects.toMatchObject({ code: 'LEDGER_CORRECTION_UNAVAILABLE' });
    expect(audit.log).not.toHaveBeenCalled();

    db.reset();
    db.mockNextResponse({ data: null, error: null });
    scriptContext();
    db.mockNextResponse(undefined);
    const insertSpy = db.builder.single;
    insertSpy.mockImplementationOnce(() => Promise.reject(new Error('socket hang up')));
    await expect(ledger.addReviewedCorrection(addParams())).rejects.toMatchObject({ code: 'LEDGER_CORRECTION_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a different amount', { original_amount: 1600, base_amount: 1600 }],
    ['a different link', { corrects_entry_id: DIFFERENT_ID }],
    ['a pending status', { status: 'pending' }],
    ['a different recorder', { recorded_by: OTHER_ID }],
    ['a cycle', { cycle_id: DIFFERENT_ID }],
    ['a different key', { idempotency_key: 'agent:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }],
  ])('treats an inserted row with %s as indeterminate and writes no audit', async (_label, changes) => {
    db.mockNextResponse({ data: null, error: null });
    scriptContext();
    db.mockNextResponse({ data: stored(changes), error: null });
    await expect(ledger.addReviewedCorrection(addParams())).rejects.toMatchObject({ code: 'LEDGER_CORRECTION_INDETERMINATE', statusCode: 503 });
    expect(audit.log).not.toHaveBeenCalled();
  });
});
