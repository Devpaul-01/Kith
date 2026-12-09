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
const logger = require('../../../src/utils/logger');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-container-completion');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'container-completion-boundary-test' };
const unavailable = { code: 'CONTAINER_COMPLETION_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const count = (value) => ({ data: null, count: value, error: null });
const PARTICIPANTS = [{ workspace_member_id: h.ACTOR_ID }, { workspace_member_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
  { workspace_member_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }];

// Read order: actor, container, participant count, open task count, unsettled entry count.
const contextScript = (changes = {}) => [
  response('actor' in changes ? changes.actor : h.actorRow()), response('container' in changes ? changes.container : h.containerRow()),
  'participants' in changes ? changes.participants : count(3), 'tasks' in changes ? changes.tasks : count(2),
  'entries' in changes ? changes.entries : count(1),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => containers.completeReviewedContainer({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  expected: h.completionContext(), parameters: h.parameters(), actorCtx, proposalId: h.PROPOSAL_ID, ...overrides });
// After the update: milestone insert, then the participants read for the notification.
const scriptWrite = ({ write = response(h.updatedRow()), milestone = response({ id: h.MILESTONE_ID }), recipients = response(PARTICIPANTS) } = {}, changes = {}) =>
  db.mockResponses(...contextScript(changes), write, milestone, recipients);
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
  for (const method of ['info', 'warn', 'error', 'debug']) logger[method].mockClear();
  jest.useFakeTimers({ now: new Date(h.EXECUTION_TIME), doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout',
    'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame',
    'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback'] });
});
afterEach(() => { jest.useRealTimers(); });

describe('getContainerCompletionContext', () => {
  it('reads the admin, the container and three head counts in order, returning only the safe snapshot', async () => {
    scriptContext({ container: h.containerRow({ public_token: 'never-selected', secret: 'PRIVATE' }) });
    const selected = await containers.getContainerCompletionContext(caller());
    expect(selected).toEqual(h.completionContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE|never-selected/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants', 'container_tasks', 'ledger_entries']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['is_active', true], ['is_proxy', false],
        ['id', h.CONTAINER_ID]].map((args) => ({ method: 'eq', args })),
      { method: 'is', args: ['deleted_at', null] }]));
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*/);
    expect(db.builder.select.mock.calls.slice(-3).map(([, options]) => options)).toEqual(Array(3).fill({ count: 'exact', head: true }));
    expectNoWrite();
  });

  it('counts only open tasks that are not deleted and only unsettled entries, scoped to the container', async () => {
    scriptContext();
    await containers.getContainerCompletionContext(caller());
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['container_id', h.CONTAINER_ID] },
      { method: 'in', args: ['status', ['pending', 'in_progress', 'overdue']] },
      { method: 'in', args: ['status', ['pending', 'proof_uploaded', 'disputed']] },
    ]));
    // Every count is scoped to the container, and the admin and container reads to the workspace.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'container_id')).toHaveLength(3);
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(2);
    // Soft-deleted tasks are excluded: the admin, the container and the task count each filter deleted_at.
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(3);
    // Settled entries (confirmed, resolved, reversed) are never counted as unsettled.
    expect(JSON.stringify(calls)).not.toMatch(/"confirmed"|"resolved"|"reversed"/);
  });

  it('accepts a recurring container with zero counts', async () => {
    scriptContext({ container: h.containerRow({ container_type: 'recurring', enable_money: false }), participants: count(0), tasks: count(0), entries: count(0) });
    await expect(containers.getContainerCompletionContext(caller())).resolves.toEqual(h.completionContext(
      { container_type: 'recurring', enable_money: false }, { participant_count: 0, open_task_count: 0, unsettled_entry_count: 0 }));
  });

  it.each(['workspaceId', 'containerId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(containers.getContainerCompletionContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'], [{ container: null }, 'NOT_FOUND'],
    [{ container: h.containerRow({ status: 'completed' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ status: 'archived' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ status: 'cancelled' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ completed_at: h.EXECUTION_TIME }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ outcome_details: 'Already written' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: h.containerRow({ outcome_files: [{ url: 'https://example.test/a.pdf' }] }) }, 'BUSINESS_RULE_VIOLATION'],
  ])('maps scope and eligibility failures to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(containers.getContainerCompletionContext(caller())).rejects.toMatchObject({ code });
  });

  it('does not run the count reads when the container is ineligible', async () => {
    scriptContext({ container: h.containerRow({ outcome_details: 'x' }) });
    await expect(containers.getContainerCompletionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers']);
  });

  it.each([
    [{ container: h.containerRow({ id: OTHER_ID }) }], [{ container: h.containerRow({ workspace_id: OTHER_ID }) }],
    [{ container: h.containerRow({ name: '' }) }], [{ container: h.containerRow({ updated_at: 'bad' }) }],
    [{ container: h.containerRow({ outcome_files: null }) }], [{ container: h.containerRow({ container_type: 'other' }) }],
    [{ container: h.containerRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ participants: { data: null, count: null, error: null } }], [{ participants: count(-1) }], [{ tasks: count(1.5) }],
    [{ entries: { data: null, count: '1', error: null } }], [{ tasks: { data: null, count: 1, error: { message: 'PRIVATE' } } }],
  ])('keeps malformed, unscoped or uncountable reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await containers.getContainerCompletionContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.actorRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await containers.getContainerCompletionContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('completeReviewedContainer', () => {
  it('re-reads the context, completes with one conditional write, audits, then creates the milestone and notifies', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result({ updated_at: h.DB_CLOCK_TIME }));
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants', 'container_tasks',
      'ledger_entries', 'containers', 'milestones', 'container_participants']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(updateCall().args[0]).toEqual({ status: 'completed', completed_at: h.EXECUTION_TIME, outcome_details: null, updated_at: h.EXECUTION_TIME });
    const writeCalls = db.getCalls().slice(db.getCalls().findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'eq', args: ['status', 'active'] },
      { method: 'eq', args: ['updated_at', h.REVIEWED_TIME] }, { method: 'is', args: ['deleted_at', null] }, { method: 'is', args: ['completed_at', null] },
      { method: 'is', args: ['outcome_details', null] },
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.CONTAINER_COMPLETED,
      targetType: 'container', targetId: h.CONTAINER_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        previous_status: 'active', milestone_id: h.MILESTONE_ID, participant_count: 3, open_task_count: 2, unsettled_entry_count: 1 } });
    expect(db.builder.insert).toHaveBeenCalledWith({ id: h.MILESTONE_ID, workspace_id: actor.workspace.id, title: 'Family savings pool completed',
      milestone_date: '2026-12-07', description: null, milestone_type: 'custom', created_by: h.ACTOR_ID });
    expect(notification.send).toHaveBeenCalledWith({ type: 'container_completed', workspaceId: actor.workspace.id,
      recipientIds: PARTICIPANTS.map((p) => p.workspace_member_id), referenceType: 'container', referenceId: h.CONTAINER_ID,
      variables: { container: 'Family savings pool' } });
  });

  it('writes the reviewed outcome details to the container and the milestone description, never outcome files', async () => {
    scriptWrite({ write: response(h.updatedRow({ outcome_details: 'Raised 4,000' })) });
    await expect(apply({ parameters: h.parameters({ outcome_details: 'Raised 4,000' }) }))
      .resolves.toMatchObject({ outcome_details: 'Raised 4,000', milestone: { outcome: 'created' } });
    expect(updateCall().args[0]).toEqual({ status: 'completed', completed_at: h.EXECUTION_TIME, outcome_details: 'Raised 4,000', updated_at: h.EXECUTION_TIME });
    expect(Object.keys(updateCall().args[0])).not.toContain('outcome_files');
    expect(db.builder.insert.mock.calls[0][0].description).toBe('Raised 4,000');
    expect(JSON.stringify(db.builder.select.mock.calls.slice(-3))).not.toContain('outcome_files');
  });

  it('accepts the database-clock update time set by the updated_at trigger, which differs from the application clock', async () => {
    scriptWrite({ write: response(h.updatedRow({ updated_at: '2026-12-07T10:00:00.731Z' })) });
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-07T10:00:00.731Z' }));
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite({ write: response({ ...h.updatedRow(), public_token: 'PRIVATE', outcome_files: [{ url: 'https://example.test/a.pdf' }] }) });
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|example\.test/);
    expect(Object.keys(result).sort()).toEqual(['completed_at', 'container_id', 'milestone', 'outcome_details', 'status', 'updated_at']);
  });

  it('stamps the completion time from the execution clock', async () => {
    scriptWrite();
    await apply();
    expect(updateCall().args[0].completed_at).toBe(h.EXECUTION_TIME);
    expect(updateCall().args[0].completed_at).not.toBe(h.REVIEWED_TIME);
  });

  it('never touches tasks, ledger entries or participants', async () => {
    scriptWrite();
    await apply();
    const written = db.client.from.mock.calls.map(([table]) => table);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.insert).toHaveBeenCalledTimes(1);
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(written.filter((table) => ['container_tasks', 'ledger_entries'].includes(table))).toHaveLength(2);
    expect(db.client.rpc).not.toHaveBeenCalled();
  });

  it('treats any change to the container, its counts or the admin after review as a conflict without writing', async () => {
    for (const changes of [{ container: h.containerRow({ name: 'Renamed' }) }, { container: h.containerRow({ updated_at: '2026-12-06T00:00:00.000Z' }) },
      { container: h.containerRow({ enable_tasks: false }) }, { container: h.containerRow({ container_type: 'recurring' }) },
      { participants: count(4) }, { tasks: count(5) }, { entries: count(0) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([
    [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ container: null }], [{ container: h.containerRow({ status: 'completed' }) }],
    [{ container: h.containerRow({ status: 'archived' }) }], [{ container: h.containerRow({ outcome_details: 'x' }) }],
    [{ container: h.containerRow({ completed_at: h.EXECUTION_TIME }) }],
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

  it('treats zero matched rows as a definite conflict with no audit, milestone or notification', async () => {
    scriptWrite({ write: response(null) });
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.CONTAINER_ID })],
    ['a different container', response(h.updatedRow({ id: OTHER_ID }))], ['a different status', response(h.updatedRow({ status: 'archived' }))],
    ['a missing completion time', response(h.updatedRow({ completed_at: null }))],
    ['a stale completion time', response(h.updatedRow({ completed_at: h.REVIEWED_TIME }))],
    ['different outcome details', response(h.updatedRow({ outcome_details: 'Other' }))],
    ['an update time that did not move forward', response(h.updatedRow({ updated_at: h.REVIEWED_TIME }))],
    ['an earlier update time', response(h.updatedRow({ updated_at: '2026-11-01T00:00:00.000Z' }))],
  ])('keeps %s uncertain with no audit, milestone or notification', async (_label, write) => {
    scriptWrite({ write });
    const failure = await apply().catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    expect(audit.log).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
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
      expect(db.builder.insert).not.toHaveBeenCalled();
    });

  it('keeps a failed required audit uncertain, and creates no milestone or notification', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(apply()).rejects.toMatchObject(unavailable);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ required: true }));
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
  });

  describe('best-effort follow-ups', () => {
    it.each([
      ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no returned row', response(null)],
      ['a different returned id', response({ id: OTHER_ID })],
    ])('reports the milestone as unconfirmed after %s, still succeeds and still notifies', async (_label, milestone) => {
      scriptWrite({ milestone });
      await expect(apply()).resolves.toMatchObject({ status: 'completed', milestone: { milestone_id: h.MILESTONE_ID, outcome: 'unconfirmed' } });
      expect(logger.error).toHaveBeenCalled();
      expect(notification.send).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledTimes(1);
    });

    it('reports the milestone as unconfirmed when the insert throws, without failing the completion', async () => {
      db.mockResponses(...contextScript(), response(h.updatedRow()), response(PARTICIPANTS));
      let calls = 0;
      db.builder.maybeSingle.mockImplementation((...args) => (++calls === 4 ? Promise.reject(new Error('PRIVATE_INSERT')) : originalMaybeSingle(...args)));
      const result = await apply();
      expect(result.milestone.outcome).toBe('unconfirmed');
      expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/never/);
      expect(audit.log).toHaveBeenCalledTimes(1);
    });

    it('swallows a notification failure and still returns the certified receipt', async () => {
      scriptWrite();
      notification.send.mockRejectedValue(new Error('PRIVATE_NOTIFY'));
      await expect(apply()).resolves.toEqual(h.result({ updated_at: h.DB_CLOCK_TIME }));
      expect(logger.error).toHaveBeenCalled();
    });

    it('does not notify when the participant read fails or finds nobody', async () => {
      scriptWrite({ recipients: { data: null, error: { message: 'PRIVATE' } } });
      await expect(apply()).resolves.toMatchObject({ milestone: { outcome: 'created' } });
      expect(notification.send).not.toHaveBeenCalled();
      db.reset(); notification.send.mockClear();
      scriptWrite({ recipients: response([]) });
      await expect(apply()).resolves.toMatchObject({ status: 'completed' });
      expect(notification.send).not.toHaveBeenCalled();
    });
  });

  it.each([
    [{ expected: { ...h.completionContext(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }],
    [{ actorCtx: undefined }], [{ expected: { ...h.completionContext(), member_role: 'member' } }],
    [{ parameters: h.parameters({ container_id: OTHER_ID }) }], [{ parameters: h.parameters({ outcome_details: '' }) }],
    [{ parameters: { ...h.parameters(), outcome_files: [] } }], [{ parameters: { ...h.parameters(), completed_at: h.EXECUTION_TIME } }],
    [{ expected: undefined }], [{ parameters: undefined }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary completeContainer route behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof containers.completeContainer).toBe('function');
    expect(typeof containers.completeReviewedContainer).toBe('function');
    expect(containers.completeContainer).not.toBe(containers.completeReviewedContainer);
  });
});
