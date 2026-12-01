// Real service queries with scripted Supabase outcomes. Postgres lock races
// and related-row eligibility still require live database integration.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/storage.service', () => ({}));
jest.mock('../../../src/services/export.service', () => ({}));

const ledger = require('../../../src/services/ledger.service');
const notification = require('../../../src/services/notification.service');
const audit = require('../../../src/services/audit.service');
const { ConflictError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const crypto = require('crypto');
const { projectEntryProofs, entryConfirmationExtendedContextSchema } = require('../../../src/validators/ledger.validator');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, PARTICIPANT_ID, ENTRY_ID, workspaceRow, ledgerMember, containerRow,
  participantRow, submittedEntry, recurringContainerRow, cycleRow, CYCLE_ID,
} = require('../../helpers/agent-ledger-proposal');
const db = require('../../../src/config/supabase').__mockInstance;
const actor = context();
actor.member.role = 'admin';
const CONTRIBUTOR_ID = OTHER_ID;
const CONTRIBUTOR_USER_ID = '55555555-5555-4555-8555-555555555555';
const DIFFERENT_ID = '66666666-6666-4666-8666-666666666666';
const EXECUTION_TIME = '2026-11-14T13:00:00.000Z';
const actorCtx = {
  workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'confirmation-test',
};


const PRIVATE_PATH = `workspaces/${actor.workspace.id}/proofs/${ENTRY_ID}/PRIVATE_PROOF_PATH.png`;
const rawProofs = (count = 1) => Array.from({ length: count }, (_value, index) => ({
  url: `${PRIVATE_PATH}.${index}`, name: `receipt-${index}.png`, size: 2048 + index, mime_type: 'image/png',
  uploaded_by: CONTRIBUTOR_ID, uploaded_at: '2026-11-14T12:05:00.000Z',
}));
const digestOf = (raw) => crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const safeProofs = (raw) => raw.map(({ url, ...rest }) => rest);

function storedEntry(overrides = {}) {
  return submittedEntry({ contributor_id: CONTRIBUTOR_ID, recorded_by: CONTRIBUTOR_ID, proofs: [], ...overrides });
}
function contributorRow(overrides = {}) {
  return ledgerMember({ id: CONTRIBUTOR_ID, user_id: CONTRIBUTOR_USER_ID, role: 'member', display_name: 'Bola', ...overrides });
}
function expectedContext({ raw = [], recurring = false, overrides = {} } = {}) {
  return {
    entry_id: ENTRY_ID, workspace_id: actor.workspace.id, container_id: CONTAINER_ID,
    contributor_id: CONTRIBUTOR_ID, entry_type: 'contribution',
    original_amount: '5000.00', original_currency: 'NGN', base_amount: '5000.00',
    payment_method: 'bank_transfer', note: 'Family groceries', cycle_id: recurring ? CYCLE_ID : null, is_crypto: false,
    proofs: safeProofs(raw), proofs_digest: digestOf(raw), status: raw.length ? 'proof_uploaded' : 'pending',
    corrects_entry_id: null, recorded_by: CONTRIBUTOR_ID, recorded_at: '2026-11-14T12:01:00.000Z',
    confirmed_at: null, confirmed_by: null,
    base_currency: 'NGN', container_name: recurring ? 'Monthly dues' : 'Family groceries',
    container_type: recurring ? 'recurring' : 'event', container_status: 'active', enable_money: true,
    container_updated_at: '2026-11-14T12:00:00.000Z', actor_member_id: actor.member.id, member_role: 'admin',
    contributor_display_name: 'Bola', contributor_role: 'member', participant_id: PARTICIPANT_ID, money_enabled: true,
    cycle_number: recurring ? 3 : null, cycle_start: recurring ? '2026-11-01' : null,
    cycle_end: recurring ? '2026-11-30' : null, cycle_status: recurring ? 'open' : null, ...overrides,
  };
}
function caller(overrides = {}) {
  return { workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
    callerId: actor.member.id, userId: actor.userId, isAdmin: true, ...overrides };
}
function parameters({ expected = expectedContext(), ...overrides } = {}) {
  return { workspaceId: actor.workspace.id, containerId: CONTAINER_ID, entryId: ENTRY_ID,
    actorMemberId: actor.member.id, actorCtx,
    reviewedConfirmation: { userId: actor.userId, isAdmin: true, expected }, ...overrides };
}
function confirmedRow(raw, overrides = {}) {
  return storedEntry({
    proofs: raw, status: 'confirmed', confirmed_at: EXECUTION_TIME, confirmed_by: actor.member.id, ...overrides,
  });
}
// Read order: workspace, actor, container, entry, contributor, participant, [cycle].
function scriptContext({ raw = [], recurring = false, entry = {}, container = {}, cycle = {}, cycleResponse, entryStatus } = {}) {
  const status = entryStatus ?? (raw.length ? 'proof_uploaded' : 'pending');
  const responses = [
    workspaceRow(), ledgerMember({ role: 'admin' }),
    recurring ? recurringContainerRow(container) : containerRow(container),
    storedEntry({ proofs: raw, status, cycle_id: recurring ? CYCLE_ID : null, ...entry }),
    contributorRow(), participantRow({ workspace_member_id: CONTRIBUTOR_ID }),
  ].map((data) => ({ data, error: null }));
  if (recurring) responses.push(cycleResponse ?? { data: cycle === null ? null : cycleRow(cycle), error: null });
  db.mockResponses(...responses);
}
function queries(table) {
  const calls = db.getCalls();
  return calls.flatMap((call, start) => {
    if (call.method !== 'from' || call.args[0] !== table) return [];
    const end = calls.findIndex((next, index) => index > start && next.method === 'from');
    return [calls.slice(start, end < 0 ? undefined : end)];
  });
}
function expectNoEffects() {
  expect(notification.send).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
}
function expectNoMutation() {
  expect(db.builder.update).not.toHaveBeenCalled();
  expect(db.builder.insert).not.toHaveBeenCalled();
  expect(db.builder.delete).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expectNoEffects();
}

beforeEach(() => {
  db.reset();
  notification.send.mockResolvedValue();
  audit.log.mockResolvedValue();
  jest.useFakeTimers();
  jest.setSystemTime(new Date(EXECUTION_TIME));
});
afterEach(() => jest.useRealTimers());

describe('extended confirmation context', () => {
  it('projects proof records without storage paths and binds the exact stored state by digest', async () => {
    const raw = rawProofs(2);
    scriptContext({ raw });
    const context = await ledger.getEntryConfirmationContext(caller());
    expect(context).toEqual(expectedContext({ raw }));
    expect(context.status).toBe('proof_uploaded');
    expect(context.proofs).toHaveLength(2);
    expect(JSON.stringify(context)).not.toContain('PRIVATE_PROOF_PATH');
    expect(JSON.stringify(context)).not.toContain('"url"');
    expect(entryConfirmationExtendedContextSchema.safeParse(context).success).toBe(true);
    expectNoMutation();
  });

  it('returns a recurring pending contribution with its open cycle', async () => {
    scriptContext({ recurring: true });
    await expect(ledger.getEntryConfirmationContext(caller())).resolves.toEqual(expectedContext({ recurring: true }));
    const cycleQuery = queries('container_cycles')[0];
    expect(cycleQuery).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', CYCLE_ID] }, { method: 'eq', args: ['container_id', CONTAINER_ID] },
    ]));
  });

  it('returns a recurring proof-uploaded contribution carrying both proofs and cycle', async () => {
    const raw = rawProofs(1);
    scriptContext({ recurring: true, raw });
    await expect(ledger.getEntryConfirmationContext(caller())).resolves.toEqual(expectedContext({ recurring: true, raw }));
  });

  it('keeps the original shape for a proof-free pending event contribution', async () => {
    scriptContext();
    const context = await ledger.getEntryConfirmationContext(caller());
    expect(context).not.toHaveProperty('proofs_digest');
    expect(context.proofs).toEqual([]);
  });

  it.each([
    ['closed', { status: 'closed' }], ['upcoming', { status: 'upcoming' }], ['skipped', { status: 'skipped' }],
  ])('rejects a recurring contribution in a %s cycle', async (_label, cycle) => {
    scriptContext({ recurring: true, cycle });
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expectNoMutation();
  });

  it('rejects a recurring contribution without a cycle before reading one', async () => {
    scriptContext({ recurring: true, entry: { cycle_id: null } });
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(queries('container_cycles')).toEqual([]);
  });

  it('rejects a cycle that is not in the container and treats a foreign row as unavailable', async () => {
    scriptContext({ recurring: true, cycle: null });
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    db.reset();
    scriptContext({ recurring: true, cycle: { container_id: DIFFERENT_ID } });
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'LEDGER_CONFIRMATION_UNAVAILABLE' });
  });

  it('rejects an event contribution that claims a cycle', async () => {
    scriptContext({ entry: { cycle_id: CYCLE_ID } });
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(queries('container_cycles')).toEqual([]);
  });

  it.each([
    ['pending with proofs', { raw: rawProofs(1), entryStatus: 'pending' }],
    ['proof-uploaded without proofs', { raw: [], entryStatus: 'proof_uploaded' }],
    ['too many proofs', { raw: rawProofs(11) }],
    ['malformed proof metadata', { raw: [{ url: PRIVATE_PATH, name: 'x' }] }],
    ['proof without a path', { raw: [{ ...rawProofs(1)[0], url: '' }] }],
    ['disputed with proofs', { raw: rawProofs(1), entryStatus: 'disputed' }],
    ['crypto', { raw: rawProofs(1), entry: { is_crypto: true } }],
    ['foreign currency', { raw: rawProofs(1), entry: { original_currency: 'USD' } }],
    ['expense', { raw: rawProofs(1), entry: { entry_type: 'expense' } }],
  ])('rejects %s before reading contributor details', async (_label, options) => {
    scriptContext(options);
    await expect(ledger.getEntryConfirmationContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(queries('workspace_members')).toHaveLength(1);
    expectNoMutation();
  });
});

describe('extended reviewed confirmation', () => {
  it('conditions the UPDATE on the exact stored proofs and status, then keeps domain effects', async () => {
    const raw = rawProofs(2);
    scriptContext({ raw });
    db.mockNextResponse({ data: confirmedRow(raw), error: null });
    const result = await ledger.confirmEntry(parameters({ expected: expectedContext({ raw }) }));
    expect(result.status).toBe('confirmed');
    expect(db.builder.update).toHaveBeenCalledWith({ status: 'confirmed', confirmed_at: EXECUTION_TIME, confirmed_by: actor.member.id });
    expect(queries('ledger_entries')[1]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['proofs', JSON.stringify(raw)] }, { method: 'eq', args: ['status', 'proof_uploaded'] },
      { method: 'eq', args: ['id', ENTRY_ID] }, { method: 'eq', args: ['container_id', CONTAINER_ID] },
      { method: 'is', args: ['cycle_id', null] },
    ]));
    expect(notification.send).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CONFIRMED,
      targetType: 'ledger_entry', targetId: ENTRY_ID });
  });

  it('conditions a recurring confirmation on the reviewed cycle as well', async () => {
    scriptContext({ recurring: true });
    db.mockNextResponse({ data: confirmedRow([], { cycle_id: CYCLE_ID }), error: null });
    await ledger.confirmEntry(parameters({ expected: expectedContext({ recurring: true }) }));
    expect(queries('ledger_entries')[1]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['cycle_id', CYCLE_ID] }, { method: 'eq', args: ['proofs', '[]'] },
    ]));
    expect(notification.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an added proof', () => ({ reviewed: rawProofs(1), current: rawProofs(2) })],
    ['a removed proof', () => ({ reviewed: rawProofs(2), current: rawProofs(1) })],
    ['a replaced proof file', () => ({ reviewed: rawProofs(1),
      current: [{ ...rawProofs(1)[0], url: `${PRIVATE_PATH}.replaced` }] })],
    ['proofs appearing on a proof-free review', () => ({ reviewed: [], current: rawProofs(1) })],
  ])('rejects %s since review before UPDATE and side effects', async (_label, build) => {
    const { reviewed, current } = build();
    scriptContext({ raw: current });
    await expect(ledger.confirmEntry(parameters({ expected: expectedContext({ raw: reviewed }) })))
      .rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expectNoMutation();
  });

  it.each([
    ['cycle closed', { cycle: { status: 'closed' } }],
    ['cycle dates changed', { cycle: { cycle_end: '2026-12-05' } }],
    ['cycle number changed', { cycle: { cycle_number: 4 } }],
    ['container renamed', { container: { name: 'Renamed dues' } }],
  ])('rejects a recurring card when the %s since review', async (_label, changes) => {
    scriptContext({ recurring: true, ...changes });
    await expect(ledger.confirmEntry(parameters({ expected: expectedContext({ recurring: true }) })))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoMutation();
  });

  it('reports an empty guarded UPDATE as not applied, without notification or audit', async () => {
    const raw = rawProofs(1);
    scriptContext({ raw });
    db.mockNextResponse({ data: null, error: null });
    await expect(ledger.confirmEntry(parameters({ expected: expectedContext({ raw }) })))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoEffects();
  });

  it('treats a confirmed row whose proofs differ from the reviewed ones as unverifiable', async () => {
    const raw = rawProofs(1);
    scriptContext({ raw });
    db.mockNextResponse({ data: confirmedRow(rawProofs(2)), error: null });
    await expect(ledger.confirmEntry(parameters({ expected: expectedContext({ raw }) })))
      .rejects.toMatchObject({ code: 'LEDGER_CONFIRMATION_UNAVAILABLE', statusCode: 503 });
    expectNoEffects();
  });

  it('rejects an extended card whose proofs and digest disagree with a non-admin or malformed shape', async () => {
    await expect(ledger.confirmEntry(parameters({ expected: expectedContext({ overrides: { proofs_digest: 'not-a-digest' } }) })))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ledger.confirmEntry(parameters({ expected: { ...expectedContext(), proofs: [{ url: PRIVATE_PATH }] } })))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoMutation();
  });
});

describe('proof projection helper', () => {
  it('drops storage paths and digests the exact stored array', () => {
    const raw = rawProofs(2);
    const projected = projectEntryProofs(raw);
    expect(projected.proofs).toEqual(safeProofs(raw));
    expect(projected.proofs_digest).toBe(digestOf(raw));
    expect(JSON.stringify(projected)).not.toContain('PRIVATE_PROOF_PATH');
  });

  it.each([null, undefined, 'x', [{}], [{ ...rawProofs(1)[0], size: -1 }], Array(11).fill(rawProofs(1)[0])])(
    'refuses to project unreviewable proofs: %j', (value) => {
      expect(projectEntryProofs(value)).toBeNull();
    });
});
