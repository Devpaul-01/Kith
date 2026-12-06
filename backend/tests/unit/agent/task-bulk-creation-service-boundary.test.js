// Exercise the real service; concurrent eligibility and multi-row atomicity need live integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));
jest.mock('../../../src/services/storage.service', () => ({}));
jest.mock('../../../src/services/export.service', () => ({}));

const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const logger = require('../../../src/utils/logger');
const { ConflictError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-bulk');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId,
  actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'task-bulk-boundary-test' };
const unavailable = { code: 'TASK_CREATION_UNAVAILABLE', statusCode: 503, message: 'Task creation is unavailable. Please try again.' };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  assigneeIds: [], callerId: actor.member.id, userId: actor.userId, isAdmin: true, ...changes });
const reviewed = (changes = {}) => ({ userId: actor.userId, isAdmin: true, proposalId: h.PROPOSAL_ID,
  expected: h.bulkContext({ assignees: [] }), ...changes });
const parameters = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  tasks: [h.bulkData({ title: 'Buy groceries' }), h.bulkData({ title: 'Book venue' })],
  actorMemberId: actor.member.id, actorDisplayName: actor.member.displayName, actorCtx, reviewedCreation: reviewed(), ...changes });
const MEMBERS = [h.MEMBER_A, h.MEMBER_B];
const assignedRows = [h.bulkData({ title: 'Buy groceries', assigned_to: h.MEMBER_A }),
  h.bulkData({ title: 'Book venue', assigned_to: h.MEMBER_B }), h.bulkData({ title: 'Clean up' })];
const assignedParameters = (changes = {}) => parameters({ tasks: assignedRows,
  reviewedCreation: reviewed({ expected: h.bulkContext({ assignees: MEMBERS.map((id) => h.assignee(id)) }) }), ...changes });
const response = (data) => ({ data, error: null });
const unassignedRows = parameters().tasks;
function contextResponses(changes = {}, assigned = false) {
  const base = [
    response(changes.workspace === null ? null : h.workspaceRow(changes.workspace)),
    response(changes.admin === null ? null : h.adminMember(changes.admin)),
    response(changes.container === null ? null : h.containerRow(changes.container)),
  ];
  if (!assigned) return base;
  return [...base,
    response(changes.members ?? MEMBERS.map((id, i) => h.memberRow(id, changes.member?.[i]))),
    response(changes.participants ?? MEMBERS.map((id, i) => h.participantRow(id, changes.participant?.[i])))];
}
function scriptBatch({ changes = {}, assigned = false, rows = assigned ? assignedRows : unassignedRows, result } = {}) {
  db.mockResponses(...contextResponses(changes, assigned), result ?? response(h.storedRows(h.PROPOSAL_ID, rows)));
}
function queryCalls(table, occurrence = 0) {
  const calls = db.getCalls();
  const start = calls.flatMap((call, index) => call.method === 'from' && call.args[0] === table ? [index] : [])[occurrence];
  const end = calls.findIndex((call, index) => index > start && call.method === 'from');
  return calls.slice(start, end < 0 ? undefined : end);
}
function expectNoOtherWrites() {
  for (const method of ['update', 'delete', 'upsert']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
}
function expectNoEffects() {
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
}
function expectNoMutation() {
  expect(db.builder.insert).not.toHaveBeenCalled();
  expectNoOtherWrites();
  expectNoEffects();
}
const insertedRows = (rows) => h.storedRows(h.PROPOSAL_ID, rows).map(({ id, ...state }) => ({ id, ...state }));

beforeEach(() => {
  db.reset();
  jest.useFakeTimers().setSystemTime(new Date(h.EXECUTION_TIME));
  audit.log.mockResolvedValue();
  notification.send.mockResolvedValue();
});
afterEach(() => jest.useRealTimers());

describe('getTaskBulkCreationContext', () => {
  it('reads only real admin and container scope when no assignee is selected, trimming private context', async () => {
    db.mockResponses(...contextResponses({ workspace: { private_settings: 'PRIVATE' }, container: { public_token: 'PRIVATE' } }));
    await expect(tasks.getTaskBulkCreationContext(caller())).resolves.toEqual(h.bulkContext({ assignees: [] }));
    expect(db.client.from.mock.calls).toEqual([['workspaces'], ['workspace_members'], ['containers']]);
    expectNoMutation();
  });
  it('scopes the exact assignee set to active non-proxy workspace members who participate with tasks enabled', async () => {
    db.mockResponses(...contextResponses({ member: [{ admin_notes: 'PRIVATE' }, {}], participant: [{ money_enabled: true }, {}] }, true));
    await expect(tasks.getTaskBulkCreationContext(caller({ assigneeIds: MEMBERS })))
      .resolves.toEqual(h.bulkContext({ assignees: MEMBERS.map((id) => h.assignee(id)) }));
    expect(db.client.from.mock.calls).toEqual([['workspaces'], ['workspace_members'], ['containers'], ['workspace_members'], ['container_participants']]);
    expect(queryCalls('workspace_members', 1)).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'in', args: ['id', MEMBERS] },
      { method: 'eq', args: ['is_active', true] }, { method: 'eq', args: ['is_proxy', false] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(queryCalls('workspace_members', 1).some(({ args }) => args[0] === 'user_id')).toBe(false);
    expect(queryCalls('container_participants')).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['container_id', h.CONTAINER_ID] }, { method: 'in', args: ['workspace_member_id', MEMBERS] },
    ]));
    expectNoMutation();
  });
  it('denies non-admin context before access', async () => {
    await expect(tasks.getTaskBulkCreationContext(caller({ isAdmin: false }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
  it.each(['workspaceId', 'containerId', 'callerId', 'userId', 'isAdmin'])('rejects malformed caller %s', async (field) => {
    await expect(tasks.getTaskBulkCreationContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
  it.each([[['invalid']], [[h.MEMBER_A, h.MEMBER_A]], [Array.from({ length: 11 }, (_, i) => `${i}`.padStart(8, '0') + '-0000-4000-8000-000000000000')]])(
    'rejects malformed assignee set %j', async (assigneeIds) => {
      await expect(tasks.getTaskBulkCreationContext(caller({ assigneeIds }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(db.client.from).not.toHaveBeenCalled();
    });
  it.each([{ role: 'member' }, { is_active: false }, { is_proxy: true }, { deleted_at: h.EXECUTION_TIME },
    { id: OTHER_ID }, { user_id: OTHER_ID }, { user_id: null }, { workspace_id: OTHER_ID }])('denies an actual ineligible admin %j', async (admin) => {
    db.mockResponses(...contextResponses({ admin }));
    await expect(tasks.getTaskBulkCreationContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from.mock.calls).toEqual([['workspaces'], ['workspace_members']]);
  });
  it.each([
    [{ workspace: null }, 'NOT_FOUND'], [{ admin: null }, 'FORBIDDEN'], [{ container: null }, 'NOT_FOUND'],
    [{ container: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'], [{ container: { enable_tasks: false } }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: { container_type: 'unknown' } }, 'BUSINESS_RULE_VIOLATION'], [{ container: { workspace_id: OTHER_ID } }, unavailable.code],
    [{ members: [h.memberRow(h.MEMBER_A)] }, 'NOT_FOUND'], [{ members: [] }, 'NOT_FOUND'],
    [{ members: [h.memberRow(h.MEMBER_A), h.memberRow(h.MEMBER_B, { id: OTHER_ID })] }, unavailable.code],
    [{ members: [h.memberRow(h.MEMBER_A), h.memberRow(h.MEMBER_A)] }, unavailable.code],
    [{ member: [{}, { workspace_id: OTHER_ID }] }, unavailable.code], [{ member: [{}, { deleted_at: h.EXECUTION_TIME }] }, unavailable.code],
    [{ member: [{ is_active: false }, {}] }, 'BUSINESS_RULE_VIOLATION'], [{ member: [{}, { is_proxy: true }] }, 'BUSINESS_RULE_VIOLATION'],
    [{ member: [{}, { role: 'owner' }] }, 'BUSINESS_RULE_VIOLATION'],
    [{ participants: [h.participantRow(h.MEMBER_A)] }, 'BUSINESS_RULE_VIOLATION'], [{ participants: [] }, 'BUSINESS_RULE_VIOLATION'],
    [{ participant: [{}, { tasks_enabled: false }] }, 'BUSINESS_RULE_VIOLATION'],
    [{ participant: [{ container_id: OTHER_ID }, {}] }, unavailable.code], [{ participant: [{}, { workspace_member_id: OTHER_ID }] }, unavailable.code],
    [{ participants: [h.participantRow(h.MEMBER_A), h.participantRow(h.MEMBER_A)] }, unavailable.code],
    [{ participant: [{}, { id: 'invalid' }] }, unavailable.code], [{ member: [{ updated_at: undefined }, {}] }, unavailable.code],
  ])('fails closed on missing, unscoped or ineligible context %j', async (changes, code) => {
    db.mockResponses(...contextResponses(changes, true));
    await expect(tasks.getTaskBulkCreationContext(caller({ assigneeIds: MEMBERS }))).rejects.toMatchObject({ code });
    expectNoMutation();
  });
  it.each([0, 1, 2, 3, 4].flatMap((index) => [
    [index, { error: null }], [index, { data: contextResponses({}, true)[index].data, error: { message: 'PRIVATE_READ_ERROR' } }],
  ]))('rejects malformed or failed scoped read %s', async (index, result) => {
    db.mockResponses(...contextResponses({}, true).slice(0, index), result);
    await expect(tasks.getTaskBulkCreationContext(caller({ assigneeIds: MEMBERS }))).rejects.toMatchObject(unavailable);
    expect(db.client.from).toHaveBeenCalledTimes(index + 1);
  });
  it.each([3, 4])('requires list reads %s to return arrays', async (index) => {
    db.mockResponses(...contextResponses({}, true).slice(0, index), response(h.memberRow(h.MEMBER_A)));
    await expect(tasks.getTaskBulkCreationContext(caller({ assigneeIds: MEMBERS }))).rejects.toMatchObject(unavailable);
  });
});

describe('reviewed batch preconditions', () => {
  it('denies non-admin approval flags before access', async () => {
    await expect(tasks.bulkCreateTasks(parameters({ reviewedCreation: reviewed({ isAdmin: false }) }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoMutation();
  });
  it.each([
    [[]], [Array.from({ length: 51 }, () => h.bulkData())], [[h.bulkData({ title: '   ' })]], [[h.bulkData({ title: 'x'.repeat(201) })]],
    [[h.bulkData({ description: 'x'.repeat(2001) })]], [[h.bulkData({ due_date: '2026-02-29' })]], [[h.bulkData({ assigned_to: 'invalid' })]],
    [[{ ...h.bulkData(), status: 'completed' }]], [[{ ...h.bulkData(), sort_order: 4 }]], [[{ ...h.bulkData(), id: OTHER_ID }]],
    [[{ ...h.bulkData(), created_by: OTHER_ID }]], [[h.bulkData({ title: 'A\u0000' })]], [[h.bulkData({ title: 'A\uD800' })]],
  ])('rejects unsupported task list %j before access', async (tasksList) => {
    await expect(tasks.bulkCreateTasks(parameters({ tasks: tasksList }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoMutation();
  });
  it.each([{ proposalId: 'invalid' }, { userId: undefined }, { expected: undefined }, { force: true },
    { expected: h.bulkContext({ member_role: 'member' }) }, { expected: { ...h.bulkContext(), task: null } }])(
    'rejects malformed review %j before access', async (changes) => {
      await expect(tasks.bulkCreateTasks(parameters({ reviewedCreation: reviewed(changes) }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(db.client.from).not.toHaveBeenCalled();
      expectNoMutation();
    });
  it.each(['workspace_id', 'container_id', 'actor_member_id'])('binds reviewed %s to the caller', async (field) => {
    await expect(tasks.bulkCreateTasks(parameters({ reviewedCreation: reviewed({ expected: h.bulkContext({ assignees: [], [field]: OTHER_ID }) }) })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoMutation();
  });
  it('rejects a row assigned outside the reviewed assignee set before access', async () => {
    await expect(tasks.bulkCreateTasks(parameters({ tasks: [h.bulkData({ assigned_to: h.MEMBER_B })] })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(tasks.bulkCreateTasks(assignedParameters({ tasks: [h.bulkData({ assigned_to: OTHER_ID })] })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoMutation();
  });
  it.each([
    { workspace: { updated_at: h.EXECUTION_TIME } }, { workspace: { name: 'Renamed family' } },
    { container: { updated_at: h.EXECUTION_TIME } }, { container: { container_type: 'recurring' } },
    { container: { status: 'completed' } }, { container: { enable_tasks: false } }, { admin: { role: 'member' } },
    { member: [{ updated_at: h.EXECUTION_TIME }, {}] }, { member: [{}, { display_name: 'Renamed member' }] },
    { member: [{}, { role: 'admin' }] }, { member: [{ is_active: false }, {}] }, { members: [h.memberRow(h.MEMBER_A)] },
    { participant: [{ id: OTHER_ID }, {}] }, { participant: [{}, { added_at: h.EXECUTION_TIME }] },
    { participant: [{}, { tasks_enabled: false }] }, { participants: [h.participantRow(h.MEMBER_A)] },
  ])('invalidates confirmed eligibility changes before INSERT %j', async (changes) => {
    db.mockResponses(...contextResponses(changes, true));
    await expect(tasks.bulkCreateTasks(assignedParameters())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoMutation();
  });
  it('keeps fresh-read transport failures unavailable before inserting', async () => {
    db.builder.maybeSingle.mockRejectedValueOnce(new ConflictError('PRIVATE_TRANSPORT_CONFLICT'));
    await expect(tasks.bulkCreateTasks(parameters())).rejects.toMatchObject(unavailable);
    expectNoMutation();
  });
});

describe('atomic reviewed insert', () => {
  it.each(['event', 'recurring'])('creates every unassigned %s task with ONE multi-row insert, exact defaults, list order and one required audit', async (type) => {
    scriptBatch({ changes: { container: { container_type: type } } });
    const spoofed = { ...actorCtx, workspaceId: OTHER_ID, actorUserId: OTHER_ID, actorMemberId: OTHER_ID };
    const expectedRows = h.storedRows(h.PROPOSAL_ID, unassignedRows);
    await expect(tasks.bulkCreateTasks(parameters({ actorCtx: spoofed, tasks: [
      { title: '  Buy groceries  ', description: '  ', assigned_to: null, due_date: null }, h.bulkData({ title: 'Book venue' })],
    reviewedCreation: reviewed({ expected: h.bulkContext({ assignees: [], container_type: type }) }) })))
      .resolves.toEqual({ tasks: h.bulkResult(h.PROPOSAL_ID, unassignedRows).tasks });
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).toHaveBeenCalledWith(expectedRows);
    expect(db.builder.single).not.toHaveBeenCalled();
    expect(db.client.from.mock.calls).toEqual([['workspaces'], ['workspace_members'], ['containers'], ['container_tasks']]);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, required: true, action: AUDIT_ACTIONS.TASKS_BULK_CREATED,
      targetType: 'container', targetId: h.CONTAINER_ID,
      metadata: { created_count: 2, task_ids: expectedRows.map((row) => row.id), agent_initiated: true, proposal_id: h.PROPOSAL_ID } });
    expect(notification.send).not.toHaveBeenCalled();
    expectNoOtherWrites();
  });
  it('gives every row a deterministic id, its list position as sort_order and a shared timestamp', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => h.bulkData({ title: `Task ${i}`, due_date: '2099-01-01' }));
    scriptBatch({ rows });
    const { tasks: created } = await tasks.bulkCreateTasks(parameters({ tasks: rows }));
    expect(created.map((row) => row.sort_order)).toEqual(rows.map((_, i) => i));
    expect(created.map((row) => row.task_id)).toEqual(h.bulkResult(h.PROPOSAL_ID, rows).tasks.map((row) => row.task_id));
    expect(new Set(created.map((row) => row.created_at))).toEqual(new Set([h.EXECUTION_TIME]));
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(db.builder.insert.mock.calls[0][0]).toHaveLength(12);
  });
  it('assigns selected participants and sends one deduplicated notification per assigned row after the audit', async () => {
    scriptBatch({ assigned: true });
    await expect(tasks.bulkCreateTasks(assignedParameters())).resolves.toEqual(h.bulkResult(h.PROPOSAL_ID, assignedRows));
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(notification.send).toHaveBeenCalledTimes(2);
    for (const [index, memberId] of [[0, h.MEMBER_A], [1, h.MEMBER_B]]) {
      const id = h.bulkResult(h.PROPOSAL_ID, assignedRows).tasks[index].task_id;
      expect(notification.send).toHaveBeenNthCalledWith(index + 1, { type: 'task_assigned', workspaceId: actor.workspace.id,
        recipientIds: [memberId], referenceType: 'task', referenceId: id,
        variables: { actor: actor.member.displayName, task_title: assignedRows[index].title }, dedupKey: `task_assigned:${id}` });
    }
    expect(audit.log.mock.invocationCallOrder[0]).toBeLessThan(notification.send.mock.invocationCallOrder[0]);
    expectNoOtherWrites();
  });
  it('waits for required audit completion before notifying', async () => {
    scriptBatch({ assigned: true });
    let finishAudit;
    let signalStarted;
    const started = new Promise((resolve) => { signalStarted = resolve; });
    audit.log.mockImplementationOnce(() => { signalStarted(); return new Promise((resolve) => { finishAudit = resolve; }); });
    const execution = tasks.bulkCreateTasks(assignedParameters());
    await started;
    expect(notification.send).not.toHaveBeenCalled();
    finishAudit();
    await expect(execution).resolves.toEqual(h.bulkResult(h.PROPOSAL_ID, assignedRows));
    expect(notification.send).toHaveBeenCalledTimes(2);
  });
  it('returns the verified batch and logs each unexpected notification failure without retry', async () => {
    scriptBatch({ assigned: true });
    notification.send.mockRejectedValue(new ConflictError('PRIVATE_NOTIFICATION_FAILURE'));
    await expect(tasks.bulkCreateTasks(assignedParameters())).resolves.toEqual(h.bulkResult(h.PROPOSAL_ID, assignedRows));
    expect(notification.send).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith('Bulk task assignment notification unavailable',
      expect.objectContaining({ workspaceId: actor.workspace.id, errorCode: 'CONFLICT' }));
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
  });
  it('accepts equivalent stored timestamp offsets for the actual execution time', async () => {
    const offset = '2026-11-15T12:03:00.000+00:00';
    scriptBatch({ result: response(h.storedRows(h.PROPOSAL_ID, unassignedRows, { created_at: offset, updated_at: offset })) });
    await expect(tasks.bulkCreateTasks(parameters())).resolves.toEqual(h.bulkResult(h.PROPOSAL_ID, unassignedRows, { created_at: offset, updated_at: offset }));
  });
  it('accepts database rows returned in any order and maps them back to the plan', async () => {
    scriptBatch({ result: response([...h.storedRows(h.PROPOSAL_ID, unassignedRows)].reverse()) });
    await expect(tasks.bulkCreateTasks(parameters())).resolves.toEqual(h.bulkResult(h.PROPOSAL_ID, unassignedRows));
  });
});

describe('uncertain or failed insert', () => {
  const planned = () => h.storedRows(h.PROPOSAL_ID, unassignedRows);
  it.each([
    ['null data', response(null)], ['empty array', response([])], ['single object', response(planned()[0])],
    ['missing data', { error: null }], ['error with data', { data: planned(), error: { message: 'PRIVATE_PARTIAL_ERROR' } }],
    ['primary-key conflict', { data: null, error: { code: '23505', message: 'PRIVATE_PRIMARY_KEY_CONFLICT' } }],
    ['partial rows', response(planned().slice(0, 1))], ['duplicate rows', response([planned()[0], planned()[0]])],
    ['extra row', response([...planned(), { ...planned()[0], id: OTHER_ID }])],
    ['unplanned row ids', response(planned().map((row) => ({ ...row, id: OTHER_ID })))],
  ])('keeps %s uncertain, retains the claim and never audits, notifies or retries', async (_name, result) => {
    scriptBatch({ result });
    await expect(tasks.bulkCreateTasks(parameters())).rejects.toMatchObject(unavailable);
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expectNoEffects();
    expectNoOtherWrites();
  });
  it.each([
    ...Object.keys(h.storedRows(h.PROPOSAL_ID)[0]).map((field) => [field, undefined]),
    ['container_id', OTHER_ID], ['title', 'Changed task'], ['title', 'Buy groceries '], ['description', 'Unexpected'],
    ['assigned_to', OTHER_ID], ['due_date', '2099-11-20'], ['status', 'completed'], ['completed_at', h.EXECUTION_TIME],
    ['completed_by', OTHER_ID], ['completion_note', 'Done'], ['proofs', [{}]], ['sort_order', 7], ['sort_order', 1],
    ['created_by', OTHER_ID], ['deleted_at', h.EXECUTION_TIME], ['admin_confirmed_at', h.EXECUTION_TIME],
    ['admin_confirmed_by', OTHER_ID], ['admin_note', 'Confirmed'], ['created_at', '2026-11-15T11:00:00.000Z'],
    ['updated_at', '2026-11-15T12:03:00.001Z'],
  ])('requires every exact returned column (%s=%s) on the first row without restoring defaults', async (field, value) => {
    const rows = planned();
    rows[0] = { ...rows[0], [field]: value };
    scriptBatch({ result: response(rows) });
    await expect(tasks.bulkCreateTasks(parameters())).rejects.toMatchObject(unavailable);
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expectNoEffects();
  });
  it('requires every row, not only the first, to certify', async () => {
    const rows = planned();
    rows[1] = { ...rows[1], title: 'Changed task' };
    scriptBatch({ result: response(rows) });
    await expect(tasks.bulkCreateTasks(parameters())).rejects.toMatchObject(unavailable);
    expectNoEffects();
  });
  it.each([new Error('PRIVATE_TRANSPORT_ERROR'), new ConflictError('PRIVATE_INSERT_CONFLICT')])(
    'normalizes a thrown attempted-INSERT failure %s', async (error) => {
      db.mockResponses(...contextResponses());
      db.builder.insert.mockImplementationOnce(() => { throw error; });
      await expect(tasks.bulkCreateTasks(parameters())).rejects.toMatchObject(unavailable);
      expect(db.builder.insert).toHaveBeenCalledTimes(1);
      expectNoEffects();
      expectNoOtherWrites();
    });
  it.each([new Error('PRIVATE_AUDIT_ERROR'), new ConflictError('PRIVATE_AUDIT_CONFLICT')])(
    'keeps post-insert audit failure %s uncertain and sends no notification', async (error) => {
      scriptBatch({ assigned: true });
      audit.log.mockRejectedValueOnce(error);
      await expect(tasks.bulkCreateTasks(assignedParameters())).rejects.toMatchObject(unavailable);
      expect(db.builder.insert).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(notification.send).not.toHaveBeenCalled();
      expectNoOtherWrites();
    });
});

describe('ordinary bulk endpoint', () => {
  it('keeps its per-row partial-success behavior when no reviewed creation is supplied', async () => {
    const stored = (title, index) => h.createdTask({ title, sort_order: index });
    db.mockResponses(response(stored('A', 0)), { data: null, error: { message: 'row failed' } }, response(stored('C', 2)));
    const result = await tasks.bulkCreateTasks({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
      tasks: [{ title: 'A' }, { title: 'B' }, { title: 'C' }], actorMemberId: actor.member.id, actorDisplayName: 'Admin' });
    expect(result.created).toHaveLength(2);
    expect(result.failed).toEqual([{ index: 1, error: 'row failed' }]);
    expect(db.builder.insert).toHaveBeenCalledTimes(3);
    expect(audit.log).not.toHaveBeenCalled();
  });
});
