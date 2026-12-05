jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn(), fromReq: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

process.env.FRONTEND_URL = 'https://app.kith.test';
const invites = require('../../../src/services/invite.service');
const audit = require('../../../src/services/audit.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ledgerMember } = require('../../helpers/agent-ledger-proposal');
const { INVITE_ID, adminContext, inviteCreationContext, createdInviteRow } = require('../../helpers/agent-invite-group-t4');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const ok = (data) => ({ data, error: null });
const adminRow = () => ledgerMember({ role: 'admin' });
const params = (overrides = {}) => ({ workspaceId: actor.workspace.id, inviteId: INVITE_ID, actorMemberId: actor.member.id, actorCtx,
  reviewedCreation: { userId: actor.userId, expected: inviteCreationContext() }, ...overrides });
const selectedColumns = () => db.getCalls().filter((call) => call.method === 'select').map((call) => String(call.args[0]));

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('invite creation context', () => {
  it('returns the admin context and refuses a non-admin', async () => {
    db.mockNextResponse(ok(adminRow()));
    await expect(invites.getInviteCreationContext({ workspaceId: actor.workspace.id, callerId: actor.member.id, userId: actor.userId }))
      .resolves.toEqual(inviteCreationContext());
    db.reset(); db.mockNextResponse(ok(null));
    await expect(invites.getInviteCreationContext({ workspaceId: actor.workspace.id, callerId: actor.member.id, userId: actor.userId }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('reviewed invite creation', () => {
  it('creates the invite with the proposal ID, returns the link once, never selects the token and audits natively', async () => {
    db.mockResponses(ok(null), ok(adminRow()), ok(createdInviteRow()));
    const result = await invites.createReviewedInvite(params());
    expect(result).toMatchObject({ idempotent: false, invite: { id: INVITE_ID } });
    const inserted = db.builder.insert.mock.calls[0][0];
    expect(inserted).toMatchObject({ id: INVITE_ID, workspace_id: actor.workspace.id, created_by: actor.member.id });
    expect(typeof inserted.token).toBe('string');
    expect(result.invite_url).toBe(`https://app.kith.test/invite/${inserted.token}`);
    expect(Date.parse(inserted.expires_at) - Date.now()).toBeGreaterThan(6.99 * 24 * 3600 * 1000);
    expect(selectedColumns().some((columns) => /token/.test(columns))).toBe(false);
    expect(JSON.stringify(result.invite)).not.toContain(inserted.token);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_INVITED, targetType: 'invite_link', targetId: INVITE_ID });
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain(inserted.token);
  });

  it('replays the stored invite WITHOUT any link and without a second insert or audit', async () => {
    db.mockNextResponse(ok(createdInviteRow()));
    const result = await invites.createReviewedInvite(params());
    expect(result).toMatchObject({ idempotent: true });
    expect(result).not.toHaveProperty('invite_url');
    expect(result).not.toHaveProperty('token');
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['another workspace', { workspace_id: DIFFERENT_ID }], ['another creator', { created_by: DIFFERENT_ID }],
    ['a used invite', { used_at: '2026-11-03T10:00:00.000Z' }],
    ['a different lifetime', { expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString() }],
  ])('refuses a key owned by an invite with %s', async (_label, changes) => {
    db.mockNextResponse(ok(createdInviteRow(changes)));
    await expect(invites.createReviewedInvite(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('tolerates clock skew between the database and the service when verifying the lifetime', async () => {
    const createdAt = new Date(Date.now() - 30 * 1000).toISOString();
    db.mockResponses(ok(null), ok(adminRow()), ok(createdInviteRow({ created_at: createdAt, expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() })));
    await expect(invites.createReviewedInvite(params())).resolves.toMatchObject({ idempotent: false });
  });

  it('rejects a request after the admin lost their role, before any insert', async () => {
    db.mockResponses(ok(null), ok(null));
    await expect(invites.createReviewedInvite(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('verifies a concurrent winner of the key and then returns no link', async () => {
    db.mockResponses(ok(null), ok(adminRow()), { data: null, error: { code: '23505', message: 'duplicate' } }, ok(createdInviteRow()));
    const result = await invites.createReviewedInvite(params());
    expect(result).toMatchObject({ idempotent: true });
    expect(result).not.toHaveProperty('invite_url');
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a database error as unavailable and a lost connection as indeterminate, never returning a link', async () => {
    db.mockResponses(ok(null), ok(adminRow()), { data: null, error: { message: 'boom' } });
    await expect(invites.createReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITES_UNAVAILABLE' });
    db.reset();
    db.mockResponses(ok(null), ok(adminRow()), { then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(invites.createReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITE_REVOCATION_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['another invite', { id: DIFFERENT_ID }], ['another workspace', { workspace_id: DIFFERENT_ID }], ['a used row', { used_at: '2026-11-03T10:00:00.000Z' }],
  ])('treats an inserted row with %s as indeterminate and writes no audit', async (_label, changes) => {
    db.mockResponses(ok(null), ok(adminRow()), ok(createdInviteRow(changes)));
    await expect(invites.createReviewedInvite(params())).rejects.toMatchObject({ code: 'INVITE_REVOCATION_INDETERMINATE', statusCode: 503 });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['another workspace', { workspaceId: DIFFERENT_ID }, 'FORBIDDEN'], ['another admin', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['a malformed key', { inviteId: 'x' }, 'VALIDATION_FAILED'],
    ['an extra review field', { reviewedCreation: { userId: actor.userId, expected: inviteCreationContext(), force: true } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(invites.createReviewedInvite(params(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
