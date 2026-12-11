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

const milestones = require('../../../src/services/milestone.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const logger = require('../../../src/utils/logger');
const storage = require('../../../src/services/storage.service');
const { AUDIT_ACTIONS, AUDIT_ACTION_DESCRIPTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-milestone-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'milestone-deletion-boundary-test' };
const unavailable = { code: 'MILESTONE_DELETION_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, milestoneId: h.MILESTONE_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const NOW = new Date(h.EXECUTION_TIME);

// Read order: workspace, admin, milestone.
const contextScript = (changes = {}) => [
  response('workspace' in changes ? changes.workspace : h.workspaceRow()), response('actor' in changes ? changes.actor : h.actorRow()),
  'milestone' in changes ? changes.milestone : response(h.milestoneRow()),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => milestones.deleteReviewedMilestone({ workspaceId: actor.workspace.id, milestoneId: h.MILESTONE_ID,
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

describe('getMilestoneDeletionContext', () => {
  it('reads workspace, admin and the milestone in order, returning only the safe snapshot', async () => {
    scriptContext({ milestone: response(h.milestoneRow({ description: 'PRIVATE_DESC', photos: [{ path: 'PRIVATE/photo.png' }], created_by: 'PRIVATE' })) });
    const selected = await milestones.getMilestoneDeletionContext(caller());
    expect(selected).toEqual(h.deletionContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'milestones']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.workspace.id], ['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'],
        ['is_active', true], ['is_proxy', false], ['id', h.MILESTONE_ID]].map((args) => ({ method: 'eq', args })),
    ]));
    // Workspace scope: the actor and the milestone; the workspace, the actor and the milestone all exclude soft-deleted rows.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(2);
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(3);
    // The existing metadata-only detail read: no wildcard, no photos.
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*|photos/);
    expectNoWrite();
  });

  it.each([['birth', 'birth'], ['custom', 'custom'], ['death', 'death']])('selects a %s milestone', async (_label, milestone_type) => {
    scriptContext({ milestone: response(h.milestoneRow({ milestone_type })) });
    await expect(milestones.getMilestoneDeletionContext(caller())).resolves.toEqual(h.deletionContext({ milestone_type }));
  });

  it('selects a milestone without a description', async () => {
    scriptContext({ milestone: response(h.milestoneRow({ description: null })) });
    await expect(milestones.getMilestoneDeletionContext(caller())).resolves.toEqual(h.deletionContext());
  });

  it.each(['workspaceId', 'milestoneId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(milestones.getMilestoneDeletionContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ workspace: null }, 'NOT_FOUND'], [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'],
    [{ milestone: response(null) }, 'NOT_FOUND'],
  ])('maps scope failures to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(milestones.getMilestoneDeletionContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ workspace: h.workspaceRow({ id: OTHER_ID }) }], [{ workspace: h.workspaceRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ milestone: response(h.milestoneRow({ id: OTHER_ID })) }], [{ milestone: response(h.milestoneRow({ title: '' })) }],
    [{ milestone: response(h.milestoneRow({ title: 'x'.repeat(501) })) }], [{ milestone: response(h.milestoneRow({ milestone_type: 'party' })) }],
    [{ milestone: response(h.milestoneRow({ milestone_date: 'tomorrow' })) }], [{ milestone: response(h.milestoneRow({ updated_at: 'bad' })) }],
    [{ milestone: response(h.milestoneRow({ created_at: 'bad' })) }], [{ milestone: response([]) }],
    [{ milestone: { data: null, error: { message: 'PRIVATE_READ_ERROR' } } }],
  ])('keeps malformed or unscoped reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await milestones.getMilestoneDeletionContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.workspaceRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed workspace read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await milestones.getMilestoneDeletionContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('deleteReviewedMilestone', () => {
  it('re-reads the context, soft-deletes with one conditional update, then audits', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspaces', 'workspace_members', 'milestones', 'milestones']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.update).toHaveBeenCalledWith({ deleted_at: h.EXECUTION_TIME });
    const calls = db.getCalls();
    const writeCalls = calls.slice(calls.findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.MILESTONE_ID] }, { method: 'eq', args: ['workspace_id', h.WORKSPACE_ID] },
      { method: 'eq', args: ['updated_at', h.REVIEWED_TIME] }, { method: 'is', args: ['deleted_at', null] },
      { method: 'select', args: ['id, workspace_id, deleted_at, updated_at'] },
    ]));
    expect(writeCalls.filter((c) => c.method === 'eq')).toHaveLength(3);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.MILESTONE_DELETED,
      targetType: 'milestone', targetId: h.MILESTONE_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        deletion: 'soft', milestone_type: 'birth', milestone_date: '2026-09-12' } });
    expect(AUDIT_ACTIONS.MILESTONE_DELETED).toBe('milestone.deleted');
    expect(AUDIT_ACTION_DESCRIPTIONS[AUDIT_ACTIONS.MILESTONE_DELETED]).toBe('deleted a milestone');
  });

  it('never audits the title or description, hard-deletes, touches photos or other tables, or notifies anybody', async () => {
    scriptWrite();
    await apply();
    expect(JSON.stringify(audit.log.mock.calls)).not.toMatch(/Grandma|PRIVATE/);
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(db.builder.update.mock.calls).toEqual([[{ deleted_at: h.EXECUTION_TIME }]]);
    expect(db.client.from.mock.calls.map(([table]) => table).slice(-1)).toEqual(['milestones']);
    expect(notification.send).not.toHaveBeenCalled();
    for (const name of ['remove', 'removeFile', 'deleteFile', 'deleteObject']) {
      if (typeof storage[name] === 'function') expect(storage[name]).not.toHaveBeenCalled();
    }
  });

  it('requires the update-time to move forward from the database clock and the deletion time to be exact', async () => {
    scriptWrite(response(h.updatedRow({ updated_at: '2026-12-10T12:00:05.000Z' })));
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-10T12:00:05.000Z' }));
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite(response({ ...h.updatedRow(), title: 'PRIVATE_TITLE', photos: [{ path: 'PRIVATE' }] }));
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
    expect(Object.keys(result).sort()).toEqual(['deleted_at', 'milestone_id', 'updated_at']);
  });

  it('treats any change to the milestone or the admin after review as a conflict without writing', async () => {
    for (const changes of [{ milestone: response(h.milestoneRow({ title: 'Renamed' })) },
      { milestone: response(h.milestoneRow({ updated_at: '2026-12-06T00:00:00.000Z' })) },
      { milestone: response(h.milestoneRow({ milestone_date: '2026-09-13' })) },
      { milestone: response(h.milestoneRow({ milestone_type: 'custom' })) },
      { milestone: response(h.milestoneRow({ created_at: '2026-10-02T09:00:00.000Z' })) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([[{ workspace: null }], [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ milestone: response(null) }]])(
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
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.MILESTONE_ID })],
    ['a different milestone', response(h.updatedRow({ id: OTHER_ID }))], ['a different workspace', response(h.updatedRow({ workspace_id: OTHER_ID }))],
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
      db.builder.maybeSingle.mockImplementation((...args) => (++calls === 4 ? fail() : originalMaybeSingle(...args)));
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
    [{ expected: { ...h.deletionContext(), workspace_id: OTHER_ID } }], [{ milestoneId: OTHER_ID }], [{ milestoneId: 'x' }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }],
    [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }], [{ actorCtx: undefined }],
    [{ expected: { ...h.deletionContext(), member_role: 'member' } }], [{ expected: h.deletionContext({ title: '' }) }],
    [{ expected: h.deletionContext({ description: 'x' }) }], [{ expected: undefined }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary deleteMilestone behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof milestones.deleteMilestone).toBe('function');
    expect(milestones.deleteMilestone).not.toBe(milestones.deleteReviewedMilestone);
  });
});
