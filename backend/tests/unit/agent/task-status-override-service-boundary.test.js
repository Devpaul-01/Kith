// Real service boundary; the conditional update's row-level atomicity needs live integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-status-override');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = h.adminContext();
const PROPOSAL_ID = '99999999-9999-4999-8999-999999999999';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'task-status-override-boundary-test' };
const unavailable = { code: 'TASK_STATUS_OVERRIDE_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, taskId: h.TASK_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });

// Read order: workspace, admin actor, container, task.
const contextScript = (changes = {}) => [
  response('workspace' in changes ? changes.workspace : h.workspaceRow()), response('actor' in changes ? changes.actor : h.actorRow()),
  response('container' in changes ? changes.container : h.containerRow()), response('task' in changes ? changes.task : h.storedRow()),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => tasks.overrideReviewedTaskStatus({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  taskId: h.TASK_ID, expected: h.overrideContext(), parameters: h.parameters(), actorCtx, proposalId: PROPOSAL_ID, ...overrides });
const scriptWrite = (write = response(h.updatedRow()), changes = {}) => db.mockResponses(...contextScript(changes), write);
const updateCall = () => db.getCalls().find((call) => call.method === 'update');
const expectNoWrite = () => {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
};

beforeEach(() => {
  db.reset(); audit.log.mockReset().mockResolvedValue(); notification.send.mockReset();
  jest.useFakeTimers({ now: new Date(h.EXECUTION_TIME), doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout',
    'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame',
    'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback'] });
});
afterEach(() => { jest.useRealTimers(); });

describe('getTaskStatusOverrideContext', () => {
  it('reads each scope once in order and returns the exact task with only a proof count', async () => {
    scriptContext({ task: h.completedStoredRow({ secret: 'PRIVATE' }) });
    await expect(tasks.getTaskStatusOverrideContext(caller())).resolves.toEqual(h.completedContext());
    expect(db.client.from.mock.calls).toEqual([['workspaces'], ['workspace_members'], ['containers'], ['container_tasks']]);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'], ['is_active', true],
        ['is_proxy', false], ['id', h.CONTAINER_ID], ['id', h.TASK_ID], ['container_id', h.CONTAINER_ID]].map((args) => ({ method: 'eq', args })),
      { method: 'is', args: ['deleted_at', null] }]));
    const selects = db.builder.select.mock.calls.map(([value]) => value).join(' ');
    expect(selects).not.toMatch(/\*/);
    expect(JSON.stringify(await tasks.getTaskStatusOverrideContext(caller()).catch(() => null))).not.toContain('example.test');
    expectNoWrite();
  });

  it('returns an unassigned pending task and a task with legacy completion data', async () => {
    scriptContext({ task: h.storedRow({ assigned_to: null, status: 'overdue', completed_at: h.COMPLETED_AT, completed_by: h.ASSIGNEE_ID }) });
    await expect(tasks.getTaskStatusOverrideContext(caller())).resolves.toMatchObject({
      task: { assigned_to: null, status: 'overdue', completed_at: h.COMPLETED_AT } });
  });

  it.each(['workspaceId', 'containerId', 'taskId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(tasks.getTaskStatusOverrideContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ workspace: null }, 'NOT_FOUND'], [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'],
    [{ container: null }, 'NOT_FOUND'], [{ task: null }, 'NOT_FOUND'],
    [{ container: h.containerRow({ status: 'archived' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ status: 'completed' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ enable_tasks: false }) }, 'BUSINESS_RULE_VIOLATION'],
  ])('maps scope failures to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(tasks.getTaskStatusOverrideContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ workspace: h.workspaceRow({ id: OTHER_ID }) }], [{ workspace: h.workspaceRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ container: h.containerRow({ id: OTHER_ID }) }],
    [{ container: h.containerRow({ workspace_id: OTHER_ID }) }], [{ task: h.storedRow({ id: OTHER_ID }) }],
    [{ task: h.storedRow({ container_id: OTHER_ID }) }], [{ task: h.storedRow({ title: '' }) }], [{ task: h.storedRow({ updated_at: 'bad' }) }],
    [{ task: h.storedRow({ proofs: null }) }], [{ task: h.storedRow({ status: 'archived' }) }], [{ task: h.storedRow({ deleted_at: h.REVIEWED_TIME }) }],
  ])('keeps malformed or unscoped rows unavailable %#', async (changes) => {
    scriptContext(changes);
    await expect(tasks.getTaskStatusOverrideContext(caller())).rejects.toMatchObject(unavailable);
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.workspaceRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await tasks.getTaskStatusOverrideContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('overrideReviewedTaskStatus', () => {
  it('re-reads the context, then completes with one conditional write matching every reviewed field', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'containers', 'container_tasks', 'container_tasks']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(updateCall().args[0]).toEqual({ status: 'completed', completed_at: h.EXECUTION_TIME, completed_by: h.ACTOR_ID, completion_note: null,
      admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null, updated_at: h.EXECUTION_TIME });
    const writeCalls = db.getCalls().slice(db.getCalls().findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.TASK_ID] }, { method: 'eq', args: ['container_id', h.CONTAINER_ID] }, { method: 'is', args: ['deleted_at', null] },
      { method: 'eq', args: ['status', 'in_progress'] }, { method: 'eq', args: ['updated_at', h.TASK_UPDATED_AT] },
      ...['completed_at', 'completed_by', 'completion_note', 'admin_confirmed_at', 'admin_confirmed_by', 'admin_note']
        .map((column) => ({ method: 'is', args: [column, null] })),
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.TASK_STATUS_OVERRIDDEN, targetType: 'task', targetId: h.TASK_ID,
      required: true, metadata: { agent_initiated: true, proposal_id: PROPOSAL_ID, container_id: h.CONTAINER_ID, previous_status: 'in_progress',
        status: 'completed', completion: 'set', admin_confirmation: 'unchanged', proof_count: 0 } });
    expect(notification.send).not.toHaveBeenCalled();
  });

  it('accepts the database-clock update time set by the updated_at trigger, which differs from the application clock', async () => {
    scriptWrite(response(h.updatedRow({ updated_at: '2026-12-07T10:00:00.731Z' })));
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-07T10:00:00.731Z' }));
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('builds the receipt only from known fields, so extra returned columns never reach it', async () => {
    scriptWrite(response({ ...h.updatedRow(), proofs: [{ url: 'https://example.test/a.jpg' }], secret: 'PRIVATE' }));
    const result = await apply();
    expect(result).toEqual(h.result());
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|example\.test/);
  });

  it('never writes the proofs column and never selects proof contents back', async () => {
    scriptWrite();
    await apply();
    expect(Object.keys(updateCall().args[0])).not.toContain('proofs');
    expect(JSON.stringify(db.builder.select.mock.calls.slice(-1))).not.toContain('proofs');
  });

  it('reopens a completed confirmed task: clears completion and confirmation, keeps the note and proofs, and matches the stored values', async () => {
    scriptWrite(response(h.updatedRow({ status: 'in_progress', completed_at: null, completed_by: null, completion_note: 'Collected everything' })),
      { task: h.completedStoredRow() });
    await expect(apply({ expected: h.completedContext(), parameters: h.reopenParameters() })).resolves.toEqual(h.reopenResult());
    expect(updateCall().args[0]).toEqual({ status: 'in_progress', completed_at: null, completed_by: null, completion_note: 'Collected everything',
      admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null, updated_at: h.EXECUTION_TIME });
    const writeCalls = db.getCalls().slice(db.getCalls().findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['status', 'completed'] }, { method: 'eq', args: ['completed_at', h.COMPLETED_AT] },
      { method: 'eq', args: ['completed_by', h.ASSIGNEE_ID] }, { method: 'eq', args: ['completion_note', 'Collected everything'] },
      { method: 'eq', args: ['admin_confirmed_at', h.CONFIRMED_AT] }, { method: 'eq', args: ['admin_confirmed_by', h.ACTOR_ID] },
      { method: 'eq', args: ['admin_note', 'Looks good'] }, { method: 'eq', args: ['updated_at', h.TASK_UPDATED_AT] },
    ]));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({
      previous_status: 'completed', status: 'in_progress', completion: 'cleared', admin_confirmation: 'cleared', proof_count: 2 }) }));
  });

  it('clears a note when the reviewed parameters say so', async () => {
    scriptWrite(response(h.updatedRow({ status: 'cancelled', completed_at: null, completed_by: null, completion_note: null })), { task: h.completedStoredRow() });
    await expect(apply({ expected: h.completedContext(), parameters: h.reopenParameters({ status: 'cancelled', completion_note: null }) }))
      .resolves.toMatchObject({ task: { status: 'cancelled', completion_note: null, completed_at: null } });
    expect(updateCall().args[0]).toMatchObject({ completion_note: null });
  });

  it('stamps the completion time from the execution clock, never from reviewed or stored values', async () => {
    scriptWrite();
    await apply();
    expect(updateCall().args[0].completed_at).toBe(h.EXECUTION_TIME);
    expect(updateCall().args[0].completed_at).not.toBe(h.COMPLETED_AT);
  });

  it('treats a changed task, container or admin after review as a conflict without writing', async () => {
    for (const changes of [{ task: h.storedRow({ title: 'Renamed' }) }, { task: h.storedRow({ updated_at: '2026-12-05T00:00:00.000Z' }) },
      { task: h.storedRow({ status: 'pending' }) }, { task: h.storedRow({ proofs: [{}] }) }, { task: h.storedRow({ admin_note: 'x' }) },
      { container: h.containerRow({ updated_at: '2026-12-06T00:00:00.000Z' }) }, { container: h.containerRow({ name: 'Renamed' }) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([
    [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ task: null }], [{ container: null }],
    [{ container: h.containerRow({ status: 'archived' }) }], [{ container: h.containerRow({ enable_tasks: false }) }],
  ])('treats lost eligibility as a definite conflict without writing %#', async (changes) => {
    scriptContext(changes);
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expectNoWrite();
  });

  it('keeps an unavailable pre-write read distinct from a conflict and does not write', async () => {
    db.mockResponses({ data: null, error: { message: 'PRIVATE' } });
    await expect(apply()).rejects.toMatchObject(unavailable);
    expectNoWrite();
  });

  it('treats zero matched rows as a definite conflict with no audit', async () => {
    scriptWrite(response(null));
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.TASK_ID })],
    ['a different task', response(h.updatedRow({ id: OTHER_ID }))], ['a different status', response(h.updatedRow({ status: 'cancelled' }))],
    ['a missing completion time', response(h.updatedRow({ completed_at: null }))],
    ['a stale completion time', response(h.updatedRow({ completed_at: h.COMPLETED_AT }))],
    ['a different completer', response(h.updatedRow({ completed_by: h.ASSIGNEE_ID }))],
    ['a surviving confirmation', response(h.updatedRow({ admin_confirmed_at: h.CONFIRMED_AT, admin_confirmed_by: h.ACTOR_ID }))],
    ['a surviving confirmation note', response(h.updatedRow({ admin_note: 'Looks good' }))],
    ['an update time that did not move forward', response(h.updatedRow({ updated_at: h.TASK_UPDATED_AT }))],
    ['an earlier update time', response(h.updatedRow({ updated_at: '2026-11-01T00:00:00.000Z' }))],
    ['a changed title', response(h.updatedRow({ title: 'Renamed' }))], ['a changed assignee', response(h.updatedRow({ assigned_to: null }))],
  ])('keeps %s uncertain with no audit', async (_label, write) => {
    scriptWrite(write);
    const failure = await apply().catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([['rejected', () => Promise.reject(new Error('PRIVATE_TRANSPORT'))], ['thrown', () => { throw new Error('PRIVATE_TRANSPORT'); }]])(
    'keeps a %s write uncertain and does not leak the error', async (_label, fail) => {
      scriptContext();
      const original = db.builder.maybeSingle.getMockImplementation();
      let calls = 0;
      db.builder.maybeSingle.mockImplementation((...args) => (++calls === 5 ? fail() : original(...args)));
      const failure = await apply().catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
      expect(db.builder.update).toHaveBeenCalledTimes(1);
      expect(audit.log).not.toHaveBeenCalled();
    });

  it('keeps a failed required audit uncertain because the status was already changed', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(apply()).rejects.toMatchObject(unavailable);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ required: true }));
  });

  it.each([
    [{ expected: { ...h.overrideContext(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ taskId: OTHER_ID }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }],
    [{ actorCtx: undefined }], [{ expected: { ...h.overrideContext(), member_role: 'member' } }],
    [{ parameters: h.parameters({ status: 'in_progress' }) }], [{ parameters: h.parameters({ task_id: OTHER_ID }) }],
    [{ parameters: h.parameters({ status: 'overdue' }) }], [{ parameters: { ...h.parameters(), completed_at: h.EXECUTION_TIME } }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary overrideTaskStatus route behaviour', () => {
  it('is unchanged: it still has no reviewed-field guard (documented, out of scope for the agent)', () => {
    expect(tasks.overrideTaskStatus.length).toBe(1);
    expect(typeof tasks.overrideReviewedTaskStatus).toBe('function');
  });
});
