// Real service boundary; row locking and the cycle/target writes inside apply_cycle_override_atomic need live integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember, containerRow } = require('../../helpers/agent-participant-addition');
const h = require('../../helpers/agent-cycle-override');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const PROPOSAL_ID = '99999999-9999-4999-8999-999999999999';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'cycle-override-boundary-test' };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, cycleId: h.CYCLE_ID,
  participantId: h.PARTICIPANT_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const countResponse = (count) => ({ data: null, count, error: null });
const partRow = (overrides = {}, member = {}) => ({ id: h.PARTICIPANT_ID, container_id: h.CONTAINER_ID, workspace_member_id: h.MEMBER_ID,
  role: null, notes: null, money_enabled: true, tasks_enabled: false, exclude_from_public: false, added_at: h.SET_AT,
  workspace_members: { display_name: 'Chika Okafor', is_proxy: false, role: 'member', is_active: true,
    workspace_id: actor.workspace.id, deleted_at: null, ...member }, ...overrides });
const workspaceRow = (overrides = {}) => ({ id: actor.workspace.id, base_currency: 'NGN', deleted_at: null, ...overrides });
const cycleRow = (overrides = {}) => ({ id: h.CYCLE_ID, container_id: h.CONTAINER_ID, cycle_number: 11, cycle_start: '2026-11-01',
  cycle_end: '2026-11-30', status: 'open', ...overrides });
const targetRow = (overrides = {}) => ({ id: h.TARGET_ID, container_participant_id: h.PARTICIPANT_ID, target_amount: 5000,
  target_currency: 'NGN', due_date: '2026-11-30', set_at: h.SET_AT, ...overrides });
const recurring = (overrides = {}) => containerRow({ container_type: 'recurring', name: 'Family savings pool', ...overrides });

// Read order: admin, workspace, container, cycle, cycle paid count, [participant, cycle target, member paid count].
const contextScript = (changes = {}, pool = false) => [
  response(adminMember(changes.admin)), response('workspace' in changes ? changes.workspace : workspaceRow(changes.ws)),
  response('container' in changes ? changes.container : recurring(changes.cont)), response('cycle' in changes ? changes.cycle : cycleRow(changes.cyc)),
  changes.cyclePaid ?? countResponse(0),
  ...(pool ? [] : [response('participant' in changes ? changes.participant : partRow(changes.row, changes.member)),
    response('target' in changes ? changes.target : targetRow(changes.stored)), changes.memberPaid ?? countResponse(0)]),
];
const scriptContext = (changes = {}, pool = false) => db.mockResponses(...contextScript(changes, pool));
const poolReviewed = (changes = {}, cycle = {}) => h.overrideContext(changes, cycle, null);
const reviewed = (changes = {}, cycle = {}, participant = {}) => h.overrideContext(changes, cycle, participant);
const writeArgs = (overrides = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, cycleId: h.CYCLE_ID,
  participantId: h.PARTICIPANT_ID, expected: reviewed(), parameters: h.adjustParameters(), actorCtx, proposalId: PROPOSAL_ID, ...overrides });
const poolArgs = (overrides = {}) => writeArgs({ participantId: null, expected: poolReviewed(), parameters: h.pauseParameters(), ...overrides });
const skipArgs = (overrides = {}) => writeArgs({ parameters: h.skipParameters(), ...overrides });
function scriptWrite(rpc = response(h.rpcAdjust()), changes = {}, pool = false) {
  scriptContext(changes, pool);
  db.mockNextRpcResponse(rpc);
}
function queries(table) {
  const calls = db.getCalls();
  return calls.flatMap((call, start) => {
    if (call.method !== 'from' || call.args[0] !== table) return [];
    const end = calls.findIndex((next, index) => index > start && next.method === 'from');
    return [calls.slice(start, end < 0 ? undefined : end)];
  });
}
function expectNoWrite() {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
}
beforeEach(() => { db.reset(); audit.log.mockReset().mockResolvedValue(); notification.send.mockReset(); });

describe('getCycleOverrideContext', () => {
  it('reads each scope once in order and returns the exact cycle, paid counts and current cycle target', async () => {
    scriptContext({ row: { user_id: OTHER_ID, secret: 'PRIVATE' }, cyclePaid: countResponse(3), memberPaid: countResponse(1) });
    await expect(participants.getCycleOverrideContext(caller())).resolves.toEqual(reviewed({}, { paid_entry_count: 3 }, { paid_entry_count: 1 }));
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['workspaces'], ['containers'], ['container_cycles'], ['ledger_entries'],
      ['container_participants'], ['contributor_targets'], ['ledger_entries']]);
    expect(queries('workspace_members')[0]).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'],
        ['is_active', true], ['is_proxy', false]].map((args) => ({ method: 'eq', args })), { method: 'is', args: ['deleted_at', null] }]));
    expect(queries('container_cycles')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.CYCLE_ID] }, { method: 'eq', args: ['container_id', h.CONTAINER_ID] }]));
    const [cycleCount, memberCount] = queries('ledger_entries');
    expect(cycleCount).toEqual(expect.arrayContaining([{ method: 'eq', args: ['cycle_id', h.CYCLE_ID] },
      { method: 'in', args: ['status', ['confirmed', 'resolved']] }]));
    expect(cycleCount).not.toEqual(expect.arrayContaining([{ method: 'eq', args: ['contributor_id', h.MEMBER_ID] }]));
    expect(memberCount).toEqual(expect.arrayContaining([{ method: 'eq', args: ['cycle_id', h.CYCLE_ID] },
      { method: 'eq', args: ['contributor_id', h.MEMBER_ID] }, { method: 'in', args: ['status', ['confirmed', 'resolved']] }]));
    expect(queries('contributor_targets')[0]).toEqual(expect.arrayContaining([{ method: 'eq', args: ['container_participant_id', h.PARTICIPANT_ID] },
      { method: 'eq', args: ['cycle_id', h.CYCLE_ID] }, { method: 'eq', args: ['is_current', true] }]));
    const selects = db.builder.select.mock.calls.map(([value]) => value).join(' ');
    expect(selects).not.toMatch(/\*|public_token|admin_notes|set_by/);
    expectNoWrite();
  });

  it('supports a pool-wide selection without reading any participant, target or member count', async () => {
    scriptContext({ cyclePaid: countResponse(2) }, true);
    await expect(participants.getCycleOverrideContext(caller({ participantId: null }))).resolves.toEqual(poolReviewed({}, { paid_entry_count: 2 }));
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['workspaces'], ['containers'], ['container_cycles'], ['ledger_entries']]);
    expectNoWrite();
  });

  it('defaults to a pool-wide selection and supports upcoming cycles and proxy participants', async () => {
    scriptContext({ cyc: { status: 'upcoming' } }, true);
    const { participantId, ...rest } = caller();
    await expect(participants.getCycleOverrideContext(rest)).resolves.toMatchObject({ participant: null, cycle: { status: 'upcoming' } });
    scriptContext({ member: { is_proxy: true } });
    await expect(participants.getCycleOverrideContext(caller())).resolves.toMatchObject({ participant: { selected_member_proxy: true } });
  });

  it('reports a stored foreign-currency or due-date-less target as stored', async () => {
    scriptContext({ stored: { target_currency: 'USD', target_amount: 12.5, due_date: null } });
    await expect(participants.getCycleOverrideContext(caller())).resolves.toMatchObject({
      participant: { current_target: h.cycleTarget({ target_currency: 'USD', target_amount: 12.5, due_date: null }) }, workspace_base_currency: 'NGN' });
  });

  it.each(['workspaceId', 'containerId', 'cycleId', 'participantId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(participants.getCycleOverrideContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    ['role', { role: 'member' }], ['inactive', { is_active: false }], ['proxy', { is_proxy: true }], ['deleted', { deleted_at: '2026-11-15T12:00:00.000Z' }],
    ['user', { user_id: OTHER_ID }], ['workspace', { workspace_id: OTHER_ID }],
  ])('denies an actual admin with changed %s', async (_label, admin) => {
    scriptContext({ admin });
    await expect(participants.getCycleOverrideContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoWrite();
  });

  it.each([
    ['a missing workspace', { workspace: null }, 'NOT_FOUND'], ['another workspace row', { ws: { id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a deleted workspace row', { ws: { deleted_at: '2026-11-15T12:00:00.000Z' } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['an unsupported base currency', { ws: { base_currency: 'XXX' } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a missing container', { container: null }, 'NOT_FOUND'], ['a wrong container', { cont: { id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['another workspace container', { cont: { workspace_id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['an event container', { cont: { container_type: 'event' } }, 'BUSINESS_RULE_VIOLATION'],
    ['an archived container', { cont: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a completed container', { cont: { status: 'completed' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a missing cycle', { cycle: null }, 'NOT_FOUND'], ['another cycle row', { cyc: { id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a cycle of another container', { cyc: { container_id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a closed cycle', { cyc: { status: 'closed' } }, 'BUSINESS_RULE_VIOLATION'], ['a skipped cycle', { cyc: { status: 'skipped' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a missing participant', { participant: null }, 'NOT_FOUND'], ['a participant of another container', { row: { container_id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a different participant id', { row: { id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a participant without money tracking', { row: { money_enabled: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['an inactive member', { member: { is_active: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['a deleted member', { member: { deleted_at: '2026-11-15T12:00:00.000Z' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a member of another workspace', { member: { workspace_id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a missing member join', { row: { workspace_members: null } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['no current cycle target', { target: null }, 'BUSINESS_RULE_VIOLATION'],
    ['a target of another participant', { stored: { container_participant_id: OTHER_ID } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a malformed stored amount', { stored: { target_amount: 'lots' } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['a non-positive stored amount', { stored: { target_amount: 0 } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
    ['an invalid stored timestamp', { stored: { set_at: 'nope' } }, 'CYCLE_OVERRIDE_UNAVAILABLE'],
  ])('denies or fails closed on %s', async (_label, changes, code) => {
    scriptContext(changes);
    await expect(participants.getCycleOverrideContext(caller())).rejects.toMatchObject({ code });
    expectNoWrite();
  });

  it.each([
    ['a missing cycle count', { cyclePaid: { data: null, error: null } }], ['a negative cycle count', { cyclePaid: countResponse(-1) }],
    ['a fractional cycle count', { cyclePaid: countResponse(1.5) }],
    ['a cycle count error', { cyclePaid: { data: null, count: 1, error: { message: 'PRIVATE_COUNT_ERROR' } } }],
    ['a missing member count', { memberPaid: { data: null, error: null } }], ['a negative member count', { memberPaid: countResponse(-1) }],
    ['a member count error', { memberPaid: { data: null, count: 1, error: { message: 'PRIVATE_COUNT_ERROR' } } }],
  ])('keeps %s unavailable', async (_label, changes) => {
    scriptContext(changes);
    await expect(participants.getCycleOverrideContext(caller())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7].flatMap((index) => [
    [index, { error: null }], [index, { data: contextScript()[index].data ?? [], error: { message: 'PRIVATE_READ_ERROR' } }],
  ]))('fails closed on malformed or failed read %s', async (index, result) => {
    db.mockResponses(...contextScript().slice(0, index), result);
    await expect(participants.getCycleOverrideContext(caller())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });
});

describe('applyReviewedCycleOverride guards', () => {
  it.each([
    { parameters: h.adjustParameters({ new_target: 0 }) }, { parameters: h.adjustParameters({ new_target: 1.005 }) },
    { parameters: { ...h.adjustParameters(), extra: 1 } }, { parameters: h.adjustParameters({ container_id: OTHER_ID }) },
    { parameters: h.adjustParameters({ cycle_id: OTHER_ID }) }, { parameters: h.adjustParameters({ participant_id: OTHER_ID }) },
    { parameters: h.adjustParameters({ participant_id: null }) }, { parameters: h.adjustParameters({ reason: '' }) },
    { parameters: h.adjustParameters({ new_target: 5000 }) }, { parameters: undefined },
    { expected: { ...reviewed(), extra: 1 } }, { expected: undefined }, { expected: reviewed({ container_type: 'event' }) },
    { containerId: OTHER_ID }, { cycleId: OTHER_ID }, { participantId: OTHER_ID }, { participantId: null }, { workspaceId: OTHER_ID },
    { actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }, { actorCtx: { ...actorCtx, workspaceId: OTHER_ID } },
    { actorCtx: { ...actorCtx, actorUserId: undefined } }, { proposalId: undefined },
  ])('rejects mismatched or malformed review %j before any access', async (changes) => {
    await expect(participants.applyReviewedCycleOverride(writeArgs(changes))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('rejects a foreign-currency adjustment with the business-rule error before any access', async () => {
    await expect(participants.applyReviewedCycleOverride(writeArgs({ parameters: h.adjustParameters({ new_currency: 'USD' }) })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('rejects rules broken by the reviewed snapshot itself before any access', async () => {
    await expect(participants.applyReviewedCycleOverride(poolArgs({ expected: poolReviewed({}, { paid_entry_count: 1 }) })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    await expect(participants.applyReviewedCycleOverride(skipArgs({ expected: reviewed({}, {}, { paid_entry_count: 1 }) })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    { cont: { updated_at: '2026-11-15T13:00:00.000Z' } }, { cont: { name: 'Renamed' } }, { cont: { status: 'archived' } },
    { cont: { container_type: 'event' } }, { ws: { base_currency: 'GBP' } }, { cyc: { status: 'upcoming' } }, { cyc: { status: 'closed' } },
    { cyc: { cycle_end: '2026-12-01' } }, { cyc: { cycle_number: 12 } }, { cycle: null }, { cyclePaid: countResponse(1) },
    { memberPaid: countResponse(1) }, { stored: { target_amount: 6000 } }, { stored: { target_currency: 'USD' } }, { stored: { due_date: null } },
    { stored: { id: OTHER_ID } }, { stored: { set_at: '2026-11-02T09:00:00.000Z' } }, { target: null }, { row: { money_enabled: false } },
    { member: { display_name: 'Renamed' } }, { member: { role: 'admin' } }, { member: { is_proxy: true } }, { member: { is_active: false } },
    { admin: { role: 'member' } }, { participant: null },
  ])('invalidates stale state %j before the write as a definite conflict', async (changes) => {
    scriptContext(changes);
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoWrite();
  });

  it('treats a stale pool-wide snapshot as a conflict too', async () => {
    scriptContext({ cyclePaid: countResponse(1) }, true);
    await expect(participants.applyReviewedCycleOverride(poolArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoWrite();
  });

  it('treats a failed pre-write read as a read failure, not a write claim', async () => {
    db.mockResponses(response(adminMember()), { error: null });
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
    expectNoWrite();
  });
});

describe('applyReviewedCycleOverride write and uncertain outcomes', () => {
  const rpcParams = (overrides = {}) => ({ p_workspace_id: actor.workspace.id, p_container_id: h.CONTAINER_ID, p_cycle_id: h.CYCLE_ID,
    p_override_type: 'adjust_target', p_member_id: h.MEMBER_ID, p_new_target: 7500.5, p_new_currency: 'NGN', p_reason: h.REASON,
    p_set_by: actor.member.id, p_expected_cycle_status: 'open', p_expected_target_id: h.TARGET_ID, ...overrides });
  const auditMetadata = (overrides = {}) => ({ container_id: h.CONTAINER_ID, override_type: 'adjust_target', participant_id: h.PARTICIPANT_ID,
    workspace_member_id: h.MEMBER_ID, new_target: 7500.5, new_currency: 'NGN', effect: 'member_target_replaced', agent_initiated: true,
    proposal_id: PROPOSAL_ID, override_id: h.OVERRIDE_ID, previous_target_id: h.TARGET_ID, new_target_id: h.NEW_TARGET_ID, ...overrides });

  it('adjusts through only the atomic RPC with the reviewed values and expected row identities, then audits as agent-initiated', async () => {
    scriptWrite();
    await expect(participants.applyReviewedCycleOverride(writeArgs())).resolves.toEqual(h.adjustAfter());
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(db.getRpcCalls()).toEqual([{ fnName: 'apply_cycle_override_atomic', params: rpcParams() }]);
    for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED, targetType: 'container_cycle',
      targetId: h.CYCLE_ID, required: true, metadata: auditMetadata() });
    expect(notification.send).not.toHaveBeenCalled();
  });

  it('skips a member with no amount, no currency and the expected target id', async () => {
    scriptWrite(response(h.rpcSkip()));
    await expect(participants.applyReviewedCycleOverride(skipArgs())).resolves.toEqual(h.skipAfter());
    expect(db.getRpcCalls()).toEqual([{ fnName: 'apply_cycle_override_atomic', params: rpcParams({
      p_override_type: 'skip_member', p_new_target: null, p_new_currency: null }) }]);
    expect(audit.log.mock.calls[0][0].metadata).toEqual(auditMetadata({ override_type: 'skip_member', new_target: null, new_currency: null,
      effect: 'member_target_removed', new_target_id: null }));
  });

  it('pauses a pool with no member, no target id and the reviewed cycle status', async () => {
    scriptWrite(response(h.rpcPause()), {}, true);
    await expect(participants.applyReviewedCycleOverride(poolArgs())).resolves.toEqual(h.pauseAfter());
    expect(db.getRpcCalls()).toEqual([{ fnName: 'apply_cycle_override_atomic', params: rpcParams({
      p_override_type: 'pause_pool', p_member_id: null, p_new_target: null, p_new_currency: null, p_expected_target_id: null }) }]);
    expect(db.client.from.mock.calls.filter(([table]) => ['container_cycles', 'pool_cycle_overrides', 'contributor_targets'].includes(table)).length).toBe(1);
    for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
    expect(audit.log.mock.calls[0][0]).toMatchObject({ targetType: 'container_cycle', targetId: h.CYCLE_ID, metadata: auditMetadata({
      override_type: 'pause_pool', participant_id: null, workspace_member_id: null, new_target: null, new_currency: null,
      effect: 'cycle_skipped_member_targets_kept', previous_target_id: null, new_target_id: null }) });
  });

  it('passes an upcoming cycle status to the RPC as the reviewed status', async () => {
    scriptWrite(response(h.rpcPause({ cycle: h.rpcCycleRow({ status: 'skipped' }) })), { cyc: { status: 'upcoming' } }, true);
    await expect(participants.applyReviewedCycleOverride(poolArgs({ expected: poolReviewed({}, { status: 'upcoming' }) })))
      .resolves.toEqual(h.pauseAfter({ cycle_status_before: 'upcoming' }));
    expect(db.getRpcCalls()[0].params).toMatchObject({ p_expected_cycle_status: 'upcoming' });
  });

  it.each([
    ['actor_not_admin', 'Workspace admin membership'], ['container_not_eligible', 'active recurring pool'], ['cycle_not_found', 'no longer exists'],
    ['cycle_changed', 'cycle changed'], ['cycle_has_paid_entries', 'cannot be paused'], ['participant_not_eligible', 'no longer eligible'],
    ['no_cycle_target', 'no longer has a target'], ['target_changed', 'target changed'], ['member_has_paid_entries', 'cannot be skipped'],
  ])('treats the RPC refusal %s as a definite conflict and writes no audit', async (reason, message) => {
    scriptWrite(response({ applied: false, reason }));
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(message) });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown refusal reason', response({ applied: false, reason: 'surprise' })], ['a refusal without a reason', response({ applied: false })],
    ['a prototype-name refusal reason', response({ applied: false, reason: 'toString' })],
    ['a database error', { data: null, error: { code: 'XX000', message: 'PRIVATE_ERROR' } }],
    ['a unique violation', { data: null, error: { code: '23505', message: 'duplicate key' } }],
    ['an invalid-argument exception', { data: null, error: { code: 'P0001', message: 'INVALID_OVERRIDE_ARGUMENTS' } }],
  ])('keeps %s unavailable without auditing', async (_label, result) => {
    scriptWrite(result);
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE', statusCode: 503 });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([['null data', response(null)], ['an array', response([h.rpcAdjust()])], ['malformed data', response({ applied: true, override: { id: h.OVERRIDE_ID } })],
    ['a base-target row instead of a cycle row', response(h.rpcAdjust({ new_target: h.rpcNewTarget({ cycle_id: null }) }))]])(
    'audits %s from a successful RPC as an unverified write without row ids', async (_label, result) => {
      scriptWrite(result);
      await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE', statusCode: 503 });
      expect(db.client.rpc).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ outcome: 'unverified' });
      expect(audit.log.mock.calls[0][0].metadata).not.toHaveProperty('override_id');
    });

  it.each([
    ['a different override type', h.rpcAdjust({ override: h.rpcOverrideRow({ override_type: 'skip_member' }) })],
    ['a different amount', h.rpcAdjust({ new_target: h.rpcNewTarget({ target_amount: 7500 }) })],
    ['a different currency', h.rpcAdjust({ new_target: h.rpcNewTarget({ target_currency: 'USD' }) })],
    ['a different due date', h.rpcAdjust({ new_target: h.rpcNewTarget({ due_date: '2027-01-01' }) })],
    ['a different author', h.rpcAdjust({ new_target: h.rpcNewTarget({ set_by: OTHER_ID }) })],
    ['a different reason', h.rpcAdjust({ override: h.rpcOverrideRow({ reason: 'other' }) })],
    ['another cycle', h.rpcAdjust({ cycle: h.rpcCycleRow({ id: OTHER_ID }) })],
    ['no replacement', h.rpcAdjust({ new_target: null })],
  ])('audits %s as an unverified write and leaves it indeterminate', async (_label, result) => {
    scriptWrite(response(result));
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE', statusCode: 503 });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({ required: true, action: AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED, targetType: 'container_cycle',
      metadata: { outcome: 'unverified', proposal_id: PROPOSAL_ID, override_id: h.OVERRIDE_ID } });
  });

  it.each([
    ['another writer already superseded the reviewed target', h.rpcAdjust({ previous_target: h.rpcPrevious({ id: OTHER_ID, target_amount: 9000 }) })],
    ['no superseded row although one was reviewed', h.rpcAdjust({ previous_target: null })],
  ])('audits a race where %s as unverified and never claims the reviewed change', async (_label, result) => {
    scriptWrite(response(result));
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ outcome: 'unverified', override_id: h.OVERRIDE_ID });
  });

  it('audits a pause whose cycle did not become skipped as unverified', async () => {
    scriptWrite(response(h.rpcPause({ cycle: h.rpcCycleRow({ status: 'open' }) })), {}, true);
    await expect(participants.applyReviewedCycleOverride(poolArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
    expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ outcome: 'unverified' });
  });

  it('still reports indeterminate when the unverified-write audit itself fails', async () => {
    scriptWrite(response(h.rpcAdjust({ new_target: h.rpcNewTarget({ target_amount: 1 }) })));
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
  });

  it('normalizes a thrown RPC as uncertain', async () => {
    scriptContext();
    db.client.rpc.mockImplementationOnce(() => { throw new Error('PRIVATE_TRANSPORT_ERROR'); });
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('keeps a failed required audit uncertain because the override was already written', async () => {
    scriptWrite();
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.applyReviewedCycleOverride(writeArgs())).rejects.toMatchObject({ code: 'CYCLE_OVERRIDE_UNAVAILABLE' });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
  });

  it('leaves the ordinary HTTP overrideCycle path available and unchanged', () => {
    expect(typeof participants.overrideCycle).toBe('function');
    expect(participants.overrideCycle.length).toBe(1);
  });
});
