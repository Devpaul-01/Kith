// The actual service is exercised; PostgreSQL row matching is integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/notification.service');
jest.mock('../../../src/services/audit.service');
jest.mock('../../../src/services/membership-cache.service');

const members = require('../../../src/services/member.service');
const audit = require('../../../src/services/audit.service');
const cache = require('../../../src/services/membership-cache.service');
const { ConflictError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { context } = require('../../helpers/agent-dispute-raise');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const NEW_UPDATED_AT = '2026-12-03T09:00:00.000Z';
const unavailable = { code: 'MEMBER_UPDATE_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, memberId: MEMBER_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const adminRow = (changes = {}) => ({ id: actor.member.id, workspace_id: actor.workspace.id, user_id: actor.userId, role: 'admin',
  is_active: true, is_proxy: false, deleted_at: null, ...changes });
const memberRow = (changes = {}) => ({ id: MEMBER_ID, workspace_id: actor.workspace.id, user_id: null, display_name: 'Chika',
  relationship_to_head: null, relationship_category: 'other', date_of_birth: null, admin_notes: null, role: 'member', is_proxy: true,
  is_active: true, updated_at: UPDATED_AT, deleted_at: null, email: 'never-selected@example.com', ...changes });
const script = ({ actorRow = adminRow(), member = memberRow() } = {}) => db.mockResponses(response(actorRow), response(member));
const reviewed = (member = {}, extra = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  member: { member_id: MEMBER_ID, display_name: 'Chika', relationship_to_head: null, relationship_category: 'other', date_of_birth: null,
    admin_notes: null, role: 'member', is_proxy: true, has_linked_account: false, updated_at: UPDATED_AT, ...member }, ...extra });
const ACTOR_CTX = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null };
const NOW = new Date(NEW_UPDATED_AT);
const update = (changes = { display_name: 'Chika O' }, extra = {}) => members.updateReviewedMember({ workspaceId: actor.workspace.id,
  memberId: MEMBER_ID, expected: reviewed(), changes, actorCtx: ACTOR_CTX, proposalId: OTHER_ID, now: NOW, ...extra });
const written = (changes = {}) => ({ id: MEMBER_ID, is_active: true, updated_at: NEW_UPDATED_AT, display_name: 'Chika O', ...changes });
const historyOk = (n = 1) => response(Array.from({ length: n }, (_, i) => ({ id: `row-${i}` })));

beforeEach(() => { db.reset(); jest.clearAllMocks(); audit.log.mockResolvedValue(); });

describe('getMemberUpdateContext', () => {
  it('returns only the editable snapshot, scoped to the admin, workspace and active member', async () => {
    script();
    await expect(members.getMemberUpdateContext(caller())).resolves.toEqual(reviewed());
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['workspace_members']]);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*|email|phone|fcm|invite/);
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['user_id', actor.userId] }, { method: 'eq', args: ['role', 'admin'] }, { method: 'eq', args: ['is_proxy', false] },
      { method: 'eq', args: ['id', MEMBER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] },
      { method: 'eq', args: ['is_active', true] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    for (const method of ['insert', 'update', 'delete', 'upsert']) expect(db.builder[method]).not.toHaveBeenCalled();
  });

  it('reports a linked account as a flag without exposing the user id', async () => {
    script({ member: memberRow({ user_id: OTHER_ID, is_proxy: false, role: 'admin' }) });
    const selected = await members.getMemberUpdateContext(caller());
    expect(selected.member).toMatchObject({ has_linked_account: true, role: 'admin', is_proxy: false });
    expect(JSON.stringify(selected)).not.toContain(OTHER_ID);
  });

  it('allows the admin to select their own member record', async () => {
    script({ member: memberRow({ id: actor.member.id, user_id: actor.userId, is_proxy: false, role: 'admin' }) });
    await expect(members.getMemberUpdateContext(caller({ memberId: actor.member.id }))).resolves.toMatchObject({
      member: { member_id: actor.member.id, has_linked_account: true } });
  });

  it('reports a legacy row without a category as other', async () => {
    script({ member: memberRow({ relationship_category: null }) });
    await expect(members.getMemberUpdateContext(caller())).resolves.toMatchObject({ member: { relationship_category: 'other' } });
  });

  it.each(['workspaceId', 'memberId', 'callerId', 'userId'])('rejects malformed %s before reading', async (field) => {
    await expect(members.getMemberUpdateContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actorRow: null }, 'FORBIDDEN'], [{ actorRow: adminRow({ role: 'member' }) }, 'FORBIDDEN'],
    [{ actorRow: adminRow({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actorRow: adminRow({ is_active: false }) }, 'FORBIDDEN'],
    [{ actorRow: adminRow({ is_proxy: true }) }, 'FORBIDDEN'], [{ member: null }, 'NOT_FOUND'],
  ])('fails closed on missing or ineligible rows %j', async (changes, code) => {
    script(changes);
    await expect(members.getMemberUpdateContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ member: memberRow({ id: OTHER_ID }) }], [{ member: memberRow({ workspace_id: OTHER_ID }) }], [{ member: memberRow({ display_name: '' }) }],
    [{ member: memberRow({ updated_at: 'not-a-time' }) }], [{ member: memberRow({ role: 'owner' }) }],
    [{ member: memberRow({ is_active: false }) }], [{ member: memberRow({ deleted_at: UPDATED_AT }) }],
    [{ member: memberRow({ date_of_birth: 'soon' }) }], [{ member: memberRow({ relationship_category: 'colleague' }) }],
    [{ actorRow: adminRow({ user_id: 'invalid' }) }],
  ])('keeps malformed or unscoped rows unavailable %j', async (changes) => {
    script(changes);
    await expect(members.getMemberUpdateContext(caller())).rejects.toMatchObject(unavailable);
  });

  it.each([{ error: null }, { data: [], error: null }, { data: adminRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      await expect(members.getMemberUpdateContext(caller())).rejects.toMatchObject(unavailable);
    });
});

describe('updateReviewedMember', () => {
  it('updates only the reviewed fields with one conditional write, audits, and records profile history', async () => {
    db.mockResponses(response(written()), historyOk());
    await expect(update()).resolves.toEqual({ member_id: MEMBER_ID, changes: { display_name: 'Chika O' }, updated_at: NEW_UPDATED_AT });
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['member_profile_audit']]);
    expect(db.getCalls().find((c) => c.method === 'update').args[0]).toEqual({ display_name: 'Chika O', updated_at: NEW_UPDATED_AT });
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', MEMBER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] },
      { method: 'eq', args: ['is_active', true] }, { method: 'eq', args: ['updated_at', UPDATED_AT] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ ...ACTOR_CTX, action: AUDIT_ACTIONS.MEMBER_UPDATED,
      targetType: 'workspace_member', targetId: MEMBER_ID, required: true,
      metadata: { fields: ['display_name'], agent_initiated: true, proposal_id: OTHER_ID } }));
    expect(db.builder.insert).toHaveBeenCalledWith([{ workspace_member_id: MEMBER_ID, changed_by: actor.member.id, field_name: 'display_name',
      old_value: 'Chika', new_value: 'Chika O', change_source: 'admin' }]);
    expect(cache.invalidateMembership).not.toHaveBeenCalled();
  });

  it('records one history row per field, with nulls for cleared values, and keeps values out of the audit metadata', async () => {
    const expected = reviewed({ admin_notes: 'secret note', date_of_birth: '1990-02-03' });
    const changes = { display_name: 'Chika O', date_of_birth: null, admin_notes: null };
    db.mockResponses(response(written({ date_of_birth: null, admin_notes: null })), historyOk(3));
    await expect(update(changes, { expected })).resolves.toMatchObject({ changes });
    expect(db.builder.insert.mock.calls[0][0]).toEqual([
      expect.objectContaining({ field_name: 'display_name', old_value: 'Chika', new_value: 'Chika O' }),
      expect.objectContaining({ field_name: 'date_of_birth', old_value: '1990-02-03', new_value: null }),
      expect.objectContaining({ field_name: 'admin_notes', old_value: 'secret note', new_value: null }),
    ]);
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain('secret note');
  });

  it('treats zero matched rows as a definite conflict and writes no audit or history', async () => {
    db.mockResponses(response(null));
    await expect(update()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE_ERROR' } }], ['no response data key', { error: null }],
    ['a malformed row', response({ id: MEMBER_ID })], ['a different member', response(written({ id: OTHER_ID }))],
    ['a changed column that did not take effect', response(written({ display_name: 'Something else' }))],
    ['a missing changed column', response({ id: MEMBER_ID, is_active: true, updated_at: NEW_UPDATED_AT })],
    ['a row alongside an error', { data: written(), error: { message: 'PRIVATE_ERROR' } }],
  ])('keeps %s uncertain', async (_label, result) => {
    db.mockResponses(result);
    await expect(update()).rejects.toMatchObject(unavailable);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('normalizes a thrown write as uncertain', async () => {
    db.builder.maybeSingle.mockImplementationOnce(() => { throw new Error('PRIVATE'); });
    await expect(update()).rejects.toMatchObject(unavailable);
  });

  it('keeps a failed required audit uncertain because the row was already updated', async () => {
    db.mockResponses(response(written()), historyOk());
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(update()).rejects.toMatchObject(unavailable);
  });

  it.each([
    ['an error', { data: null, error: { message: 'PRIVATE' } }], ['a short result', historyOk(0)], ['a missing result', { error: null }],
  ])('keeps profile history written with %s uncertain', async (_label, history) => {
    db.mockResponses(response(written()), history);
    await expect(update()).rejects.toMatchObject(unavailable);
  });

  it.each([
    ['another workspace', { expected: reviewed({}, { workspace_id: OTHER_ID }) }], ['another member', { memberId: OTHER_ID }],
    ['another actor', { actorCtx: { ...ACTOR_CTX, actorMemberId: OTHER_ID } }], ['incomplete review details', { expected: { member_role: 'admin' } }],
    ['empty changes', { changes: {} }], ['role changes', { changes: { role: 'admin' } }], ['proxy changes', { changes: { is_proxy: false } }],
    ['active-state changes', { changes: { is_active: false } }], ['a same-value change', { changes: { display_name: 'Chika' } }],
  ])('rejects %s before writing', async (_label, overrides) => {
    await expect(update(undefined, overrides)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
