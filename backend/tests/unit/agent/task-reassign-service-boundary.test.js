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
jest.mock('../../../src/services/export.service');

const tasks = require('../../../src/services/task.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const logger = require('../../../src/utils/logger');
const { ConflictError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { context, member } = require('../../helpers/agent-dispute-raise');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '77777777-7777-4777-8777-777777777777';
const ASSIGNEE_ID = '55555555-5555-4555-8555-555555555555';
const PREVIOUS_ID = '66666666-6666-4666-8666-666666666666';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const unavailable = { code: 'TASK_REASSIGN_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, taskId: TASK_ID,
  assigneeId: ASSIGNEE_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const rows = {
  workspace: (c = {}) => ({ id: actor.workspace.id, deleted_at: null, ...c }),
  actor: (c = {}) => member({ role: 'admin', ...c }),
  container: (c = {}) => ({ id: CONTAINER_ID, workspace_id: actor.workspace.id, name: 'Wedding', status: 'active', enable_tasks: true,
    updated_at: UPDATED_AT, deleted_at: null, ...c }),
  task: (c = {}) => ({ id: TASK_ID, container_id: CONTAINER_ID, title: 'Tent setup', status: 'pending', assigned_to: PREVIOUS_ID,
    admin_confirmed_at: null, deleted_at: null, updated_at: UPDATED_AT, private_note: 'never selected', ...c }),
  assignee: (c = {}) => ({ id: ASSIGNEE_ID, workspace_id: actor.workspace.id, display_name: 'Grace', role: 'member', is_active: true,
    is_proxy: false, updated_at: UPDATED_AT, deleted_at: null, ...c }),
  participant: (c = {}) => ({ id: OTHER_ID, container_id: CONTAINER_ID, workspace_member_id: ASSIGNEE_ID, tasks_enabled: true,
    added_at: UPDATED_AT, ...c }),
};
function script(overrides = {}) {
  const order = ['workspace', 'actor', 'container', 'task', 'assignee', 'participant'];
  db.mockResponses(...order.map((key) => response(key in overrides ? overrides[key] : rows[key]())));
}
const reviewed = (changes = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Wedding', status: 'active', enable_tasks: true, updated_at: UPDATED_AT },
  task: { task_id: TASK_ID, title: 'Tent setup', status: 'pending', assigned_to: PREVIOUS_ID, updated_at: UPDATED_AT, ...changes.task },
  assignee: { member_id: ASSIGNEE_ID, display_name: 'Grace', member_role: 'member', is_active: true, is_proxy: false,
    member_updated_at: UPDATED_AT, participant_id: OTHER_ID, participant_added_at: UPDATED_AT, tasks_enabled: true } });
const ACTOR_CTX = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null };
const reassign = (changes = {}) => tasks.reassignReviewedTask({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, taskId: TASK_ID,
  expected: reviewed(), actorCtx: ACTOR_CTX, actorDisplayName: 'Ada', proposalId: OTHER_ID, ...changes });
const updatedRow = (changes = {}) => ({ id: TASK_ID, assigned_to: ASSIGNEE_ID, updated_at: '2026-11-26T11:00:00.000000+00:00', ...changes });
// Reviewed execution reads the assignee and participant again, then writes once.
const scriptWrite = (write = response(updatedRow())) => db.mockResponses(response(rows.assignee()), response(rows.participant()), write);

beforeEach(() => { db.reset(); jest.clearAllMocks(); audit.log.mockResolvedValue(); notification.send.mockResolvedValue(); });

describe('getTaskReassignmentContext', () => {
  it('returns only the reviewed identity and versions, scoped by workspace, container, admin and member', async () => {
    script();
    await expect(tasks.getTaskReassignmentContext(caller())).resolves.toEqual(reviewed());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'containers',
      'container_tasks', 'workspace_members', 'container_participants']);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*|private_note/);
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['role', 'admin'] }, { method: 'eq', args: ['user_id', actor.userId] },
      { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'eq', args: ['id', TASK_ID] },
      { method: 'eq', args: ['container_id', CONTAINER_ID] }, { method: 'eq', args: ['is_proxy', false] },
    ]));
    for (const method of ['insert', 'update', 'delete', 'upsert']) expect(db.builder[method]).not.toHaveBeenCalled();
  });

  it('does not filter the new assignee by proxy status, only the acting admin', async () => {
    script();
    await tasks.getTaskReassignmentContext(caller());
    const proxyFilters = db.getCalls().filter((c) => c.method === 'eq' && c.args[0] === 'is_proxy');
    expect(proxyFilters).toEqual([{ method: 'eq', args: ['is_proxy', false] }]);
  });

  it('accepts an active proxy participant as the new assignee and records that on the card', async () => {
    script({ assignee: rows.assignee({ is_proxy: true }) });
    await expect(tasks.getTaskReassignmentContext(caller())).resolves.toMatchObject({ assignee: { member_id: ASSIGNEE_ID, is_proxy: true } });
  });

  it.each([
    ['an inactive proxy', { assignee: rows.assignee({ is_proxy: true, is_active: false }) }, 'BUSINESS_RULE_VIOLATION'],
    ['a deleted proxy row', { assignee: rows.assignee({ is_proxy: true, deleted_at: UPDATED_AT }) }, 'TASK_REASSIGN_UNAVAILABLE'],
    ['a proxy who is not a participant', { assignee: rows.assignee({ is_proxy: true }), participant: null }, 'BUSINESS_RULE_VIOLATION'],
    ['a proxy participant without tasks enabled', { assignee: rows.assignee({ is_proxy: true }), participant: rows.participant({ tasks_enabled: false }) }, 'BUSINESS_RULE_VIOLATION'],
  ])('still refuses %s', async (_label, changes, code) => {
    script(changes);
    await expect(tasks.getTaskReassignmentContext(caller())).rejects.toMatchObject({ code });
  });

  it('allows an overdue task and an unassigned one', async () => {
    script({ task: rows.task({ status: 'overdue', assigned_to: null }) });
    await expect(tasks.getTaskReassignmentContext(caller())).resolves.toMatchObject({ task: { status: 'overdue', assigned_to: null } });
  });

  it.each(['workspaceId', 'containerId', 'taskId', 'assigneeId', 'callerId', 'userId'])('rejects malformed %s before reading', async (field) => {
    await expect(tasks.getTaskReassignmentContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ workspace: null }, 'NOT_FOUND'], [{ actor: null }, 'FORBIDDEN'], [{ actor: rows.actor({ role: 'member' }) }, 'FORBIDDEN'],
    [{ container: null }, 'NOT_FOUND'], [{ container: rows.container({ status: 'archived' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: rows.container({ enable_tasks: false }) }, 'BUSINESS_RULE_VIOLATION'], [{ task: null }, 'NOT_FOUND'],
    [{ task: rows.task({ status: 'in_progress' }) }, 'BUSINESS_RULE_VIOLATION'], [{ task: rows.task({ status: 'completed' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ task: rows.task({ admin_confirmed_at: UPDATED_AT }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ task: rows.task({ assigned_to: ASSIGNEE_ID }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ assignee: null }, 'NOT_FOUND'], [{ assignee: rows.assignee({ role: 'owner' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ participant: null }, 'BUSINESS_RULE_VIOLATION'], [{ participant: rows.participant({ tasks_enabled: false }) }, 'BUSINESS_RULE_VIOLATION'],
  ])('fails closed on missing or ineligible rows %#', async (changes, code) => {
    script(changes);
    await expect(tasks.getTaskReassignmentContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ workspace: rows.workspace({ id: OTHER_ID }) }], [{ container: rows.container({ id: OTHER_ID }) }],
    [{ container: rows.container({ workspace_id: OTHER_ID }) }], [{ task: rows.task({ id: OTHER_ID }) }],
    [{ task: rows.task({ container_id: OTHER_ID }) }], [{ task: rows.task({ title: '' }) }], [{ task: rows.task({ updated_at: 'bad' }) }],
    [{ assignee: rows.assignee({ id: OTHER_ID }) }], [{ participant: rows.participant({ workspace_member_id: OTHER_ID }) }],
  ])('keeps malformed or unscoped rows unavailable %#', async (changes) => {
    script(changes);
    await expect(tasks.getTaskReassignmentContext(caller())).rejects.toMatchObject(unavailable);
  });

  it.each([{ error: null }, { data: [], error: null }, { data: rows.workspace(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      await expect(tasks.getTaskReassignmentContext(caller())).rejects.toMatchObject(unavailable);
    });
});

describe('reassignReviewedTask', () => {
  it('re-checks the assignee, then updates only the reviewed version with one conditional write', async () => {
    scriptWrite();
    await expect(reassign()).resolves.toEqual({ task_id: TASK_ID, assigned_to: ASSIGNEE_ID, updated_at: '2026-11-26T11:00:00.000000+00:00' });
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'container_participants', 'container_tasks']);
    expect(db.getCalls().find((c) => c.method === 'update').args[0]).toMatchObject({ assigned_to: ASSIGNEE_ID });
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', TASK_ID] }, { method: 'eq', args: ['container_id', CONTAINER_ID] },
      { method: 'is', args: ['deleted_at', null] }, { method: 'is', args: ['admin_confirmed_at', null] },
      { method: 'eq', args: ['status', 'pending'] }, { method: 'eq', args: ['updated_at', UPDATED_AT] },
      { method: 'eq', args: ['assigned_to', PREVIOUS_ID] },
    ]));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ ...ACTOR_CTX, action: AUDIT_ACTIONS.TASK_REASSIGNED,
      targetType: 'task', targetId: TASK_ID, required: true,
      metadata: { agent_initiated: true, proposal_id: OTHER_ID, container_id: CONTAINER_ID, previous_assigned_to: PREVIOUS_ID, assigned_to: ASSIGNEE_ID } }));
    expect(notification.send).toHaveBeenCalledWith({ type: 'task_assigned', workspaceId: actor.workspace.id, recipientIds: [ASSIGNEE_ID],
      referenceType: 'task', referenceId: TASK_ID, variables: { actor: 'Ada', task_title: 'Tent setup' } });
  });

  it('reassigns to an active proxy participant with the same conditional write, audit and in-app notification request', async () => {
    db.mockResponses(response(rows.assignee({ is_proxy: true })), response(rows.participant()), response(updatedRow()));
    await expect(reassign({ expected: reviewed({ assignee: { is_proxy: true } }) })).resolves.toMatchObject({ task_id: TASK_ID, assigned_to: ASSIGNEE_ID });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.TASK_REASSIGNED, required: true }));
    expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'task_assigned', recipientIds: [ASSIGNEE_ID] }));
  });

  it('matches an unassigned task with an is-null condition', async () => {
    scriptWrite();
    await reassign({ expected: reviewed({ task: { assigned_to: null } }) });
    expect(db.getCalls()).toEqual(expect.arrayContaining([{ method: 'is', args: ['assigned_to', null] }]));
    expect(db.getCalls()).not.toEqual(expect.arrayContaining([{ method: 'eq', args: ['assigned_to', PREVIOUS_ID] }]));
  });

  it('treats a participant removed after review as a definite conflict without writing', async () => {
    db.mockResponses(response(rows.assignee()), response(null));
    await expect(reassign()).rejects.toBeInstanceOf(ConflictError);
    expect(db.builder.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats zero matched rows as a definite conflict with no audit or notification', async () => {
    scriptWrite(response(null));
    await expect(reassign()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }],
    ['a malformed row', response({ id: TASK_ID })], ['a different task', response(updatedRow({ id: OTHER_ID }))],
    ['a different assignee', response(updatedRow({ assigned_to: PREVIOUS_ID }))],
  ])('keeps %s uncertain with no audit', async (_label, write) => {
    scriptWrite(write);
    await expect(reassign()).rejects.toMatchObject(unavailable);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('keeps a failed required audit uncertain because the task was already reassigned', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(reassign()).rejects.toMatchObject(unavailable);
  });

  it('still succeeds when the notification fails, and says so in the log', async () => {
    scriptWrite();
    notification.send.mockRejectedValue(Object.assign(new Error('PRIVATE'), { code: 'NOTIFY_DOWN' }));
    await expect(reassign()).resolves.toMatchObject({ task_id: TASK_ID });
    expect(logger.warn).toHaveBeenCalledWith('Task reassignment notification failed', { taskId: TASK_ID, errorCode: 'NOTIFY_DOWN' });
  });

  it.each([
    [{ expected: { ...reviewed(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ taskId: OTHER_ID }],
    [{ expected: { member_role: 'admin' } }], [{ expected: reviewed({ task: { assigned_to: ASSIGNEE_ID } }) }],
  ])('rejects mismatched reviewed details before reading or writing %#', async (changes) => {
    await expect(reassign(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
