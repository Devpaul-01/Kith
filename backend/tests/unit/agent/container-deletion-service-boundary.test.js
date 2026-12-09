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

const containers = require('../../../src/services/container.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-container-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'container-deletion-boundary-test' };
const unavailable = { code: 'CONTAINER_DELETION_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const count = (value) => ({ data: null, count: value, error: null });

// Read order: actor, container, participants, tasks, ledger entries, unsettled entries, paid entries (last).
const contextScript = (changes = {}) => [
  response('actor' in changes ? changes.actor : h.actorRow()), response('container' in changes ? changes.container : h.containerRow()),
  'participants' in changes ? changes.participants : count(3), 'tasks' in changes ? changes.tasks : count(4),
  'ledger' in changes ? changes.ledger : count(6), 'unsettled' in changes ? changes.unsettled : count(2),
  'paid' in changes ? changes.paid : count(0),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => containers.deleteReviewedContainer({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  expected: h.deletionContext(), parameters: h.parameters(), actorCtx, proposalId: h.PROPOSAL_ID, ...overrides });
const scriptWrite = (write = response(h.updatedRow()), changes = {}) => db.mockResponses(...contextScript(changes), write);
const updateCall = () => db.getCalls().find((call) => call.method === 'update');
const expectNoWrite = () => {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
};

beforeEach(() => {
  db.reset(); db.builder.maybeSingle.mockImplementation(originalMaybeSingle);
  audit.log.mockReset().mockResolvedValue(); notification.send.mockReset().mockResolvedValue();
  jest.useFakeTimers({ now: new Date(h.EXECUTION_TIME), doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout',
    'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame',
    'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback'] });
});
afterEach(() => { jest.useRealTimers(); });

describe('getContainerDeletionContext', () => {
  it('reads the admin, the container and five head counts in order, returning only the safe snapshot', async () => {
    scriptContext({ container: h.containerRow({ public_token: 'never-selected', secret: 'PRIVATE' }) });
    const selected = await containers.getContainerDeletionContext(caller());
    expect(selected).toEqual(h.deletionContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE|never-selected/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants', 'container_tasks',
      'ledger_entries', 'ledger_entries', 'ledger_entries']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['is_active', true], ['is_proxy', false],
        ['id', h.CONTAINER_ID]].map((args) => ({ method: 'eq', args }))]));
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'container_id')).toHaveLength(5);
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(2);
    // The admin, the container and the task count each filter soft-deleted rows.
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(3);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*/);
    expect(db.builder.select.mock.calls.slice(-5).map(([, options]) => options)).toEqual(Array(5).fill({ count: 'exact', head: true }));
    expectNoWrite();
  });

  it('counts unsettled entries and checks the paid statuses last', async () => {
    scriptContext();
    await containers.getContainerDeletionContext(caller());
    const statuses = db.getCalls().filter((call) => call.method === 'in').map((call) => call.args);
    expect(statuses).toEqual([['status', ['pending', 'proof_uploaded', 'disputed']], ['status', ['confirmed', 'resolved']]]);
  });

  it.each(['active', 'completed', 'archived', 'cancelled'])('accepts a %s container, including a recurring one with zero counts', async (status) => {
    scriptContext({ container: h.containerRow({ status, container_type: 'recurring', enable_money: false }), participants: count(0), tasks: count(0),
      ledger: count(0), unsettled: count(0) });
    await expect(containers.getContainerDeletionContext(caller())).resolves.toEqual(h.deletionContext(
      { status, container_type: 'recurring', enable_money: false },
      { participant_count: 0, task_count: 0, ledger_entry_count: 0, unsettled_entry_count: 0 }));
  });

  it.each(['workspaceId', 'containerId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(containers.getContainerDeletionContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'], [{ container: null }, 'NOT_FOUND'],
    [{ paid: count(1) }, 'BUSINESS_RULE_VIOLATION'], [{ paid: count(25) }, 'BUSINESS_RULE_VIOLATION'],
  ])('maps scope and paid-entry restrictions to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(containers.getContainerDeletionContext(caller())).rejects.toMatchObject({ code });
  });

  it('refuses a container with confirmed or resolved entries with the ordinary message', async () => {
    scriptContext({ paid: count(2) });
    await expect(containers.getContainerDeletionContext(caller())).rejects.toThrow('Cannot delete a container with confirmed (or resolved) ledger entries');
  });

  it.each([
    [{ container: h.containerRow({ id: OTHER_ID }) }], [{ container: h.containerRow({ workspace_id: OTHER_ID }) }],
    [{ container: h.containerRow({ name: '' }) }], [{ container: h.containerRow({ updated_at: 'bad' }) }],
    [{ container: h.containerRow({ container_type: 'other' }) }], [{ container: h.containerRow({ status: 'deleted' }) }],
    [{ container: h.containerRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ participants: { data: null, count: null, error: null } }], [{ participants: count(-1) }], [{ tasks: count(1.5) }],
    [{ ledger: { data: null, count: '1', error: null } }], [{ unsettled: { data: null, count: 1, error: { message: 'PRIVATE' } } }],
    [{ paid: { data: null, count: null, error: null } }], [{ paid: { data: null, count: 0, error: { message: 'PRIVATE' } } }],
  ])('keeps malformed, unscoped or uncountable reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await containers.getContainerDeletionContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.actorRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await containers.getContainerDeletionContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('deleteReviewedContainer', () => {
  it('re-reads the context, soft-deletes with one conditional write, then audits', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants', 'container_tasks',
      'ledger_entries', 'ledger_entries', 'ledger_entries', 'containers']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(updateCall().args[0]).toEqual({ deleted_at: h.EXECUTION_TIME, updated_at: h.EXECUTION_TIME });
    const writeCalls = db.getCalls().slice(db.getCalls().findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'eq', args: ['status', 'active'] },
      { method: 'eq', args: ['updated_at', h.REVIEWED_TIME] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.CONTAINER_DELETED,
      targetType: 'container', targetId: h.CONTAINER_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        previous_status: 'active', participant_count: 3, task_count: 4, ledger_entry_count: 6, unsettled_entry_count: 2 } });
  });

  it.each(['completed', 'archived', 'cancelled'])('conditions the update on the reviewed %s status', async (status) => {
    scriptWrite(response(h.updatedRow({ status })), { container: h.containerRow({ status }) });
    await expect(apply({ expected: h.deletionContext({ status }) })).resolves.toEqual(h.result({ status }));
    expect(db.getCalls()).toEqual(expect.arrayContaining([{ method: 'eq', args: ['status', status] }]));
  });

  it('writes only deleted_at and updated_at: never status, tasks, ledger entries, participants or proofs, and sends nothing', async () => {
    scriptWrite();
    await apply();
    expect(Object.keys(updateCall().args[0]).sort()).toEqual(['deleted_at', 'updated_at']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
    expect(db.client.from.mock.calls.map(([table]) => table).filter((table) => table === 'containers')).toHaveLength(2);
  });

  it('accepts the database-clock update time set by the updated_at trigger, which differs from the application clock', async () => {
    scriptWrite(response(h.updatedRow({ updated_at: '2026-12-07T10:00:00.731Z' })));
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-07T10:00:00.731Z' }));
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite(response({ ...h.updatedRow(), public_token: 'PRIVATE', name: 'PRIVATE_NAME' }));
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
    expect(Object.keys(result).sort()).toEqual(['container_id', 'deleted_at', 'status', 'updated_at']);
  });

  it('re-checks the paid-entry restriction at execution, last before the write', async () => {
    scriptContext({ paid: count(1) });
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expectNoWrite();
  });

  it('treats any change to the container, its counts or the admin after review as a conflict without writing', async () => {
    for (const changes of [{ container: h.containerRow({ name: 'Renamed' }) }, { container: h.containerRow({ updated_at: '2026-12-06T00:00:00.000Z' }) },
      { container: h.containerRow({ status: 'archived' }) }, { container: h.containerRow({ enable_tasks: false }) },
      { participants: count(4) }, { tasks: count(5) }, { ledger: count(7) }, { unsettled: count(0) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([
    [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ container: null }], [{ paid: count(1) }],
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
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.CONTAINER_ID })],
    ['a different container', response(h.updatedRow({ id: OTHER_ID }))], ['a different status', response(h.updatedRow({ status: 'cancelled' }))],
    ['a missing deletion time', response(h.updatedRow({ deleted_at: null }))],
    ['a stale deletion time', response(h.updatedRow({ deleted_at: h.REVIEWED_TIME }))],
    ['an update time that did not move forward', response(h.updatedRow({ updated_at: h.REVIEWED_TIME }))],
    ['an earlier update time', response(h.updatedRow({ updated_at: '2026-11-01T00:00:00.000Z' }))],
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
      db.builder.maybeSingle.mockImplementation((...args) => (++calls === 3 ? fail() : originalMaybeSingle(...args)));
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
    [{ expected: { ...h.deletionContext(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }],
    [{ actorCtx: undefined }], [{ expected: { ...h.deletionContext(), member_role: 'member' } }],
    [{ expected: h.deletionContext({}, { paid_entry_count: 1 }) }],
    [{ parameters: h.parameters({ container_id: OTHER_ID }) }], [{ parameters: { ...h.parameters(), force: true } }],
    [{ parameters: { ...h.parameters(), deleted_at: h.EXECUTION_TIME } }], [{ expected: undefined }], [{ parameters: undefined }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary deleteContainer route behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof containers.deleteContainer).toBe('function');
    expect(containers.deleteContainer).not.toBe(containers.deleteReviewedContainer);
  });
});
