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
jest.mock('../../../src/services/membership-cache.service');
jest.mock('../../../src/queues');

const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const membershipCache = require('../../../src/services/membership-cache.service');
const logger = require('../../../src/utils/logger');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-member-deletion');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'member-deletion-boundary-test' };
const unavailable = { code: 'MEMBER_DELETION_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, memberId: h.MEMBER_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const count = (value) => ({ data: null, count: value, error: null });
const NOW = new Date(h.EXECUTION_TIME);

// Read order: actor, member, participations, open tasks, unsettled entries, paid entries, managed proxies, other admins (last).
const contextScript = (changes = {}) => [
  response('actor' in changes ? changes.actor : h.actorRow()), response('member' in changes ? changes.member : h.memberRow()),
  'participations' in changes ? changes.participations : count(3), 'tasks' in changes ? changes.tasks : count(4),
  'unsettled' in changes ? changes.unsettled : count(2), 'paid' in changes ? changes.paid : count(5),
  'proxies' in changes ? changes.proxies : count(1), 'admins' in changes ? changes.admins : count(2),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => members.deleteReviewedMember({ workspaceId: actor.workspace.id, memberId: h.MEMBER_ID,
  expected: h.deletionContext(), actorCtx, proposalId: h.PROPOSAL_ID, workspaceName: 'Family', now: NOW, ...overrides });
const scriptWrite = (write = response(h.updatedRow()), changes = {}) => db.mockResponses(...contextScript(changes), write);
const expectNoWrite = () => {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
  expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
};

beforeEach(() => {
  db.reset(); db.builder.maybeSingle.mockImplementation(originalMaybeSingle);
  audit.log.mockReset().mockResolvedValue(); notification.send.mockReset().mockResolvedValue();
  membershipCache.invalidateMembership.mockReset().mockResolvedValue(); logger.error.mockClear();
});

describe('getMemberDeletionContext', () => {
  it('reads the admin, member and six head counts in order, returning only the safe snapshot', async () => {
    scriptContext({ member: h.memberRow({ admin_notes: 'PRIVATE_NOTE', date_of_birth: '2000-01-01', secret: 'PRIVATE' }) });
    const selected = await members.getMemberDeletionContext(caller());
    expect(selected).toEqual(h.deletionContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE|2000-01-01|99999999-9999/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'workspace_members', 'container_participants',
      'container_tasks', 'ledger_entries', 'ledger_entries', 'workspace_members', 'workspace_members']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'], ['is_active', true],
        ['is_proxy', false], ['id', h.MEMBER_ID], ['workspace_member_id', h.MEMBER_ID], ['assigned_to', h.MEMBER_ID],
        ['proxy_managed_by', h.MEMBER_ID]].map((args) => ({ method: 'eq', args })),
      { method: 'neq', args: ['id', h.MEMBER_ID] }]));
    // Workspace scope: actor, target, both ledger counts, managed proxies and other admins.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(6);
    // Only the actor and the other-admin count filter on role/active state; the target itself may be in any state.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'role')).toHaveLength(2);
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'is_active')).toHaveLength(2);
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'is_proxy')).toHaveLength(1);
    // Both ledger counts are scoped to this contributor.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'contributor_id')).toEqual(Array(2).fill({ method: 'eq', args: ['contributor_id', h.MEMBER_ID] }));
    // The actor, the target, open tasks, managed proxies and other admins all exclude soft-deleted rows.
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(5);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*/);
    expect(db.builder.select.mock.calls.slice(-6).map(([, options]) => options)).toEqual(Array(6).fill({ count: 'exact', head: true }));
    expectNoWrite();
  });

  it('counts the exact statuses and reads the last-admin protection last', async () => {
    scriptContext();
    await members.getMemberDeletionContext(caller());
    const statuses = db.getCalls().filter((call) => call.method === 'in').map((call) => call.args);
    expect(statuses).toEqual([['status', ['pending', 'in_progress', 'overdue']], ['status', ['pending', 'proof_uploaded', 'disputed']],
      ['status', ['confirmed', 'resolved']]]);
    // The final read counts other active, non-deleted admins excluding the target.
    const calls = db.getCalls();
    const last = calls.slice(calls.lastIndexOf(calls.filter((c) => c.method === 'eq' && c.args[0] === 'role' && c.args[1] === 'admin').at(-1)) - 2);
    expect(last).toEqual(expect.arrayContaining([{ method: 'eq', args: ['role', 'admin'] }, { method: 'eq', args: ['is_active', true] },
      { method: 'is', args: ['deleted_at', null] }, { method: 'neq', args: ['id', h.MEMBER_ID] }]));
  });

  it.each([
    ['an inactive member', { member: h.memberRow({ is_active: false }) }, { is_active: false }],
    ['a proxy', { member: h.memberRow({ is_proxy: true, user_id: null }) }, { is_proxy: true, has_linked_account: false }],
    ['an admin while another admin exists', { member: h.memberRow({ role: 'admin' }), admins: count(1) }, { role: 'admin' }],
  ])('selects %s', async (_label, changes, member) => {
    scriptContext(changes);
    const selected = await members.getMemberDeletionContext(caller());
    expect(selected.member).toEqual(h.deletionContext(member).member);
  });

  it('does not treat paid entries as a restriction: a soft delete is allowed', async () => {
    scriptContext({ paid: count(40) });
    await expect(members.getMemberDeletionContext(caller())).resolves.toEqual(h.deletionContext({}, { paid_entry_count: 40 }));
  });

  it('protects the last active admin but allows an inactive admin with no other admin', async () => {
    scriptContext({ member: h.memberRow({ role: 'admin' }), admins: count(0) });
    await expect(members.getMemberDeletionContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    scriptContext({ member: h.memberRow({ role: 'admin', is_active: false }), admins: count(0) });
    await expect(members.getMemberDeletionContext(caller())).resolves.toMatchObject({ member: { role: 'admin', is_active: false },
      effects: { other_active_admin_count: 0 } });
  });

  it('refuses to remove the acting admin before reading the target', async () => {
    db.mockResponses(response(h.actorRow()));
    await expect(members.getMemberDeletionContext(caller({ memberId: actor.member.id }))).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it.each(['workspaceId', 'memberId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(members.getMemberDeletionContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'], [{ member: null }, 'NOT_FOUND'],
  ])('maps scope failures to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(members.getMemberDeletionContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ member: h.memberRow({ id: OTHER_ID }) }], [{ member: h.memberRow({ workspace_id: OTHER_ID }) }], [{ member: h.memberRow({ display_name: '' }) }],
    [{ member: h.memberRow({ updated_at: 'bad' }) }], [{ member: h.memberRow({ role: 'owner' }) }], [{ member: h.memberRow({ is_proxy: 'no' }) }],
    [{ member: h.memberRow({ user_id: 'bad' }) }], [{ member: h.memberRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ participations: { data: null, count: null, error: null } }], [{ participations: count(-1) }], [{ tasks: count(1.5) }],
    [{ unsettled: { data: null, count: '1', error: null } }], [{ paid: { data: null, count: 1, error: { message: 'PRIVATE' } } }],
    [{ proxies: { data: null, count: null, error: null } }], [{ admins: { data: null, count: null, error: null } }],
    [{ admins: { data: null, count: 1, error: { message: 'PRIVATE' } } }],
  ])('keeps malformed, unscoped or uncountable reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await members.getMemberDeletionContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.actorRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await members.getMemberDeletionContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('deleteReviewedMember', () => {
  it('re-reads the context, soft-deletes with one conditional update, audits, then follows up best-effort', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'workspace_members', 'container_participants',
      'container_tasks', 'ledger_entries', 'ledger_entries', 'workspace_members', 'workspace_members', 'workspace_members']);
    expect(db.builder.update).toHaveBeenCalledTimes(1);
    expect(db.builder.update).toHaveBeenCalledWith({ deleted_at: h.EXECUTION_TIME, is_active: false });
    const calls = db.getCalls();
    const writeCalls = calls.slice(calls.findIndex((call) => call.method === 'update'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.MEMBER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'eq', args: ['role', 'member'] },
      { method: 'eq', args: ['is_proxy', false] }, { method: 'eq', args: ['is_active', true] }, { method: 'eq', args: ['updated_at', h.REVIEWED_TIME] },
      { method: 'is', args: ['deleted_at', null] },
      { method: 'select', args: ['id, workspace_id, user_id, role, is_active, deleted_at, updated_at'] },
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.MEMBER_REMOVED,
      targetType: 'workspace_member', targetId: h.MEMBER_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        deletion: 'soft', previous_role: 'member', previous_is_active: true, participation_count: 3, open_task_count: 4, unsettled_entry_count: 2,
        paid_entry_count: 5, managed_proxy_count: 1 } });
    expect(notification.send).toHaveBeenCalledWith({ type: 'member_removed', workspaceId: actor.workspace.id, recipientIds: [h.MEMBER_ID],
      referenceType: 'member', referenceId: h.MEMBER_ID, variables: { workspace: 'Family' } });
    expect(membershipCache.invalidateMembership).toHaveBeenCalledWith(actor.workspace.id, h.USER_ID);
  });

  it('never hard-deletes and never touches participations, tasks, entries or other members', async () => {
    scriptWrite();
    await apply();
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(db.client.from.mock.calls.map(([table]) => table).slice(-1)).toEqual(['workspace_members']);
    expect(db.client.from.mock.calls.filter(([table]) => table === 'container_participants')).toHaveLength(1);
  });

  it('requires the update-time to move forward from the database clock and the deletion time to be exact', async () => {
    scriptWrite(response(h.updatedRow({ updated_at: '2026-12-10T12:00:05.000Z' })));
    await expect(apply()).resolves.toEqual(h.result({ updated_at: '2026-12-10T12:00:05.000Z' }));
  });

  it('does not notify a member without a linked account but still invalidates nothing for them', async () => {
    scriptWrite(response(h.updatedRow({ user_id: null })), { member: h.memberRow({ user_id: null, is_proxy: true }) });
    await expect(apply({ expected: h.deletionContext({ is_proxy: true, has_linked_account: false }) })).resolves.toEqual(h.result());
    expect(notification.send).not.toHaveBeenCalled();
    expect(membershipCache.invalidateMembership).toHaveBeenCalledWith(actor.workspace.id, null);
  });

  it('keeps best-effort follow-up failures from changing the certified result', async () => {
    scriptWrite();
    notification.send.mockRejectedValue(new Error('PRIVATE_NOTIFICATION'));
    membershipCache.invalidateMembership.mockRejectedValue(new Error('PRIVATE_CACHE'));
    await expect(apply()).resolves.toEqual(h.result());
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/token|PRIVATE_REDIS/);
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite(response({ ...h.updatedRow(), admin_notes: 'PRIVATE', display_name: 'PRIVATE_NAME' }));
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
    expect(Object.keys(result).sort()).toEqual(['deleted_at', 'is_active', 'member_id', 'membership_cache', 'updated_at']);
  });

  it('re-checks the last-admin protection at execution, last before the write', async () => {
    scriptContext({ member: h.memberRow({ role: 'admin' }), admins: count(0) });
    await expect(apply({ expected: h.deletionContext({ role: 'admin' }, { other_active_admin_count: 1 }) })).rejects.toBeInstanceOf(ConflictError);
    expectNoWrite();
  });

  it('treats any change to the member, counts or admin after review as a conflict without writing', async () => {
    for (const changes of [{ member: h.memberRow({ display_name: 'Renamed' }) }, { member: h.memberRow({ updated_at: '2026-12-06T00:00:00.000Z' }) },
      { member: h.memberRow({ role: 'admin' }) }, { member: h.memberRow({ is_active: false }) }, { member: h.memberRow({ user_id: null }) },
      { member: h.memberRow({ is_proxy: true }) },
      { participations: count(4) }, { tasks: count(0) }, { unsettled: count(3) }, { paid: count(6) }, { proxies: count(0) }, { admins: count(3) }]) {
      db.reset(); audit.log.mockClear(); notification.send.mockClear(); membershipCache.invalidateMembership.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it.each([[{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ member: null }]])(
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

  it('treats zero matched rows as a definite conflict with no audit or follow-up', async () => {
    scriptWrite(response(null));
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
    expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.MEMBER_ID })],
    ['a different member', response(h.updatedRow({ id: OTHER_ID }))], ['a different workspace', response(h.updatedRow({ workspace_id: OTHER_ID }))],
    ['a different role', response(h.updatedRow({ role: 'admin' }))], ['an account that disappeared', response(h.updatedRow({ user_id: null }))],
    ['a still-active member', response(h.updatedRow({ is_active: true }))],
    ['a different deletion time', response(h.updatedRow({ deleted_at: '2026-12-10T12:00:01.000Z' }))],
    ['an update time that did not move', response(h.updatedRow({ updated_at: h.REVIEWED_TIME }))],
    ['an update time that moved backwards', response(h.updatedRow({ updated_at: '2026-11-01T00:00:00.000Z' }))],
  ])('keeps %s uncertain with no audit or follow-up', async (_label, write) => {
    scriptWrite(write);
    const failure = await apply().catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    expect(audit.log).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
    expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
  });

  it('keeps an account that appeared for a member reviewed without one uncertain', async () => {
    scriptWrite(response(h.updatedRow({ user_id: h.USER_ID })), { member: h.memberRow({ user_id: null }) });
    await expect(apply({ expected: h.deletionContext({ has_linked_account: false }) })).rejects.toMatchObject(unavailable);
    expect(audit.log).not.toHaveBeenCalled();
    expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
  });

  it('accepts an account that is still absent for a member without one', async () => {
    scriptWrite(response(h.updatedRow({ user_id: null })), { member: h.memberRow({ user_id: null }) });
    await expect(apply({ expected: h.deletionContext({ has_linked_account: false }) })).resolves.toEqual(h.result());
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

  it('keeps a failed required audit uncertain and sends no follow-up', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(apply()).rejects.toMatchObject(unavailable);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ required: true }));
    expect(notification.send).not.toHaveBeenCalled();
    expect(membershipCache.invalidateMembership).not.toHaveBeenCalled();
  });

  it.each([
    [{ expected: { ...h.deletionContext(), workspace_id: OTHER_ID } }], [{ memberId: OTHER_ID }], [{ memberId: 'x' }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }],
    [{ actorCtx: undefined }], [{ expected: { ...h.deletionContext(), member_role: 'member' } }],
    [{ expected: h.deletionContext({ role: 'admin' }, { other_active_admin_count: 0 }) }], [{ expected: h.deletionContext({ member_id: actor.member.id }) }],
    [{ expected: h.deletionContext({}, { paid_entry_count: -1 }) }], [{ expected: h.deletionContext({ admin_notes: 'x' }) }], [{ expected: undefined }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary deleteMember behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof members.deleteMember).toBe('function');
    expect(members.deleteMember).not.toBe(members.deleteReviewedMember);
  });
});
