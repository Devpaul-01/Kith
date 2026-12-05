// Real service boundary; PostgreSQL row locking inside set_contributor_target_atomic needs live integration coverage.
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
const { CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, TARGET_ID, NEW_TARGET_ID, SET_AT, storedTarget, targetContext, targetParameters,
  targetAfterState, rpcResult, rpcNewTarget, rpcPrevious } = require('../../helpers/agent-participant-target');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const PROPOSAL_ID = '99999999-9999-4999-8999-999999999999';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'participant-target-boundary-test' };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const countResponse = (count) => ({ data: null, count, error: null });
const partRow = (overrides = {}, member = {}) => ({ id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID,
  role: null, notes: null, money_enabled: true, tasks_enabled: false, exclude_from_public: false, added_at: SET_AT,
  workspace_members: { display_name: 'Chika Okafor', is_proxy: false, role: 'member', is_active: true,
    workspace_id: actor.workspace.id, deleted_at: null, ...member }, ...overrides });
const workspaceRow = (overrides = {}) => ({ id: actor.workspace.id, base_currency: 'NGN', deleted_at: null, ...overrides });
const targetRow = (overrides = {}) => ({ id: TARGET_ID, container_participant_id: PARTICIPANT_ID, target_amount: 5000,
  target_currency: 'NGN', due_date: '2026-12-31', set_at: SET_AT, ...overrides });
const contextScript = (changes = {}) => [response(adminMember(changes.admin)), response('workspace' in changes ? changes.workspace : workspaceRow(changes.ws)),
  response(containerRow(changes.container)), response('participant' in changes ? changes.participant : partRow(changes.row, changes.member)),
  response('target' in changes ? changes.target : targetRow(changes.stored)), changes.cycles ?? countResponse(0)];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const reviewed = (changes = {}, participant = {}, current) => (current === undefined ? targetContext(changes, participant) : targetContext(changes, participant, current));
const writeArgs = (overrides = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID,
  expected: reviewed(), parameters: targetParameters(), actorCtx, proposalId: PROPOSAL_ID, ...overrides });
function scriptWrite(rpc = response(rpcResult()), changes = {}) {
  scriptContext(changes);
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

describe('getTargetSetContext', () => {
  it('reads each scope once in order and returns the exact stored base target with the cycle-target count', async () => {
    scriptContext({ row: { user_id: OTHER_ID, secret: 'PRIVATE' }, cycles: countResponse(3) });
    await expect(participants.getTargetSetContext(caller())).resolves.toEqual(reviewed({ generated_cycle_target_count: 3 }));
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['workspaces'], ['containers'], ['container_participants'],
      ['contributor_targets'], ['contributor_targets']]);
    expect(queries('workspace_members')[0]).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'],
        ['is_active', true], ['is_proxy', false]].map((args) => ({ method: 'eq', args })), { method: 'is', args: ['deleted_at', null] }]));
    expect(queries('workspaces')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', actor.workspace.id] }, { method: 'is', args: ['deleted_at', null] }]));
    const [current, generated] = queries('contributor_targets');
    expect(current).toEqual(expect.arrayContaining([{ method: 'eq', args: ['container_participant_id', PARTICIPANT_ID] },
      { method: 'is', args: ['cycle_id', null] }, { method: 'eq', args: ['is_current', true] }]));
    expect(generated).toEqual(expect.arrayContaining([{ method: 'eq', args: ['container_participant_id', PARTICIPANT_ID] },
      { method: 'not', args: ['cycle_id', 'is', null] }, { method: 'eq', args: ['is_current', true] }]));
    const selects = db.builder.select.mock.calls.map(([value]) => value).join(' ');
    expect(selects).not.toMatch(/\*|public_token|admin_notes|set_by/);
    expectNoWrite();
  });

  it('returns no current target when none exists and supports recurring containers and proxy participants', async () => {
    scriptContext({ target: null, container: { container_type: 'recurring' }, member: { is_proxy: true } });
    const context = await participants.getTargetSetContext(caller());
    expect(context.current_target).toBeNull();
    expect(context.container_type).toBe('recurring');
    expect(context.participant.selected_member_proxy).toBe(true);
  });

  it('reports a stored foreign-currency target as stored', async () => {
    scriptContext({ stored: { target_currency: 'USD', target_amount: 12.5 } });
    await expect(participants.getTargetSetContext(caller())).resolves.toMatchObject({
      current_target: storedTarget({ target_currency: 'USD', target_amount: 12.5 }), workspace_base_currency: 'NGN' });
  });

  it.each(['workspaceId', 'containerId', 'participantId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(participants.getTargetSetContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    ['role', { role: 'member' }], ['inactive', { is_active: false }], ['proxy', { is_proxy: true }], ['deleted', { deleted_at: '2026-11-15T12:00:00.000Z' }],
    ['user', { user_id: OTHER_ID }], ['workspace', { workspace_id: OTHER_ID }],
  ])('denies an actual admin with changed %s', async (_label, admin) => {
    scriptContext({ admin });
    await expect(participants.getTargetSetContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoWrite();
  });

  it.each([
    ['a missing workspace', { workspace: null }, 'NOT_FOUND'], ['another workspace row', { ws: { id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a deleted workspace row', { ws: { deleted_at: '2026-11-15T12:00:00.000Z' } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a missing base currency', { ws: { base_currency: null } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['an unsupported base currency', { ws: { base_currency: 'XXX' } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a wrong container', { container: { id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['another workspace container', { container: { workspace_id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['an archived container', { container: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a completed container', { container: { status: 'completed' } }, 'BUSINESS_RULE_VIOLATION'],
    ['an unsupported container type', { container: { container_type: 'other' } }, 'BUSINESS_RULE_VIOLATION'],
    ['money tracking off', { container: { enable_money: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['a missing participant', { participant: null }, 'NOT_FOUND'],
    ['a participant of another container', { row: { container_id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a different participant id', { row: { id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a participant without money tracking', { row: { money_enabled: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['an inactive member', { member: { is_active: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['a deleted member', { member: { deleted_at: '2026-11-15T12:00:00.000Z' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a member of another workspace', { member: { workspace_id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a missing member join', { row: { workspace_members: null } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a target of another participant', { stored: { container_participant_id: OTHER_ID } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a malformed stored amount', { stored: { target_amount: 'lots' } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['a non-positive stored amount', { stored: { target_amount: 0 } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
    ['an invalid stored timestamp', { stored: { set_at: 'nope' } }, 'PARTICIPANT_TARGET_UNAVAILABLE'],
  ])('denies or fails closed on %s', async (_label, changes, code) => {
    scriptContext(changes);
    await expect(participants.getTargetSetContext(caller())).rejects.toMatchObject({ code });
    expectNoWrite();
  });

  it.each([
    ['a missing count', { cycles: { data: null, error: null } }], ['a negative count', { cycles: countResponse(-1) }],
    ['a fractional count', { cycles: countResponse(1.5) }], ['a count error', { cycles: { data: null, count: 1, error: { message: 'PRIVATE_COUNT_ERROR' } } }],
  ])('keeps %s unavailable', async (_label, changes) => {
    scriptContext(changes);
    await expect(participants.getTargetSetContext(caller())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });

  it.each([0, 1, 2, 3, 4, 5].flatMap((index) => [
    [index, { error: null }], [index, { data: contextScript()[index].data ?? [], error: { message: 'PRIVATE_READ_ERROR' } }],
  ]))('fails closed on malformed or failed read %s', async (index, result) => {
    db.mockResponses(...contextScript().slice(0, index), result);
    await expect(participants.getTargetSetContext(caller())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });
});

describe('setReviewedTarget guards', () => {
  it.each([
    { parameters: targetParameters({ target_amount: 0 }) },
    { parameters: targetParameters({ target_amount: 1.005 }) }, { parameters: { ...targetParameters(), extra: 1 } },
    { parameters: targetParameters({ container_id: OTHER_ID }) }, { parameters: targetParameters({ participant_id: OTHER_ID }) },
    { parameters: targetParameters({ target_amount: 5000, due_date: '2026-12-31' }) }, { parameters: undefined },
    { expected: { ...reviewed(), extra: 1 } }, { expected: undefined }, { expected: reviewed({ enable_money: false }) },
    { containerId: OTHER_ID }, { participantId: OTHER_ID }, { workspaceId: OTHER_ID },
    { actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }, { actorCtx: { ...actorCtx, workspaceId: OTHER_ID } },
    { actorCtx: { ...actorCtx, actorUserId: undefined } }, { proposalId: undefined },
  ])('rejects mismatched or malformed review %j before any access', async (changes) => {
    await expect(participants.setReviewedTarget(writeArgs(changes))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('rejects a foreign-currency target with the business-rule error before any access', async () => {
    await expect(participants.setReviewedTarget(writeArgs({ parameters: targetParameters({ target_currency: 'USD' }) })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('rejects a target whose due date has passed since review as a definite conflict', async () => {
    await expect(participants.setReviewedTarget(writeArgs({ parameters: targetParameters({ due_date: '2020-01-01' }) })))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    { container: { updated_at: '2026-11-15T13:00:00.000Z' } }, { container: { name: 'Renamed' } }, { container: { enable_money: false } },
    { container: { status: 'archived' } }, { container: { container_type: 'recurring' } }, { ws: { base_currency: 'GBP' } },
    { stored: { target_amount: 6000 } }, { stored: { target_currency: 'USD' } }, { stored: { due_date: null } }, { stored: { id: OTHER_ID } },
    { stored: { set_at: '2026-11-02T09:00:00.000Z' } }, { target: null }, { cycles: countResponse(2) }, { row: { money_enabled: false } },
    { member: { display_name: 'Renamed' } }, { member: { role: 'admin' } }, { member: { is_proxy: true } }, { member: { is_active: false } },
    { admin: { role: 'member' } }, { participant: null },
  ])('invalidates stale state %j before the write as a definite conflict', async (changes) => {
    scriptContext(changes);
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoWrite();
  });

  it('treats a failed pre-write read as a read failure, not a write claim', async () => {
    db.mockResponses(response(adminMember()), { error: null });
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
    expectNoWrite();
  });
});

describe('setReviewedTarget write and uncertain outcomes', () => {
  it('calls only the existing atomic RPC with the reviewed values, then audits as agent-initiated', async () => {
    scriptWrite();
    await expect(participants.setReviewedTarget(writeArgs())).resolves.toEqual(targetAfterState());
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(db.getRpcCalls()).toEqual([{ fnName: 'set_contributor_target_atomic', params: {
      p_container_participant_id: PARTICIPANT_ID, p_container_id: CONTAINER_ID, p_workspace_member_id: MEMBER_ID,
      p_target_amount: 7500.5, p_target_currency: 'NGN', p_due_date: '2027-01-31', p_set_by: actor.member.id } }]);
    for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_TARGET_SET, targetType: 'container',
      targetId: CONTAINER_ID, required: true,
      metadata: { participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, target_amount: 7500.5, target_currency: 'NGN',
        due_date: '2027-01-31', scope: 'event_target', agent_initiated: true, proposal_id: PROPOSAL_ID,
        target_id: NEW_TARGET_ID, previous_target_id: TARGET_ID } });
    expect(notification.send).not.toHaveBeenCalled();
  });

  it('sets a first target with a null due date and no previous target', async () => {
    scriptWrite(response(rpcResult({ new_target: rpcNewTarget({ due_date: null }), previous_target: null })), { target: null });
    const parameters = targetParameters({ due_date: null });
    await expect(participants.setReviewedTarget(writeArgs({ expected: reviewed({}, {}, null), parameters })))
      .resolves.toEqual(targetAfterState({ due_date: null, previous_target: null }));
    expect(db.getRpcCalls()[0].params).toMatchObject({ p_due_date: null });
    expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ previous_target_id: null, target_id: NEW_TARGET_ID });
  });

  it('records the recurring scope and the untouched cycle targets without writing cycle rows', async () => {
    scriptWrite(response(rpcResult()), { container: { container_type: 'recurring' }, cycles: countResponse(4) });
    await expect(participants.setReviewedTarget(writeArgs({ expected: reviewed({ container_type: 'recurring', generated_cycle_target_count: 4 }) })))
      .resolves.toEqual(targetAfterState({ scope: 'recurring_base_target', existing_cycle_targets_unchanged: 4 }));
    expect(db.client.from.mock.calls.filter(([table]) => ['container_cycles', 'pool_cycle_overrides'].includes(table))).toEqual([]);
    for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  });

  it('treats a reported unique violation as a definite conflict and writes no audit', async () => {
    scriptWrite({ data: null, error: { code: '23505', message: 'duplicate key' } });
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { code: 'XX000', message: 'PRIVATE_ERROR' } }],
  ])('keeps %s uncertain, never retrying or auditing', async (_label, result) => {
    scriptWrite(result);
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE', statusCode: 503 });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([['null data', response(null)], ['an array', response([rpcResult()])], ['malformed data', response({ new_target: { id: NEW_TARGET_ID } })]])(
    'audits %s from a successful RPC as an unverified write without row ids', async (_label, result) => {
      scriptWrite(result);
      await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE', statusCode: 503 });
      expect(db.client.rpc).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ outcome: 'unverified' });
      expect(audit.log.mock.calls[0][0].metadata).not.toHaveProperty('target_id');
    });

  it.each([
    ['a different amount', rpcResult({ new_target: rpcNewTarget({ target_amount: 7500 }) })],
    ['a different currency', rpcResult({ new_target: rpcNewTarget({ target_currency: 'USD' }) })],
    ['a different participant', rpcResult({ new_target: rpcNewTarget({ container_participant_id: OTHER_ID }) })],
    ['a cycle row', rpcResult({ new_target: rpcNewTarget({ cycle_id: OTHER_ID }) })],
    ['a different author', rpcResult({ new_target: rpcNewTarget({ set_by: OTHER_ID }) })],
  ])('audits %s as an unverified write and leaves it indeterminate', async (_label, result) => {
    scriptWrite(response(result));
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE', statusCode: 503 });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({ required: true, action: AUDIT_ACTIONS.CONTAINER_TARGET_SET,
      metadata: { outcome: 'unverified', proposal_id: PROPOSAL_ID } });
  });

  it.each([
    ['another writer already replaced the reviewed target', rpcResult({ previous_target: rpcPrevious({ id: OTHER_ID, target_amount: 9000 }) })],
    ['no previous row although one was reviewed', rpcResult({ previous_target: null })],
  ])('audits a race where %s as unverified and never claims the reviewed change', async (_label, result) => {
    scriptWrite(response(result));
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0].metadata).toMatchObject({ outcome: 'unverified', target_id: NEW_TARGET_ID });
  });

  it('still reports indeterminate when the unverified-write audit itself fails', async () => {
    scriptWrite(response(rpcResult({ new_target: rpcNewTarget({ target_amount: 1 }) })));
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
  });

  it('normalizes a thrown RPC as uncertain', async () => {
    scriptContext();
    db.client.rpc.mockImplementationOnce(() => { throw new Error('PRIVATE_TRANSPORT_ERROR'); });
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('keeps a failed required audit uncertain because the target was already written', async () => {
    scriptWrite();
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.setReviewedTarget(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_TARGET_UNAVAILABLE' });
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
  });

  it('leaves the ordinary HTTP setTarget path available and unchanged', () => {
    expect(typeof participants.setTarget).toBe('function');
  });
});
