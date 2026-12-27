// Unit regressions for the Groups audit. The audit's own files were never
// committed, so these were written from the report, reusing its IDs where the
// report says what an ID covered.

jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/audit.service');

const groupService = require('../../../src/services/group.service');
const participantService = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const { NotFoundError } = require('../../../src/utils/errors');
const { createGroupSchema, updateGroupSchema, addGroupMembersSchema } = require('../../../src/validators/workspace.validator');
const db = require('../../../src/config/supabase').__mockInstance;

const WS = 'ws-1';
const GROUP = 'group-1';
const ctx = { workspaceId: WS };
const calls = (method) => db.getCalls().filter((c) => c.method === method);
const eqArgs = () => calls('eq').map((c) => c.args);
const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const ok = (data, extra = {}) => db.mockNextResponse({ data, error: null, ...extra });
const fail = (message) => db.mockNextResponse({ data: null, error: { message } });

beforeEach(() => {
  db.reset();
  jest.clearAllMocks();
  audit.log.mockResolvedValue();
});

describe('validation', () => {
  it('G-UNIT-06 caps member_ids at 500 on create and add', () => {
    const ids = (n) => Array.from({ length: n }, (_, i) => uuid(i));
    expect(() => addGroupMembersSchema.parse({ member_ids: ids(500) })).not.toThrow();
    expect(() => addGroupMembersSchema.parse({ member_ids: ids(501) })).toThrow(/at most 500/);
    expect(() => createGroupSchema.parse({ name: 'x', member_ids: ids(501) })).toThrow(/at most 500/);
    expect(() => addGroupMembersSchema.parse({ member_ids: [] })).toThrow();
  });

  it('G-UNIT-11 applies the same description rules to create and update', () => {
    expect(() => updateGroupSchema.parse({ description: 'a\u0000b' })).toThrow(/unsupported character/);
    expect(() => createGroupSchema.parse({ name: 'x', description: 'a\u0000b' })).toThrow(/unsupported character/);
    expect(createGroupSchema.parse({ name: 'x', description: null }).description).toBeNull();
  });
});

describe('GRP-01 / GRP-02 ownership', () => {
  it('G-UNIT-30 removal from a group outside the workspace deletes nothing', async () => {
    ok(null);
    await expect(groupService.removeGroupMember({ workspaceId: WS, groupId: GROUP, memberId: 'm', actorCtx: ctx }))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(eqArgs()).toContainEqual(['workspace_id', WS]);
    expect(calls('delete')).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('G-UNIT-31 an empty update is scoped to the workspace and 404s when absent', async () => {
    ok(null);
    await expect(groupService.updateGroup({ workspaceId: WS, groupId: GROUP, data: {}, actorCtx: ctx }))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(eqArgs()).toEqual(expect.arrayContaining([['id', GROUP], ['workspace_id', WS]]));
  });

  it('G-UNIT-32 an empty update does not swallow a lookup error', async () => {
    fail('lookup down');
    await expect(groupService.updateGroup({ workspaceId: WS, groupId: GROUP, data: {}, actorCtx: ctx }))
      .rejects.toThrow('lookup down');
  });
});

describe('GRP-03 reads leave out removed members', () => {
  it.each([
    ['listGroups', () => groupService.listGroups({ workspaceId: WS }), []],
    ['getGroup', () => groupService.getGroup({ workspaceId: WS, groupId: GROUP }), { id: GROUP, group_members: [] }],
  ])('%s filters on the member\'s workspace and deleted_at', async (_name, run, data) => {
    ok(data);
    await run();
    expect(eqArgs()).toContainEqual(['group_members.workspace_members.workspace_id', WS]);
    expect(calls('is').map((c) => c.args)).toContainEqual(['group_members.workspace_members.deleted_at', null]);
    expect(calls('select')[0].args[0]).toContain('!inner');
  });
});

describe('GRP-04 / GRP-08 database errors are never turned into success', () => {
  it('G-UNIT-21 create surfaces the function error', async () => {
    db.mockNextRpcResponse({ data: null, error: { message: 'boom' } });
    await expect(groupService.createGroup({ workspaceId: WS, name: 'x', memberIds: ['m'], actorMemberId: 'a', actorCtx: ctx }))
      .rejects.toThrow('boom');
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('G-UNIT-40 an unrelated add error is not reported as "not found"', async () => {
    db.mockNextRpcResponse({ data: null, error: { code: '57014', message: 'statement timeout' } });
    const run = groupService.addGroupMembers({ workspaceId: WS, groupId: GROUP, memberIds: ['m'], actorMemberId: 'a', actorCtx: ctx });
    await expect(run).rejects.toThrow('statement timeout');
    await expect(run).rejects.not.toBeInstanceOf(NotFoundError);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('G-UNIT-41 a failed ownership lookup stops the removal', async () => {
    fail('lookup down');
    await expect(groupService.removeGroupMember({ workspaceId: WS, groupId: GROUP, memberId: 'm', actorCtx: ctx }))
      .rejects.toThrow('lookup down');
    expect(calls('delete')).toHaveLength(0);
  });

  it('G-UNIT-42 add-from-group reports a container lookup error as an error', async () => {
    fail('lookup down');
    await expect(participantService.addParticipantsFromGroup({ workspaceId: WS, containerId: 'c', groupId: GROUP, actorMemberId: 'a' }))
      .rejects.toThrow('lookup down');
  });
});

describe('add-from-group with a large group', () => {
  it('looks members up in slices of at most 100 and audits once', async () => {
    const members = Array.from({ length: 250 }, (_, i) => ({ workspace_member_id: uuid(i) }));
    const ids = members.map((m) => ({ id: m.workspace_member_id }));
    ok({ id: 'c', status: 'active' });
    ok({ id: GROUP, name: 'Big' });
    ok(members);
    ok(ids.slice(0, 100));
    ok(ids.slice(100, 200));
    ok(ids.slice(200));
    ok(null, { count: 250 }); // upsert: counted by the database, no rows returned

    const result = await participantService.addParticipantsFromGroup({ workspaceId: WS, containerId: 'c', groupId: GROUP, actorMemberId: 'a', actorCtx: ctx });

    expect(calls('in').map((c) => c.args[1].length)).toEqual([100, 100, 50]);
    expect(result).toEqual({ added: 250, skipped: 0 });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });
});

describe('GRP-09 / GRP-10', () => {
  it.each([['', null], ['   ', null], [null, null], ['Cousins', 'Cousins']])('stores description %j as %j on update', async (input, stored) => {
    ok({ id: GROUP });
    await groupService.updateGroup({ workspaceId: WS, groupId: GROUP, data: { description: input }, actorCtx: ctx });
    expect(calls('update')[0].args[0].description).toBe(stored);
  });

  it('G-UNIT-50 the deletion entry names the group', async () => {
    ok({ id: GROUP, name: 'Elders' });
    await groupService.deleteGroup({ workspaceId: WS, groupId: GROUP, actorCtx: ctx });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'group.deleted', targetId: GROUP, metadata: { name: 'Elders' } }));
  });
});
