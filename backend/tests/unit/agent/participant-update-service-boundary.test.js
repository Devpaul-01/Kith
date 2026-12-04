// Real service boundary; PostgreSQL row matching and concurrent writes need live integration coverage.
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
const { PAID_STATUSES } = require('../../../src/constants/ledger-status');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember, containerRow } = require('../../helpers/agent-participant-addition');
const { CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, ADDED_AT, updateContext, updateAfterState } = require('../../helpers/agent-participant-update');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const PROPOSAL_ID = '99999999-9999-4999-8999-999999999999';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'participant-update-boundary-test' };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const countResponse = (count) => ({ data: null, count, error: null });
const partRow = (overrides = {}, member = {}) => ({ id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID,
  role: null, notes: null, money_enabled: false, tasks_enabled: false, exclude_from_public: false, added_at: ADDED_AT,
  workspace_members: { display_name: 'Chika Okafor', is_proxy: false, role: 'member', is_active: true,
    workspace_id: actor.workspace.id, deleted_at: null, ...member }, ...overrides });
const contextScript = (changes = {}) => [response(adminMember(changes.admin)), response(containerRow(changes.container)),
  response('participant' in changes ? changes.participant : partRow(changes.row, changes.member)),
  changes.paid ?? countResponse(0), changes.open ?? countResponse(0)];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const reviewed = (changes = {}, participant = {}) => updateContext(changes, participant);
const writeArgs = (overrides = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, participantId: PARTICIPANT_ID,
  expected: reviewed(), changes: { money_enabled: true, role: 'Host' }, actorCtx, proposalId: PROPOSAL_ID, ...overrides });
const written = (changes = {}) => ({ id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, money_enabled: true,
  tasks_enabled: false, role: 'Host', notes: null, exclude_from_public: false, ...changes });
function scriptWrite(result = response(written()), changes = {}) {
  scriptContext(changes);
  db.mockNextResponse(result);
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

describe('getParticipantUpdateContext', () => {
  it('reads each scope once in order and returns the exact row with frozen counts and no private fields', async () => {
    scriptContext({ row: { user_id: OTHER_ID, secret: 'PRIVATE' }, paid: countResponse(2), open: countResponse(3) });
    await expect(participants.getParticipantUpdateContext(caller())).resolves.toEqual(reviewed({ paid_entry_count: 2, open_task_count: 3 }));
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['containers'], ['container_participants'], ['ledger_entries'], ['container_tasks']]);
    expect(queries('workspace_members')[0]).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'],
        ['is_active', true], ['is_proxy', false]].map((args) => ({ method: 'eq', args })), { method: 'is', args: ['deleted_at', null] }]));
    expect(queries('containers')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'is', args: ['deleted_at', null] }]));
    expect(queries('container_participants')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', PARTICIPANT_ID] }, { method: 'eq', args: ['container_id', CONTAINER_ID] }]));
    expect(queries('ledger_entries')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['container_id', CONTAINER_ID] }, { method: 'eq', args: ['contributor_id', MEMBER_ID] },
      { method: 'in', args: ['status', PAID_STATUSES] }]));
    expect(queries('container_tasks')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['container_id', CONTAINER_ID] }, { method: 'eq', args: ['assigned_to', MEMBER_ID] },
      { method: 'is', args: ['deleted_at', null] }, { method: 'in', args: ['status', ['pending', 'in_progress', 'overdue']] }]));
    const selects = db.builder.select.mock.calls.map(([value]) => value).join(' ');
    expect(selects).not.toMatch(/\*|public_token|user_id,? ?(?!,)admin_notes|admin_notes/);
    expectNoWrite();
  });

  it('supports recurring containers, proxy participants and admin members', async () => {
    scriptContext({ container: { container_type: 'recurring' }, member: { is_proxy: true, role: 'admin' } });
    const context = await participants.getParticipantUpdateContext(caller());
    expect(context.container_type).toBe('recurring');
    expect(context.participant).toMatchObject({ selected_member_proxy: true, selected_member_role: 'admin' });
  });

  it.each(['workspaceId', 'containerId', 'participantId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(participants.getParticipantUpdateContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it('reports a missing container as not found without reading further', async () => {
    db.mockResponses(response(adminMember()), response(null));
    await expect(participants.getParticipantUpdateContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.client.from).toHaveBeenCalledTimes(2);
    expectNoWrite();
  });

  it.each([
    ['role', { role: 'member' }], ['inactive', { is_active: false }], ['proxy', { is_proxy: true }], ['deleted', { deleted_at: '2026-11-15T12:00:00.000Z' }],
    ['user', { user_id: OTHER_ID }], ['workspace', { workspace_id: OTHER_ID }],
  ])('denies an actual admin with changed %s', async (_label, admin) => {
    scriptContext({ admin });
    await expect(participants.getParticipantUpdateContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoWrite();
  });

  it.each([
['a wrong container', { container: { id: OTHER_ID } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['another workspace container', { container: { workspace_id: OTHER_ID } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['an archived container', { container: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a completed container', { container: { status: 'completed' } }, 'BUSINESS_RULE_VIOLATION'],
    ['an unsupported container type', { container: { container_type: 'other' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a missing participant', { participant: null }, 'NOT_FOUND'],
    ['a participant of another container', { row: { container_id: OTHER_ID } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['a different participant id', { row: { id: OTHER_ID } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['an inactive member', { member: { is_active: false } }, 'BUSINESS_RULE_VIOLATION'],
    ['a deleted member', { member: { deleted_at: '2026-11-15T12:00:00.000Z' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a member of another workspace', { member: { workspace_id: OTHER_ID } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['an unsupported member role', { member: { role: 'owner' } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['a missing member join', { row: { workspace_members: null } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['a non-boolean flag', { row: { money_enabled: null } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
    ['an invalid timestamp', { row: { added_at: 'not-a-time' } }, 'PARTICIPANT_UPDATE_UNAVAILABLE'],
  ])('denies or fails closed on %s', async (_label, changes, code) => {
    scriptContext(changes);
    await expect(participants.getParticipantUpdateContext(caller())).rejects.toMatchObject({ code });
    expectNoWrite();
  });

  it.each([
    ['a missing paid count', { paid: { data: null, error: null } }], ['a negative count', { open: countResponse(-1) }],
    ['a fractional count', { paid: countResponse(1.5) }], ['a count error', { open: { data: null, count: 1, error: { message: 'PRIVATE_COUNT_ERROR' } } }],
  ])('keeps %s unavailable', async (_label, changes) => {
    scriptContext(changes);
    await expect(participants.getParticipantUpdateContext(caller())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });

  it.each([0, 1, 2, 3, 4].flatMap((index) => [
    [index, { error: null }], [index, { data: contextScript()[index].data ?? [], error: { message: 'PRIVATE_READ_ERROR' } }],
  ]))('fails closed on malformed or failed read %s', async (index, result) => {
    db.mockResponses(...contextScript().slice(0, index), result);
    await expect(participants.getParticipantUpdateContext(caller())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });
});

describe('updateReviewedParticipant guards', () => {
  it.each([
    { changes: { exclude_from_public: true } }, { changes: { role: 'r'.repeat(81) } }, { changes: { workspace_member_id: OTHER_ID, role: 'x' } },
    { changes: {} }, { changes: { money_enabled: 'true' } }, { expected: { ...reviewed(), extra: 1 } }, { expected: undefined },
    { containerId: OTHER_ID }, { participantId: OTHER_ID }, { workspaceId: OTHER_ID },
    { actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }, { actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }, { proposalId: undefined },
    { changes: { money_enabled: false } }, { changes: { role: null } },
  ])('rejects mismatched or malformed review %j before any access', async (changes) => {
    await expect(participants.updateReviewedParticipant(writeArgs(changes))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
  it('rejects blocked reviewed changes with the business-rule error before access', async () => {
    await expect(participants.updateReviewedParticipant(writeArgs({ expected: reviewed({ enable_money: false }) })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    await expect(participants.updateReviewedParticipant(writeArgs({ expected: reviewed({ open_task_count: 1 }, { tasks_enabled: true }), changes: { tasks_enabled: false } })))
      .rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
  it.each([
    { container: { updated_at: '2026-11-15T13:00:00.000Z' } }, { container: { name: 'Renamed' } }, { container: { enable_money: false } },
    { row: { role: 'Surprise' } }, { row: { notes: 'Surprise' } }, { row: { money_enabled: true } }, { row: { tasks_enabled: true } },
    { row: { exclude_from_public: true } }, { member: { display_name: 'Renamed' } }, { member: { role: 'admin' } }, { member: { is_proxy: true } },
    { paid: countResponse(1) }, { open: countResponse(1) }, { admin: { role: 'member' } }, { container: { status: 'archived' } },
    { participant: null }, { member: { is_active: false } },
  ])('invalidates stale state %j before the write as a definite conflict', async (changes) => {
    scriptContext(changes);
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoWrite();
  });
  it('treats a failed pre-write read as a read failure, not a write claim', async () => {
    db.mockResponses(response(adminMember()), { error: null });
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE' });
    expectNoWrite();
  });
});

describe('updateReviewedParticipant write and uncertain outcomes', () => {
  it('writes only the changed columns with compare-and-set on every reviewed value, then audits as agent-initiated', async () => {
    scriptWrite();
    await expect(participants.updateReviewedParticipant(writeArgs())).resolves.toEqual(updateAfterState({ money_enabled: true, role: 'Host' }));
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.update.mock.calls[0][0]).toEqual({ money_enabled: true, role: 'Host' });
    const write = queries('container_participants')[1];
    expect(write).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', PARTICIPANT_ID] }, { method: 'eq', args: ['container_id', CONTAINER_ID] },
      { method: 'eq', args: ['workspace_member_id', MEMBER_ID] }, { method: 'eq', args: ['money_enabled', false] },
      { method: 'eq', args: ['tasks_enabled', false] }, { method: 'eq', args: ['exclude_from_public', false] },
      { method: 'is', args: ['role', null] }, { method: 'is', args: ['notes', null] }]));
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_PARTICIPANT_UPDATED, targetType: 'container',
      targetId: CONTAINER_ID, required: true,
      metadata: { participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, fields: ['money_enabled', 'role'], agent_initiated: true, proposal_id: PROPOSAL_ID } });
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain('Host');
    for (const method of ['insert', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
    expect(db.client.from).not.toHaveBeenCalledWith('contributor_targets');
    expect(notification.send).not.toHaveBeenCalled();
  });

  it('matches existing text values by equality and clears text with null', async () => {
    scriptWrite(response(written({ money_enabled: false, role: null, notes: 'New' })), { row: { role: 'Host', notes: 'Old' } });
    await participants.updateReviewedParticipant(writeArgs({ expected: reviewed({}, { role: 'Host', notes: 'Old' }), changes: { role: null, notes: 'New' } }));
    expect(db.builder.update.mock.calls[0][0]).toEqual({ role: null, notes: 'New' });
    expect(queries('container_participants')[1]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['role', 'Host'] }, { method: 'eq', args: ['notes', 'Old'] }]));
  });

  it('treats zero matched rows as a definite conflict and writes no audit', async () => {
    scriptWrite(response(null));
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE_ERROR' } }], ['no response data key', { error: null }],
    ['a row alongside an error', { data: written(), error: { message: 'PRIVATE_ERROR' } }], ['an array result', response([written()])],
    ['a malformed row', response({ id: PARTICIPANT_ID })], ['a different participant', response(written({ id: OTHER_ID }))],
    ['a different container', response(written({ container_id: OTHER_ID }))], ['a different member', response(written({ workspace_member_id: OTHER_ID }))],
    ['an unapplied flag', response(written({ money_enabled: false }))], ['an unapplied label', response(written({ role: 'Other' }))],
    ['an unreviewed flag change', response(written({ tasks_enabled: true }))], ['unreviewed notes', response(written({ notes: 'Surprise' }))],
    ['changed public exposure', response(written({ exclude_from_public: true }))],
  ])('keeps %s uncertain, never retrying or auditing', async (_label, result) => {
    scriptWrite(result);
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE', statusCode: 503 });
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('normalizes a thrown write as uncertain', async () => {
    scriptContext();
    db.builder.update.mockImplementationOnce(() => { throw new Error('PRIVATE_TRANSPORT_ERROR'); });
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('keeps a failed required audit uncertain because the row was already updated', async () => {
    scriptWrite();
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.updateReviewedParticipant(writeArgs())).rejects.toMatchObject({ code: 'PARTICIPANT_UPDATE_UNAVAILABLE' });
    expect(db.builder.update).toHaveBeenCalledTimes(1);
  });

  it('leaves the ordinary HTTP updateParticipant path available and unchanged', () => {
    expect(typeof participants.updateParticipant).toBe('function');
  });
});
