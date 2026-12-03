// Real services with scripted Supabase responses. Conditional-delete behavior under
// concurrent writers needs a live database to prove.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn(), fromReq: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

const invites = require('../../../src/services/invite.service');
const groups = require('../../../src/services/group.service');
const audit = require('../../../src/services/audit.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ledgerMember } = require('../../helpers/agent-ledger-proposal');
const {
  INVITE_ID, FUTURE, PAST, NEW_AT, GROUP_ID, OTHER_ID, adminContext, groupContext, groupRow, inviteContext, inviteRow,
} = require('../../helpers/agent-invite-group-t4');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const base = { workspaceId: actor.workspace.id, callerId: actor.member.id, userId: actor.userId };
const ok = (data, extra = {}) => ({ data, error: null, ...extra });
const adminRow = () => ledgerMember({ role: 'admin' });
const creatorRow = (overrides = {}) => ({ id: OTHER_ID, workspace_id: actor.workspace.id, display_name: 'Emeka', ...overrides });
const queue = (...responses) => db.mockResponses(...responses);
const eqs = () => db.getCalls().filter((call) => ['eq', 'is'].includes(call.method)).map((call) => `${call.method}:${call.args.join('=')}`);
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('invite revocation context', () => {
  const read = () => invites.getInviteRevocationContext({ ...base, inviteId: INVITE_ID });

  it('returns the reviewed unused invite and never selects the token', async () => {
    queue(ok(adminRow()), ok(inviteRow()), ok(creatorRow()));
    await expect(read()).resolves.toEqual(inviteContext({ expires_at: FUTURE }));
    const selects = db.getCalls().filter((call) => call.method === 'select').map((call) => String(call.args[0]));
    expect(selects.some((columns) => /token/.test(columns))).toBe(false);
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${INVITE_ID}`, `eq:workspace_id=${actor.workspace.id}`]));
  });

  it('reports an expired invite as expired and an orphaned creator as null', async () => {
    queue(ok(adminRow()), ok(inviteRow({ expires_at: PAST })), ok(null));
    await expect(read()).resolves.toMatchObject({ status: 'expired', created_by_name: null });
  });

  it('refuses a used invite, a missing invite and a non-admin', async () => {
    queue(ok(adminRow()), ok(inviteRow({ used_at: '2026-11-03T10:00:00.000Z' })));
    await expect(read()).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    db.reset(); queue(ok(adminRow()), ok(null));
    await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    db.reset(); queue(ok(null));
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an invite of another workspace', ok(inviteRow({ workspace_id: DIFFERENT_ID }))],
    ['a malformed row', ok({ id: INVITE_ID })], ['a database error', { data: null, error: { message: 'boom' } }],
  ])('treats %s as unavailable', async (_label, response) => {
    queue(ok(adminRow()), response);
    await expect(read()).rejects.toMatchObject({ code: 'INVITES_UNAVAILABLE', statusCode: 503 });
  });
});

describe('reviewed invite revocation', () => {
  const params = (overrides = {}) => ({ workspaceId: actor.workspace.id, inviteId: INVITE_ID, actorMemberId: actor.member.id,
    reviewedRevocation: { userId: actor.userId, expected: inviteContext() }, ...overrides });
  const scriptFresh = (row = inviteRow()) => queue(ok(adminRow()), ok(row), ok(creatorRow()));

  it('deletes one unused invite with a conditional statement and returns no token', async () => {
    scriptFresh();
    queue(ok([inviteRow()]));
    const result = await invites.revokeReviewedInvite(params());
    expect(result).toEqual({ invite: inviteRow() });
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${INVITE_ID}`, `eq:created_by=${OTHER_ID}`, `eq:expires_at=${FUTURE}`, 'is:used_at=']));
    const selects = db.getCalls().filter((call) => call.method === 'select').map((call) => String(call.args[0]));
    expect(selects.some((columns) => /token/.test(columns))).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/token|invite_url/);
  });

  it.each([
    ['the invite used meanwhile', () => scriptFresh(inviteRow({ used_at: '2026-11-03T10:00:00.000Z' }))],
    ['the invite removed meanwhile', () => queue(ok(adminRow()), ok(null))],
    ['the expiry changed', () => scriptFresh(inviteRow({ expires_at: '2026-12-31T10:00:00.000Z' }))],
  ])('rejects the reviewed revocation after %s, before any delete', async (_label, script) => {
    script();
    await expect(invites.revokeReviewedInvite(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.delete).not.toHaveBeenCalled();
  });

  it('reports an empty conditional delete (used or removed in the window) as a conflict', async () => {
    scriptFresh();
    queue(ok([]));
    await expect(invites.revokeReviewedInvite(params())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it.each([
    ['more than one row', () => [inviteRow(), inviteRow()]], ['another invite', () => [inviteRow({ id: DIFFERENT_ID })]],
    ['a used row', () => [inviteRow({ used_at: '2026-11-03T10:00:00.000Z' })]], ['another workspace', () => [inviteRow({ workspace_id: DIFFERENT_ID })]],
    ['not an array', () => ({ id: INVITE_ID })],
  ])('treats a returned deletion with %s as indeterminate', async (_label, rows) => {
    scriptFresh();
    queue(ok(rows()));
    await expect(invites.revokeReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITE_REVOCATION_INDETERMINATE', statusCode: 503 });
  });

  it('treats a database error as unavailable and a lost connection as indeterminate', async () => {
    scriptFresh();
    queue({ data: null, error: { message: 'boom' } });
    await expect(invites.revokeReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITES_UNAVAILABLE' });
    db.reset(); scriptFresh();
    queue({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(invites.revokeReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITE_REVOCATION_INDETERMINATE' });
  });

  it.each([
    ['another workspace', { workspaceId: DIFFERENT_ID }, 'FORBIDDEN'], ['another invite', { inviteId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['another admin', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['an extra review field', { reviewedRevocation: { userId: actor.userId, expected: inviteContext(), force: true } }, 'VALIDATION_FAILED'],
    ['a malformed review', { reviewedRevocation: { userId: actor.userId, expected: { invite_id: INVITE_ID } } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(invites.revokeReviewedInvite(params(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});

describe('group deletion', () => {
  const scriptContext = (group = groupRow(), count = 4) => queue(ok(adminRow()), ok(group), ok(null, { count }));
  const params = (overrides = {}) => ({ workspaceId: actor.workspace.id, groupId: GROUP_ID, actorMemberId: actor.member.id, actorCtx,
    reviewedDeletion: { userId: actor.userId, expected: groupContext() }, ...overrides });

  it('deletes the reviewed group while its version is unchanged, then audits', async () => {
    scriptContext();
    queue(ok([groupRow()]));
    const result = await groups.deleteReviewedGroup(params());
    expect(result.group.id).toBe(GROUP_ID);
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${GROUP_ID}`, `eq:workspace_id=${actor.workspace.id}`, 'eq:updated_at=2026-11-10T10:00:00.000Z']));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_DELETED, targetType: 'group',
      targetId: GROUP_ID, metadata: { name: 'Elders', memberships_at_review: 4 } });
  });

  it.each([
    ['a renamed group', () => scriptContext(groupRow({ name: 'Other', updated_at: NEW_AT }))],
    ['a member added since review', () => scriptContext(groupRow(), 5)],
    ['a missing group', () => queue(ok(adminRow()), ok(null))],
  ])('rejects the reviewed deletion after %s, before any delete', async (_label, script) => {
    script();
    await expect(groups.deleteReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports an empty conditional delete as changed since review, without audit', async () => {
    scriptContext();
    queue(ok([]));
    await expect(groups.deleteReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['two rows', () => [groupRow(), groupRow()]], ['a different name', () => [groupRow({ name: 'Wrong' })]],
    ['another workspace', () => [groupRow({ workspace_id: DIFFERENT_ID })]], ['a changed version', () => [groupRow({ updated_at: NEW_AT })]],
    ['not an array', () => ({ id: GROUP_ID })],
  ])('treats a returned deletion with %s as indeterminate and writes no audit', async (_label, rows) => {
    scriptContext();
    queue(ok(rows()));
    await expect(groups.deleteReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a database error as unavailable and a lost connection as indeterminate', async () => {
    scriptContext();
    queue({ data: null, error: { message: 'boom' } });
    await expect(groups.deleteReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUPS_UNAVAILABLE' });
    db.reset(); scriptContext();
    queue({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(groups.deleteReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['another workspace', { workspaceId: DIFFERENT_ID }], ['another group', { groupId: DIFFERENT_ID }],
    ['another admin', { actorMemberId: DIFFERENT_ID }],
  ])('rejects %s before any database access', async (_label, overrides) => {
    await expect(groups.deleteReviewedGroup(params(overrides))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
