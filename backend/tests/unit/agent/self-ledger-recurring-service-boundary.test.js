// Real ledger service with scripted Supabase responses for recurring base-currency
// self contributions. Native transaction races need separate database integration.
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
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { context, OTHER_ID } = require('../../helpers/agent-proposal');
const {
  CONTAINER_ID, CYCLE_ID, ledgerContext, recurringLedgerContext, workspaceRow, ledgerMember,
  recurringContainerRow, containerRow, participantRow, cycleRow, ledgerArguments, recurringSubmittedEntry,
} = require('../../helpers/agent-ledger-proposal');
const db = require('../../../src/config/supabase').__mockInstance;
const actor = context();
const KEY = 'agent:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const actorCtx = {
  workspaceId: actor.workspace.id, actorUserId: actor.userId,
  actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test',
};

const callerParameters = (overrides = {}) => ({
  workspaceId: actor.workspace.id, containerId: CONTAINER_ID, callerId: actor.member.id,
  userId: actor.userId, isAdmin: false, cycleId: CYCLE_ID, ...overrides,
});

// Read order in the service: workspace, member, container, participant, cycle.
function scriptContext({ member = {}, container = {}, participant = {}, cycle = {}, cycleResponse } = {}) {
  db.mockResponses(
    ...[workspaceRow(), ledgerMember(member), recurringContainerRow(container), participantRow(participant)]
      .map((data) => ({ data, error: null })),
    cycleResponse ?? { data: cycle === null ? null : cycleRow(cycle), error: null },
  );
}

function submissionData(overrides = {}) {
  const args = ledgerArguments();
  return {
    entry_type: 'contribution', contributor_id: actor.member.id,
    original_amount: args.amount, original_currency: args.currency, base_amount: args.amount,
    payment_method: args.payment_method, note: args.note, cycle_id: CYCLE_ID, is_crypto: false, ...overrides,
  };
}

function createParameters(overrides = {}) {
  const isAdmin = overrides.isAdmin === true;
  return {
    workspaceId: actor.workspace.id, containerId: CONTAINER_ID, data: submissionData(), isAdmin,
    callerId: actor.member.id, force: false, idempotencyKey: KEY, actorDisplayName: actor.member.displayName, actorCtx,
    selfSubmission: { userId: actor.userId, expected: recurringLedgerContext({ member_role: isAdmin ? 'admin' : 'member' }) },
    ...overrides,
  };
}

const stored = (overrides = {}) => recurringSubmittedEntry({ idempotency_key: KEY, ...overrides });

function scriptInsert({ isAdmin = false, response = { data: stored(), error: null } } = {}) {
  const member = { role: isAdmin ? 'admin' : 'member' };
  scriptContext({ member });
  db.mockNextResponse({ data: null, error: null });
  scriptContext({ member });
  db.mockResponses(response, { data: [{ id: OTHER_ID }], error: null });
}

beforeEach(() => {
  db.reset();
  notification.send.mockResolvedValue();
  audit.log.mockResolvedValue();
});

describe('recurring self contribution context', () => {
  it('returns the exact open cycle of the selected recurring container', async () => {
    scriptContext();
    await expect(ledger.getSelfSubmissionContext(callerParameters())).resolves.toEqual(recurringLedgerContext());
  });

  it('queries the cycle by both its ID and the selected container', async () => {
    scriptContext();
    await ledger.getSelfSubmissionContext(callerParameters());
    const cycleCall = db.getCalls().find((call) => call.method === 'from' && call.args[0] === 'container_cycles');
    expect(cycleCall).toBeDefined();
    const eqs = db.getCalls().filter((call) => call.method === 'eq').map((call) => call.args.join('='));
    expect(eqs).toEqual(expect.arrayContaining([`id=${CYCLE_ID}`, `container_id=${CONTAINER_ID}`]));
  });

  it('requires an explicit cycle for a recurring container', async () => {
    scriptContext();
    await expect(ledger.getSelfSubmissionContext(callerParameters({ cycleId: undefined })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('rejects a cycle supplied for an event container', async () => {
    db.mockResponses(...[workspaceRow(), ledgerMember(), containerRow(), participantRow()].map((data) => ({ data, error: null })));
    await expect(ledger.getSelfSubmissionContext(callerParameters()))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('rejects a cycle that does not belong to the container', async () => {
    scriptContext({ cycle: null });
    await expect(ledger.getSelfSubmissionContext(callerParameters())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each(['upcoming', 'closed', 'skipped'])('rejects a %s cycle', async (status) => {
    scriptContext({ cycle: { status } });
    await expect(ledger.getSelfSubmissionContext(callerParameters()))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([
    ['inactive or proxy member', { member: null }],
    ['non-participant', { participant: null }],
    ['money tracking disabled', { participant: { money_enabled: false } }],
    ['inactive container', { container: { status: 'archived' } }],
    ['money-disabled container', { container: { enable_money: false } }],
  ])('rejects %s without reading a cycle', async (_name, changes) => {
    db.mockResponses(
      { data: workspaceRow(), error: null },
      { data: changes.member === null ? null : ledgerMember(), error: null },
      ...(changes.member === null ? [] : [{ data: recurringContainerRow(changes.container), error: null }]),
      ...(changes.member === null || changes.container ? [] : [{ data: changes.participant === null ? null : participantRow(changes.participant), error: null }]),
    );
    await expect(ledger.getSelfSubmissionContext(callerParameters())).rejects.toBeDefined();
    expect(db.getCalls().some((call) => call.method === 'from' && call.args[0] === 'container_cycles')).toBe(false);
  });

  it.each([
    ['malformed cycle row', { data: { id: CYCLE_ID }, error: null }],
    ['cycle read error', { data: null, error: { message: 'boom' } }],
    ['cycle of another container', { data: cycleRow({ container_id: OTHER_ID }), error: null }],
  ])('treats a %s as unavailable', async (_name, cycleResponse) => {
    scriptContext({ cycleResponse });
    await expect(ledger.getSelfSubmissionContext(callerParameters())).rejects.toMatchObject({ code: 'LEDGER_UNAVAILABLE' });
  });
});

describe('recurring self contribution creation', () => {
  it('inserts a pending entry linked to the reviewed cycle and audits the submission', async () => {
    scriptInsert();
    const result = await ledger.createEntry(createParameters());
    expect(result).toMatchObject({ idempotent: false, entry: { cycle_id: CYCLE_ID, status: 'pending', confirmed_at: null } });
    expect(db.builder.insert).toHaveBeenCalledWith(expect.objectContaining({
      cycle_id: CYCLE_ID, container_id: CONTAINER_ID, status: 'pending', confirmed_at: null, confirmed_by: null,
    }));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.LEDGER_SUBMITTED, targetId: stored().id }));
  });

  it('keeps an admin self contribution pending', async () => {
    scriptInsert({ isAdmin: true });
    const result = await ledger.createEntry(createParameters({ isAdmin: true }));
    expect(result.entry.status).toBe('pending');
    expect(db.builder.insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending', confirmed_by: null }));
  });

  it('rejects data whose cycle differs from the reviewed selection before any write', async () => {
    await expect(ledger.createEntry(createParameters({ data: submissionData({ cycle_id: OTHER_ID }) })))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ledger.createEntry(createParameters({ data: submissionData({ cycle_id: null }) })))
      .rejects.toBeDefined();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports a conflict and writes nothing when the cycle closed after review', async () => {
    scriptContext({ cycle: { status: 'closed' } });
    await expect(ledger.createEntry(createParameters())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports a conflict when the cycle dates changed after review', async () => {
    scriptContext({ cycle: { cycle_end: '2026-12-05' } });
    await expect(ledger.createEntry(createParameters())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('treats an inserted row linked to a different cycle as indeterminate', async () => {
    scriptInsert({ response: { data: stored({ cycle_id: OTHER_ID }), error: null } });
    await expect(ledger.createEntry(createParameters()))
      .rejects.toMatchObject({ code: 'LEDGER_SUBMISSION_INDETERMINATE' });
  });

  it('replays an existing key only when it carries the same cycle', async () => {
    db.mockResponses(
      ...[workspaceRow(), ledgerMember(), recurringContainerRow(), participantRow(), cycleRow()].map((data) => ({ data, error: null })),
      { data: stored(), error: null },
    );
    await expect(ledger.createEntry(createParameters())).resolves.toMatchObject({ idempotent: true });
    expect(db.builder.insert).not.toHaveBeenCalled();

    db.reset();
    db.mockResponses(
      ...[workspaceRow(), ledgerMember(), recurringContainerRow(), participantRow(), cycleRow()].map((data) => ({ data, error: null })),
      { data: stored({ cycle_id: null }), error: null },
    );
    await expect(ledger.createEntry(createParameters())).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
