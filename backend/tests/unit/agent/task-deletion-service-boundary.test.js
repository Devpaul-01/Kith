// The actual service is exercised; PostgreSQL row matching is integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/notification.service');
jest.mock('../../../src/services/audit.service');
jest.mock('../../../src/services/storage.service');
jest.mock('../../../src/queues');

const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const logger = require('../../../src/utils/logger');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-task-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'task-deletion-boundary-test' };
const unavailable = { code: 'TASK_DELETION_UNAVAILABLE', statusCode: 503 };
const storage = require('../../../src/services/storage.service');
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, taskId: h.TASK_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const NOW = new Date(h.EXECUTION_TIME);

// Read order: workspace, admin, container, task.
const contextScript = (changes = {}) => [
  response('workspace' in changes ? changes.workspace : h.workspaceRow()), response('actor' in changes ? changes.actor : h.actorRow()),
  response('container' in changes ? changes.container : h.containerRow()), response('task' in changes ? changes.task : h.taskRow()),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => tasks.deleteReviewedTask({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, taskId: h.TASK_ID,
  expected: h.deletionContext(), actorCtx, proposalId: h.PROPOSAL_ID, now: NOW, ...overrides });
const scriptWrite = (write = response(h.updatedRow()), changes = {}) => db.mockResponses(...contextScript(changes), write);
const expectNoWrite = () => {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
};

beforeEach(() => {
  db.reset(); db.builder.maybeSingle.mockImplementation(originalMaybeSingle);
  audit.log.mockReset().mockResolvedValue(); notification.send.mockReset().mockResolvedValue(); logger.error.mockClear();
});

describe('getTaskDeletionContext', () => {
  it('reads workspace, admin, container and task in order, returning only the safe snapshot', async () => {
    scriptContext({ task: h.taskRow({ description: 'PRIVATE_DESC', completion_note: 'PRIVATE_NOTE', admin_note: 'PRIVATE_ADMIN_NOTE' }) });
    const selected = await tasks.getTaskDeletionContext(caller());
    expect(selected).toEqual(h.deletionContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'containers', 'container_tasks']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.workspace.id], ['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'],
        ['is_active', true], ['is_proxy', false], ['id', h.CONTAINER_ID], ['id', h.TASK_ID], ['container_id', h.CONTAINER_ID]]
        .map((args) => ({ method: 'eq', args })),
    ]));
    // Workspace scope: the actor and the container; tasks have no workspace_id and are scoped by their container.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(2);
    // The workspace, the container and the task all exclude soft-deleted rows (and the actor).
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(4);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*/);
    expectNoWrite();
  });

  it('counts the stored proofs as attachments and never returns file metadata', async () => {
    scriptContext({ task: h.taskRow({ proofs: h.proofs(0) }) });
    await expect(tasks.getTaskDeletionContext(caller())).resolves.toEqual(h.deletionContext({}, {}, { attachment_count: 0 }));
    scriptContext({ task: h.taskRow({ proofs: h.proofs(7) }) });
    const selected = await tasks.getTaskDeletionContext(caller());
    expect(selected.effects).toEqual({ attachment_count: 7 });
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE|proof-/);
  });

  it.each(['active', 'completed', 'archived', 'cancelled'])('allows a %s container', async (status) => {
    scriptContext({ container: h.containerRow({ status }) });
    await expect(tasks.getTaskDeletionContext(caller())).resolves.toEqual(h.deletionContext({ status }));
  });

  it.each([
    ['pending', { status: 'pending' }], ['completed and confirmed', { status: 'completed', completed_at: '2026-12-01T10:00:00.000Z',
      admin_confirmed_at: '2026-12-02T10:00:00.000Z' }], ['cancelled', { status: 'cancelled' }], ['unassigned', { assigned_to: null }],
    ['without a due date', { due_date: null }],
  ])('selects a %s task', async (_label, changes) => {
    scriptContext({ task: h.taskRow(changes) });
    const selected = await tasks.getTaskDeletionContext(caller());
    expect(selected.task).toEqual(h.deletionContext({}, changes).task);
  });

  it.each(['workspaceId', 'containerId', 'taskId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(tasks.getTaskDeletionContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ workspace: null }, 'NOT_FOUND'], [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'],
    [{ container: null }, 'NOT_FOUND'], [{ task: null }, 'NOT_FOUND'],
  ])('maps scope failures to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(tasks.getTaskDeletionContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ workspace: h.workspaceRow({ id: OTHER_ID }) }], [{ workspace: h.workspaceRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ container: h.containerRow({ id: OTHER_ID }) }], [{ container: h.containerRow({ workspace_id: OTHER_ID }) }],
    [{ container: h.containerRow({ deleted_at: h.REVIEWED_TIME }) }], [{ container: h.containerRow({ status: 'unknown' }) }],
    [{ container: h.containerRow({ name: '' }) }], [{ task: h.taskRow({ id: OTHER_ID }) }], [{ task: h.taskRow({ container_id: OTHER_ID }) }],
    [{ task: h.taskRow({ title: '' }) }], [{ task: h.taskRow({ title: 'x'.repeat(201) }) }], [{ task: h.taskRow({ status: 'unknown' }) }],
    [{ task: h.taskRow({ updated_at: 'bad' }) }], [{ task: h.taskRow({ assigned_to: 'bad' }) }], [{ task: h.taskRow({ due_date: 'tomorrow' }) }],
    [{ task: h.taskRow({ proofs: 'none' }) }], [{ task: h.taskRow({ proofs: null }) }], [{ task: h.taskRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ task: h.taskRow({ completed_at: 'bad' }) }],
  ])('keeps malformed or unscoped reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await tasks.getTaskDeletionContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.workspaceRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await tasks.getTaskDeletionContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('deleteReviewedTask', () => {
  it('re-reads the context, soft-deletes with one conditional update, then audits', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'containers', 'container_tasks', 'container_tasks']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.update).toHaveBeenCalledWith({ deleted_at: h.EXECUTION_TIME });
    const calls = db.getCalls();
    const writeCalls = calls.slice(calls.findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.TASK_ID] }, { method: 'eq', args: ['container_id', h.CONTAINER_ID] }, { method: 'eq', args: ['status', 'in_progress'] },
      { method: 'eq', args: ['updated_at', h.REVIEWED_TIME] }, { method: 'is', args: ['deleted_at', null] },
      { method: 'eq', args: ['assigned_to', h.ASSIGNEE_ID] },
      { method: 'select', args: ['id, container_id, deleted_at, updated_at'] },
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.TASK_DELETED,
      targetType: 'task', targetId: h.TASK_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        container_id: h.CONTAINER_ID, deletion: 'soft', previous_status: 'in_progress', was_assigned: true, attachment_count: 3 } });
    expect(AUDIT_ACTIONS.TASK_DELETED).toBe('task.deleted');
  });

  it('matches an unassigned task with IS NULL and records that it was unassigned', async () => {
    scriptWrite(response(h.updatedRow()), { task: h.taskRow({ assigned_to: null }) });
    await expect(apply({ expected: h.deletionContext({}, { assigned_to: null }) })).resolves.toEqual(h.result());
    expect(db.getCalls()).toEqual(expect.arrayContaining([{ method: 'is', args: ['assigned_to', null] }]));
    expect(db.getCalls().filter((c) => c.method === 'eq' && c.args[0] === 'assigned_to')).toHaveLength(0);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ was_assigned: false }) }));
  });

  it('never hard-deletes, never touches proofs, files or other tables, and notifies nobody', async () => {
    scriptWrite();
    await apply();
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(db.builder.update.mock.calls).toEqual([[{ deleted_at: h.EXECUTION_TIME }]]);
    expect(db.client.from.mock.calls.map(([table]) => table).slice(-1)).toEqual(['container_tasks']);
    expect(notification.send).not.toHaveBeenCalled();
    for (const name of ['remove', 'removeProof', 'deleteFile', 'deleteObject']) {
      if (typeof storage[name] === 'function') expect(storage[name]).not.toHaveBeenCalled();
    }
  });

  it('requires the update-time to move forward from the database clock and the deletion time to be exact', async () => {
    scriptWrite(response(h.updatedRow({ updated_at: '2026-12-10T12:00:05.000Z' })));
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-10T12:00:05.000Z' }));
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite(response({ ...h.updatedRow(), title: 'PRIVATE_TITLE', proofs: h.proofs(2) }));
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
    expect(Object.keys(result).sort()).toEqual(['container_id', 'deleted_at', 'task_id', 'updated_at']);
  });

  it('treats any change to the task, its attachments, container or admin after review as a conflict without writing', async () => {
    for (const changes of [{ task: h.taskRow({ title: 'Renamed' }) }, { task: h.taskRow({ updated_at: '2026-12-06T00:00:00.000Z' }) },
      { task: h.taskRow({ status: 'completed' }) }, { task: h.taskRow({ assigned_to: null }) }, { task: h.taskRow({ due_date: '2026-12-25' }) },
      { task: h.taskRow({ completed_at: '2026-12-01T10:00:00.000Z' }) }, { task: h.taskRow({ admin_confirmed_at: '2026-12-01T10:00:00.000Z' }) },
      { task: h.taskRow({ proofs: h.proofs(2) }) }, { task: h.taskRow({ proofs: h.proofs(4) }) },
      { container: h.containerRow({ name: 'Renamed' }) }, { container: h.containerRow({ status: 'completed' }) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([[{ workspace: null }], [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ container: null }], [{ task: null }]])(
    'treats lost eligibility as a definite conflict without writing %#', async (changes) => {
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
    ['a different task', response(h.updatedRow({ id: OTHER_ID }))], ['a different container', response(h.updatedRow({ container_id: OTHER_ID }))],
    ['a missing deletion time', response(h.updatedRow({ deleted_at: null }))],
    ['a different deletion time', response(h.updatedRow({ deleted_at: '2026-12-10T12:00:01.000Z' }))],
    ['an update time that did not move', response(h.updatedRow({ updated_at: h.REVIEWED_TIME }))],
    ['an update time that moved backwards', response(h.updatedRow({ updated_at: '2026-11-01T00:00:00.000Z' }))],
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
      let calls = 0;
      db.builder.maybeSingle.mockImplementation((...args) => (++calls === 5 ? fail() : originalMaybeSingle(...args)));
      const failure = await apply().catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
      expect(db.builder.update).toHaveBeenCalledTimes(1);
      expect(audit.log).not.toHaveBeenCalled();
    });

  it('keeps a failed required audit uncertain', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(apply()).rejects.toMatchObject(unavailable);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ required: true }));
  });

  it.each([
    [{ expected: { ...h.deletionContext(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ taskId: OTHER_ID }], [{ taskId: 'x' }],
    [{ containerId: 'x' }], [{ proposalId: 'x' }], [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }],
    [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }], [{ actorCtx: undefined }],
    [{ expected: { ...h.deletionContext(), member_role: 'member' } }], [{ expected: h.deletionContext({}, {}, { attachment_count: -1 }) }],
    [{ expected: h.deletionContext({}, { admin_note: 'x' }) }], [{ expected: undefined }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary deleteTask behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof tasks.deleteTask).toBe('function');
    expect(tasks.deleteTask).not.toBe(tasks.deleteReviewedTask);
  });
});
