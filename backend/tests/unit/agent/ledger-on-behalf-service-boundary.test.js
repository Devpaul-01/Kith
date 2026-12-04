// Real ledger service with scripted Supabase responses. The unique-key behavior and the
// ordering of the proxy action versus the entry under real failures need a live database.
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
const { workspaceRow, containerRow, recurringContainerRow, ledgerMember, participantRow } = require('../../helpers/agent-ledger-proposal');
const {
  CONTAINER_ID, PROXY_ID, OTHER_ID, ENTRY_NEW_ID, adminContext, onBehalfContext, onBehalfParameters, contributorRow, entryRow,
} = require('../../helpers/agent-on-behalf');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const ok = (data) => ({ data, error: null });
const caller = ({ proxy = false, ...overrides } = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID,
  contributorId: proxy ? PROXY_ID : OTHER_ID, callerId: actor.member.id, userId: actor.userId, ...overrides });
// Read order: workspace, actor, container, contributor, participant.
function scriptContext({ proxy = false, container = containerRow(), contributor, participant } = {}) {
  db.mockResponses(...[
    workspaceRow(), ledgerMember({ role: 'admin' }), container,
    contributor === undefined ? contributorRow({ proxy }) : contributor,
    participant === undefined ? participantRow({ workspace_member_id: proxy ? PROXY_ID : OTHER_ID }) : participant,
  ].map(ok));
}
const params = ({ proxy = false, overrides = {}, ...rest } = {}) => ({
  workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_NEW_ID, actorMemberId: actor.member.id, actorCtx,
  data: onBehalfParameters({ proxy }), reviewedOnBehalf: { userId: actor.userId, expected: onBehalfContext({ proxy }) },
  ...rest, ...overrides,
});
const eqs = () => db.getCalls().filter((call) => ['eq', 'is'].includes(call.method)).map((call) => `${call.method}:${call.args.join('=')}`);
const tables = () => db.client.from.mock.calls.map(([table]) => table);

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('on-behalf context', () => {
  it.each([[false], [true]])('returns the exact reviewed member (proxy=%s)', async (proxy) => {
    scriptContext({ proxy });
    await expect(ledger.getOnBehalfContext(caller({ proxy }))).resolves.toEqual(onBehalfContext({ proxy }));
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('refuses the admin as their own contributor before any database access', async () => {
    await expect(ledger.getOnBehalfContext(caller({ contributorId: actor.member.id }))).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it('refuses a non-admin before reading the container', async () => {
    db.mockResponses(ok(workspaceRow()), ok(null));
    await expect(ledger.getOnBehalfContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(tables()).toEqual(['workspaces', 'workspace_members']);
  });

  it('allows only the proxy\'s manager to record for a proxy member', async () => {
    scriptContext({ proxy: true, contributor: contributorRow({ proxy: true, overrides: { proxy_managed_by: DIFFERENT_ID } }) });
    await expect(ledger.getOnBehalfContext(caller({ proxy: true }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    db.reset();
    scriptContext({ proxy: true, contributor: contributorRow({ proxy: true, overrides: { proxy_managed_by: null } }) });
    await expect(ledger.getOnBehalfContext(caller({ proxy: true }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    ['a recurring container', { container: recurringContainerRow() }], ['an archived container', { container: containerRow({ status: 'archived' }) }],
    ['a container without money tracking', { container: containerRow({ enable_money: false }) }],
    ['an inactive or removed contributor', { contributor: null }], ['a non-participant', { participant: null }],
    ['money tracking off', { participant: participantRow({ workspace_member_id: OTHER_ID, money_enabled: false }) }],
  ])('refuses %s', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getOnBehalfContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('scopes the contributor lookup to the workspace, active and unremoved', async () => {
    scriptContext();
    await ledger.getOnBehalfContext(caller());
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${OTHER_ID}`, `eq:workspace_id=${actor.workspace.id}`, 'eq:is_active=true', 'is:deleted_at=']));
  });

  it.each([
    ['a contributor of another workspace', { contributor: contributorRow({ overrides: { workspace_id: DIFFERENT_ID } }) }],
    ['a malformed contributor', { contributor: { id: OTHER_ID } }],
  ])('treats %s as unavailable', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getOnBehalfContext(caller())).rejects.toMatchObject({ code: 'ON_BEHALF_UNAVAILABLE', statusCode: 503 });
  });
});

describe('reviewed on-behalf creation', () => {
  // replay lookup, then the context reads, then the recent-duplicate lookup
  const fresh = (proxy = false) => { db.mockNextResponse(ok(null)); scriptContext({ proxy }); db.mockNextResponse(ok(null)); };

  it('records one CONFIRMED entry for the member, writes no proxy action and audits', async () => {
    fresh();
    db.mockNextResponse(ok(entryRow()));
    const result = await ledger.createReviewedOnBehalfEntry(params());
    expect(result).toMatchObject({ idempotent: false, entry: { id: ENTRY_NEW_ID, status: 'confirmed' } });
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).toHaveBeenCalledWith(expect.objectContaining({
      id: ENTRY_NEW_ID, workspace_id: actor.workspace.id, container_id: CONTAINER_ID, cycle_id: null, entry_type: 'contribution',
      contributor_id: OTHER_ID, original_amount: '2500.00', original_currency: 'NGN', base_amount: '2500.00', payment_method: 'cash',
      is_crypto: false, idempotency_key: `agent:${ENTRY_NEW_ID}`, status: 'confirmed', recorded_by: actor.member.id,
      confirmed_by: actor.member.id }));
    expect(tables()).not.toContain('proxy_actions');
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CONFIRMED, targetType: 'ledger_entry', targetId: ENTRY_NEW_ID });
  });

  it('writes the proxy action first, then the entry, for a managed proxy', async () => {
    fresh(true);
    db.mockResponses(ok({ id: DIFFERENT_ID }), ok(entryRow({ proxy: true })));
    const result = await ledger.createReviewedOnBehalfEntry(params({ proxy: true }));
    expect(result.entry.contributor_id).toBe(PROXY_ID);
    const inserts = db.builder.insert.mock.calls.map(([row]) => row);
    expect(inserts[0]).toMatchObject({ workspace_id: actor.workspace.id, proxy_member_id: PROXY_ID, managed_by_id: actor.member.id,
      action_type: 'ledger_entry', target_id: ENTRY_NEW_ID, action_details: { amount: '2500.00', currency: 'NGN' } });
    expect(inserts[1]).toMatchObject({ id: ENTRY_NEW_ID, contributor_id: PROXY_ID });
    expect(tables().filter((t) => t === 'proxy_actions' || t === 'ledger_entries')).toEqual(['ledger_entries', 'ledger_entries', 'proxy_actions', 'ledger_entries']); // replay, duplicate guard, proxy action, entry
  });

  it('removes the proxy action when the entry insert fails definitively', async () => {
    fresh(true);
    db.mockResponses(ok({ id: DIFFERENT_ID }), { data: null, error: { code: '23503', message: 'fk' } }, ok(null));
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).rejects.toMatchObject({ code: 'ON_BEHALF_UNAVAILABLE' });
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${DIFFERENT_ID}`, `eq:target_id=${ENTRY_NEW_ID}`]));
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports indeterminate when the proxy cleanup also fails, and never audits', async () => {
    fresh(true);
    db.mockResponses(ok({ id: DIFFERENT_ID }), { data: null, error: { code: '23503', message: 'fk' } }, { data: null, error: { message: 'cleanup failed' } });
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).rejects.toMatchObject({ code: 'ON_BEHALF_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('writes no entry when the proxy action fails', async () => {
    fresh(true);
    db.mockNextResponse({ data: null, error: { message: 'boom' } });
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).rejects.toMatchObject({ code: 'ON_BEHALF_UNAVAILABLE' });
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('replays the stored entry without a second write, and requires the proxy action for a proxy', async () => {
    db.mockNextResponse(ok(entryRow()));
    await expect(ledger.createReviewedOnBehalfEntry(params())).resolves.toMatchObject({ idempotent: true });
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
    db.reset();
    db.mockResponses(ok(entryRow({ proxy: true })), ok({ id: DIFFERENT_ID }));
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).resolves.toMatchObject({ idempotent: true });
    db.reset();
    db.mockResponses(ok(entryRow({ proxy: true })), ok(null));
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).rejects.toMatchObject({ code: 'ON_BEHALF_INDETERMINATE' });
  });

  it('refuses a key owned by a different or changed entry', async () => {
    db.mockNextResponse(ok(entryRow({ overrides: { original_amount: 9, base_amount: 9 } })));
    await expect(ledger.createReviewedOnBehalfEntry(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['the contributor deactivated', { contributor: null }], ['money tracking turned off', { participant: participantRow({ workspace_member_id: OTHER_ID, money_enabled: false }) }],
    ['the container renamed', { container: containerRow({ name: 'Renamed', updated_at: '2026-11-15T00:00:00.000Z' }) }],
    ['the contributor renamed', { contributor: contributorRow({ overrides: { display_name: 'Someone Else' } }) }],
  ])('rejects the reviewed entry after %s, before any write', async (_label, options) => {
    db.mockNextResponse(ok(null));
    scriptContext(options);
    await expect(ledger.createReviewedOnBehalfEntry(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('refuses a second, separate recording of the same amount for the same member within the window', async () => {
    db.mockNextResponse(ok(null));
    scriptContext();
    db.mockNextResponse(ok({ id: DIFFERENT_ID })); // a recent entry with the same contributor and amount
    await expect(ledger.createReviewedOnBehalfEntry(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
    expect(eqs()).toEqual(expect.arrayContaining([`eq:contributor_id=${OTHER_ID}`, 'eq:original_amount=2500.00']));
  });

  it('does not run the duplicate guard for a replay of the same recording', async () => {
    db.mockNextResponse(ok(entryRow()));
    await expect(ledger.createReviewedOnBehalfEntry(params())).resolves.toMatchObject({ idempotent: true });
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it('verifies a concurrent winner of the unique key instead of inserting twice', async () => {
    fresh();
    db.mockResponses({ data: null, error: { code: '23505', message: 'duplicate' } }, ok(entryRow()));
    await expect(ledger.createReviewedOnBehalfEntry(params())).resolves.toMatchObject({ idempotent: true });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a lost connection on the entry insert as indeterminate (no cleanup guess)', async () => {
    fresh(true);
    db.mockResponses(ok({ id: DIFFERENT_ID }), { then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(ledger.createReviewedOnBehalfEntry(params({ proxy: true }))).rejects.toMatchObject({ code: 'ON_BEHALF_INDETERMINATE' });
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a different amount', { original_amount: 1, base_amount: 1 }], ['a pending status', { status: 'pending', confirmed_by: null, confirmed_at: null }],
    ['a different contributor', { contributor_id: DIFFERENT_ID }], ['a different recorder', { recorded_by: OTHER_ID }],
    ['a cycle', { cycle_id: DIFFERENT_ID }], ['crypto', { is_crypto: true }], ['a different key', { idempotency_key: 'agent:other' }],
  ])('treats an inserted row with %s as indeterminate and writes no audit', async (_label, changes) => {
    fresh();
    db.mockNextResponse(ok(entryRow({ overrides: changes })));
    await expect(ledger.createReviewedOnBehalfEntry(params())).rejects.toMatchObject({ code: 'ON_BEHALF_INDETERMINATE', statusCode: 503 });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['another workspace', { workspaceId: DIFFERENT_ID }, 'FORBIDDEN'], ['another container', { containerId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['another admin', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'], ['a malformed entry key', { entryId: 'x' }, 'VALIDATION_FAILED'],
    ['a foreign currency', { data: onBehalfParameters({ overrides: { currency: 'USD' } }) }, 'VALIDATION_FAILED'],
    ['another contributor in the data', { data: onBehalfParameters({ overrides: { contributor_id: DIFFERENT_ID } }) }, 'FORBIDDEN'],
    ['a negative amount', { data: onBehalfParameters({ overrides: { amount: '-1.00' } }) }, 'VALIDATION_FAILED'],
    ['an extra review field', { reviewedOnBehalf: { userId: actor.userId, expected: onBehalfContext(), force: true } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(ledger.createReviewedOnBehalfEntry(params({ overrides }))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
