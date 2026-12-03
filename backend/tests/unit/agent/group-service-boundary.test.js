// Real group service with scripted Supabase responses. Native transactions and the
// unique/foreign-key behavior of a live database need separate integration runs.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn(), fromReq: jest.fn() }));

const groups = require('../../../src/services/group.service');
const audit = require('../../../src/services/audit.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ledgerMember } = require('../../helpers/agent-ledger-proposal');
const {
  GROUP_ID, M1, M2, M3, NEW_AT, adminContext, memberRow, creationContext, groupContext, membersContext, groupRow,
} = require('../../helpers/agent-group');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const DIFFERENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'unit-test' };
const base = (overrides = {}) => ({ workspaceId: actor.workspace.id, callerId: actor.member.id, userId: actor.userId, ...overrides });
const ok = (data, extra = {}) => ({ data, error: null, ...extra });
const adminRow = () => ledgerMember({ role: 'admin' });
const queue = (...responses) => db.mockResponses(...responses);
const eqs = () => db.getCalls().filter((call) => ['eq', 'is', 'in'].includes(call.method)).map((call) => `${call.method}:${call.args.join('=')}`);

beforeEach(() => { db.reset(); audit.log.mockResolvedValue(); });

describe('group creation context', () => {
  it('returns the exact selected members in selection order', async () => {
    queue(ok(adminRow()), ok([memberRow(M2), memberRow(M1)]));
    await expect(groups.getGroupCreationContext(base({ memberIds: [M1, M2] }))).resolves.toEqual(creationContext([M1, M2]));
    expect(eqs()).toEqual(expect.arrayContaining([`eq:workspace_id=${actor.workspace.id}`, 'is:deleted_at=']));
  });

  it('allows an empty member set without reading members', async () => {
    queue(ok(adminRow()));
    await expect(groups.getGroupCreationContext(base({ memberIds: [] }))).resolves.toEqual(creationContext([]));
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-admin before reading any member', async () => {
    queue(ok(null));
    await expect(groups.getGroupCreationContext(base({ memberIds: [M1] }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a member of another workspace or removed', [memberRow(M1)]],
    ['a member row from another workspace', [memberRow(M1), memberRow(M2, { workspace_id: DIFFERENT_ID })]],
  ])('rejects %s instead of skipping it', async (_label, rows) => {
    queue(ok(adminRow()), ok(rows));
    await expect(groups.getGroupCreationContext(base({ memberIds: [M1, M2] }))).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([
    ['duplicate members', [M1, M1]], ['more than 25 members', Array.from({ length: 26 }, (_v, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`)],
    ['a malformed ID', ['not-a-uuid']],
  ])('rejects %s before reading members', async (_label, memberIds) => {
    queue(ok(adminRow()));
    await expect(groups.getGroupCreationContext(base({ memberIds }))).rejects.toBeDefined();
    expect(db.client.from.mock.calls.filter(([table]) => table === 'workspace_members')).toHaveLength(1);
  });

  it('treats a database error or malformed row as unavailable', async () => {
    queue(ok(adminRow()), { data: null, error: { message: 'boom' } });
    await expect(groups.getGroupCreationContext(base({ memberIds: [M1] }))).rejects.toMatchObject({ code: 'GROUPS_UNAVAILABLE', statusCode: 503 });
    db.reset();
    queue(ok(adminRow()), ok([{ id: M1 }]));
    await expect(groups.getGroupCreationContext(base({ memberIds: [M1] }))).rejects.toMatchObject({ code: 'GROUPS_UNAVAILABLE' });
  });
});

describe('reviewed group creation', () => {
  const params = (overrides = {}) => ({
    ...base({ actorMemberId: actor.member.id }), groupId: GROUP_ID, actorCtx, name: 'Cousins', description: 'Cousins in Lagos',
    reviewedCreation: { userId: actor.userId, expected: creationContext([M1, M2]) }, ...overrides,
  });
  delete params().callerId;
  const stored = (overrides = {}) => groupRow({ name: 'Cousins', description: 'Cousins in Lagos', ...overrides });
  const scriptFresh = () => queue(ok(null), ok(adminRow()), ok([memberRow(M1), memberRow(M2)])); // replay lookup, actor, members

  it('creates the group with the proposal ID and exact members, then audits', async () => {
    scriptFresh();
    queue(ok(stored()), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    const result = await groups.createReviewedGroup(params());
    expect(result).toMatchObject({ idempotent: false, member_ids: [M1, M2], group: { id: GROUP_ID } });
    expect(db.builder.insert).toHaveBeenCalledWith({ id: GROUP_ID, workspace_id: actor.workspace.id, name: 'Cousins',
      description: 'Cousins in Lagos', created_by: actor.member.id });
    expect(db.builder.upsert).toHaveBeenCalledWith(
      [M1, M2].map((id) => ({ group_id: GROUP_ID, workspace_member_id: id, added_by: actor.member.id })),
      { onConflict: 'group_id,workspace_member_id', ignoreDuplicates: true });
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_CREATED, targetType: 'group',
      targetId: GROUP_ID, metadata: { name: 'Cousins', initial_member_count: 2 } });
  });

  it('creates an empty group without a member write', async () => {
    queue(ok(null), ok(adminRow()), ok(stored()));
    const result = await groups.createReviewedGroup(params({ reviewedCreation: { userId: actor.userId, expected: creationContext([]) } }));
    expect(result.member_ids).toEqual([]);
    expect(db.builder.upsert).not.toHaveBeenCalled();
  });

  it('replays the stored group without a second insert or audit when members are present', async () => {
    queue(ok(stored()), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    await expect(groups.createReviewedGroup(params())).resolves.toMatchObject({ idempotent: true });
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a different name', { name: 'Other' }], ['another workspace', { workspace_id: DIFFERENT_ID }],
    ['another creator', { created_by: DIFFERENT_ID }],
  ])('refuses a key owned by a group with %s', async (_label, changes) => {
    queue(ok(stored(changes)));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('treats a replayed group missing reviewed members as indeterminate', async () => {
    queue(ok(stored()), ok([{ workspace_member_id: M1 }]));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
  });

  it('rejects a member who changed since review before any write', async () => {
    queue(ok(null), ok(adminRow()), ok([memberRow(M1), memberRow(M2, { is_active: false })]));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.insert).not.toHaveBeenCalled();
  });

  it('removes the new group when the member write fails definitively', async () => {
    scriptFresh();
    queue(ok(stored()), { data: null, error: { message: 'fk violation' } }, ok(null));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUPS_UNAVAILABLE' });
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${GROUP_ID}`, `eq:created_by=${actor.member.id}`]));
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports indeterminate when the cleanup also fails, and never audits', async () => {
    scriptFresh();
    queue(ok(stored()), { data: null, error: { message: 'fk violation' } }, { data: null, error: { message: 'cleanup failed' } });
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a lost connection on the insert or member write as indeterminate (no cleanup guess)', async () => {
    scriptFresh();
    queue({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    db.reset();
    scriptFresh();
    queue(ok(stored()), { then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(db.builder.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing member row', () => [{ workspace_member_id: M1 }]],
    ['an unexpected member row', () => [{ workspace_member_id: M1 }, { workspace_member_id: M3 }]],
    ['no rows', () => []],
  ])('treats %s in the member write result as indeterminate', async (_label, rows) => {
    scriptFresh();
    queue(ok(stored()), ok(rows()));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a stored group with another name', () => stored({ name: 'Wrong' })],
    ['a stored group in another workspace', () => stored({ workspace_id: DIFFERENT_ID })],
  ])('treats %s as indeterminate', async (_label, row) => {
    scriptFresh();
    queue(ok(row()));
    await expect(groups.createReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
  });

  it.each([
    ['another workspace', { workspaceId: DIFFERENT_ID }, 'FORBIDDEN'], ['another admin', { actorMemberId: DIFFERENT_ID }, 'FORBIDDEN'],
    ['a malformed group key', { groupId: 'x' }, 'VALIDATION_FAILED'], ['an empty name', { name: '   ' }, 'VALIDATION_FAILED'],
    ['an over-long description', { description: 'x'.repeat(301) }, 'VALIDATION_FAILED'],
    ['an extra review field', { reviewedCreation: { userId: actor.userId, expected: creationContext(), force: true } }, 'VALIDATION_FAILED'],
  ])('rejects %s before any database access', async (_label, overrides, code) => {
    await expect(groups.createReviewedGroup(params(overrides))).rejects.toMatchObject({ code });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});

describe('group update', () => {
  const scriptContext = (group = groupRow(), count = 4) => queue(ok(adminRow()), ok(group), ok(null, { count }));
  const params = (overrides = {}) => ({
    workspaceId: actor.workspace.id, groupId: GROUP_ID, actorMemberId: actor.member.id, actorCtx,
    reviewedUpdate: { userId: actor.userId, expected: groupContext() }, changes: { name: 'Elders Council' }, ...overrides,
  });

  it('returns the exact group and member count', async () => {
    scriptContext();
    await expect(groups.getGroupContext({ ...base(), groupId: GROUP_ID })).resolves.toEqual(groupContext());
  });

  it('refuses a group of another workspace or a bad count', async () => {
    queue(ok(adminRow()), ok(null));
    await expect(groups.getGroupContext({ ...base(), groupId: GROUP_ID })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    db.reset();
    queue(ok(adminRow()), ok(groupRow()), ok(null, { count: null }));
    await expect(groups.getGroupContext({ ...base(), groupId: GROUP_ID })).rejects.toMatchObject({ code: 'GROUPS_UNAVAILABLE' });
  });

  it('updates only the reviewed fields while the version is unchanged, then audits', async () => {
    scriptContext();
    queue(ok([groupRow({ name: 'Elders Council', updated_at: NEW_AT })]));
    const result = await groups.updateReviewedGroup(params());
    expect(result.group.name).toBe('Elders Council');
    expect(db.builder.update).toHaveBeenCalledWith({ name: 'Elders Council', updated_at: expect.any(String) });
    expect(eqs()).toEqual(expect.arrayContaining([`eq:id=${GROUP_ID}`, `eq:workspace_id=${actor.workspace.id}`, 'eq:updated_at=2026-11-10T10:00:00.000Z']));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_UPDATED, targetType: 'group',
      targetId: GROUP_ID, metadata: { fields: ['name'] } });
  });

  it('clears the description to null and rejects a stale or empty update', async () => {
    scriptContext();
    queue(ok([groupRow({ description: null, updated_at: NEW_AT })]));
    await groups.updateReviewedGroup(params({ changes: { description: null } }));
    expect(db.builder.update).toHaveBeenCalledWith({ description: null, updated_at: expect.any(String) });
    db.reset();
    scriptContext();
    queue(ok([]));
    await expect(groups.updateReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(groups.updateReviewedGroup(params({ changes: {} }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it.each([
    ['the group renamed meanwhile', () => groupRow({ name: 'Other', updated_at: NEW_AT })],
    ['a member added meanwhile', null],
  ])('rejects %s before any update', async (_label, row) => {
    if (row) scriptContext(row()); else scriptContext(groupRow(), 5);
    await expect(groups.updateReviewedGroup(params())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a different name stored', () => [groupRow({ name: 'Wrong' })]], ['two rows', () => [groupRow(), groupRow()]],
    ['another workspace', () => [groupRow({ name: 'Elders Council', workspace_id: DIFFERENT_ID })]], ['not an array', () => ({ id: GROUP_ID })],
  ])('treats %s in the update result as indeterminate and writes no audit', async (_label, rows) => {
    scriptContext();
    queue(ok(rows()));
    await expect(groups.updateReviewedGroup(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('rejects another group or admin before any database access', async () => {
    await expect(groups.updateReviewedGroup(params({ groupId: DIFFERENT_ID }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(groups.updateReviewedGroup(params({ actorMemberId: DIFFERENT_ID }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
});

describe('group member addition', () => {
  // actor, group, count, members, existing memberships
  const scriptContext = ({ rows = [memberRow(M1), memberRow(M2)], existing = [], count = 4 } = {}) =>
    queue(ok(adminRow()), ok(groupRow()), ok(null, { count }), ok(rows), ok(existing.map((id) => ({ workspace_member_id: id }))));
  const params = (overrides = {}) => ({
    workspaceId: actor.workspace.id, groupId: GROUP_ID, actorMemberId: actor.member.id, actorCtx,
    reviewedAddition: { userId: actor.userId, expected: membersContext() }, ...overrides,
  });
  const args = (overrides = {}) => ({ ...base(), groupId: GROUP_ID, memberIds: [M1, M2], ...overrides });

  it('flags members already in the group and keeps selection order', async () => {
    scriptContext({ existing: [M2] });
    await expect(groups.getGroupMembersContext(args())).resolves.toEqual(membersContext({ already: [M2] }));
  });

  it.each([
    ['an invalid member', { rows: [memberRow(M1)] }],
  ])('rejects %s instead of counting it', async (_label, options) => {
    scriptContext(options);
    await expect(groups.getGroupMembersContext(args())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it.each([['no members', []], ['duplicates', [M1, M1]]])('rejects %s before any member read', async (_label, memberIds) => {
    queue(ok(adminRow()));
    await expect(groups.getGroupMembersContext(args({ memberIds }))).rejects.toBeDefined();
    expect(db.client.from).toHaveBeenCalledTimes(1);
  });

  it('adds the new members with ignore-duplicates, verifies membership and audits', async () => {
    scriptContext();
    queue(ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    await expect(groups.addReviewedGroupMembers(params())).resolves.toEqual({
      group_id: GROUP_ID, member_ids: [M1, M2], added_count: 2, already_in_group_count: 0 });
    expect(db.builder.upsert).toHaveBeenCalledWith(
      [M1, M2].map((id) => ({ group_id: GROUP_ID, workspace_member_id: id, added_by: actor.member.id })),
      { onConflict: 'group_id,workspace_member_id', ignoreDuplicates: true });
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBERS_ADDED, targetType: 'group',
      targetId: GROUP_ID, metadata: { added_count: 2 } });
  });

  it('reports existing members as already in the group, not added, and skips the audit when nothing was added', async () => {
    scriptContext({ existing: [M1] });
    queue(ok([{ workspace_member_id: M2 }]), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    const result = await groups.addReviewedGroupMembers(params({ reviewedAddition: { userId: actor.userId, expected: membersContext({ already: [M1] }) } }));
    expect(result).toMatchObject({ added_count: 1, already_in_group_count: 1 });
    db.reset(); audit.log.mockClear();
    scriptContext({ existing: [M1, M2] });
    queue(ok([]), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    const none = await groups.addReviewedGroupMembers(params({ reviewedAddition: { userId: actor.userId, expected: membersContext({ already: [M1, M2] }) } }));
    expect(none).toMatchObject({ added_count: 0, already_in_group_count: 2 });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('reports a member added concurrently as already in the group', async () => {
    scriptContext();
    queue(ok([{ workspace_member_id: M1 }]), ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]));
    await expect(groups.addReviewedGroupMembers(params())).resolves.toMatchObject({ added_count: 1, already_in_group_count: 1 });
  });

  it.each([
    ['a member removed from the workspace', { rows: [memberRow(M1)] }],
    ['a member who joined the group', { existing: [M2] }],
    ['a member count change', { count: 9 }],
  ])('rejects the reviewed addition after %s, before any write', async (_label, options) => {
    scriptContext(options);
    await expect(groups.addReviewedGroupMembers(params())).rejects.toBeDefined();
    expect(db.builder.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['an unexpected inserted member', () => [ok([{ workspace_member_id: M3 }])]],
    ['a missing member after the write', () => [ok([{ workspace_member_id: M1 }, { workspace_member_id: M2 }]), ok([{ workspace_member_id: M1 }])]],
    ['a database error on the write', () => [{ data: null, error: { message: 'boom' } }]],
  ])('does not report success for %s', async (_label, responses) => {
    scriptContext();
    queue(...responses());
    await expect(groups.addReviewedGroupMembers(params())).rejects.toBeDefined();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('treats a lost connection on the write as indeterminate', async () => {
    scriptContext();
    queue({ then: (_resolve, reject) => reject(new Error('socket hang up')) });
    await expect(groups.addReviewedGroupMembers(params())).rejects.toMatchObject({ code: 'GROUP_CHANGE_INDETERMINATE' });
    expect(audit.log).not.toHaveBeenCalled();
  });
});
