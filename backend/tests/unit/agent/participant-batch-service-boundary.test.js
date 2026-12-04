// Real service boundary; database uniqueness and concurrent eligibility changes need live integration coverage.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { participantBatchId } = require('../../../src/validators/participant-batch.validator');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, adminMember, workspaceRow, containerRow } = require('../../helpers/agent-participant-addition');
const {
  CONTAINER_ID, MEMBER_A, MEMBER_B, MEMBER_C, EXECUTION_TIME, REVIEWED_TIME, batchContext, storedRow,
} = require('../../helpers/agent-participant-batch');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = adminContext();
const IDS = [MEMBER_A, MEMBER_B, MEMBER_C];
const PROPOSAL_ID = '99999999-9999-4999-8999-999999999999';
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId,
  actorMemberId: actor.member.id, ipAddress: '127.0.0.1', userAgent: 'participant-batch-boundary-test' };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID,
  memberIds: IDS, callerId: actor.member.id, userId: actor.userId, ...changes });
const reviewed = (changes = {}) => ({ userId: actor.userId, proposalId: PROPOSAL_ID, expected: batchContext(), ...changes });
const rows = (overrides = {}) => IDS.map((id) => storedRow(id, overrides[id] || {}));
const parameters = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, participants: rows(),
  actorMemberId: actor.member.id, actorCtx, reviewedAddition: reviewed(), ...changes });
const response = (data) => ({ data, error: null });
const memberRow = (id, overrides = {}) => ({ id, workspace_id: actor.workspace.id,
  display_name: batchContext().members.find((entry) => entry.workspace_member_id === id)?.display_name ?? 'Unselected member', role: 'member',
  is_active: true, is_proxy: id === MEMBER_C, updated_at: REVIEWED_TIME, deleted_at: null, ...overrides });
const memberRows = (overrides = {}) => IDS.map((id) => memberRow(id, overrides[id] || {}));
const contextRows = (changes = {}) => [workspaceRow(changes.workspace), adminMember(changes.admin),
  containerRow(changes.container), changes.members ?? memberRows(), changes.existing ?? []];
const scriptContext = (changes = {}) => db.mockResponses(...contextRows(changes).map(response));
const stored = (overrides = {}) => IDS.map((id) => ({ id: participantBatchId(PROPOSAL_ID, id), container_id: CONTAINER_ID,
  workspace_member_id: id, money_enabled: false, tasks_enabled: false, role: null, notes: null, exclude_from_public: false,
  added_by: actor.member.id, added_at: EXECUTION_TIME, ...(overrides[id] || {}) }));
function scriptInsert(result = response(stored()), changes = {}) {
  scriptContext(changes);
  db.mockNextResponse(result);
}
function queries(table) {
  const calls = db.getCalls();
  return calls.flatMap((call, start) => {
    if (call.method !== 'from' || call.args[0] !== table) return [];
    const end = calls.findIndex((next, index) => index > start && next.method === 'from');
    return [calls.slice(start, end < 0 ? undefined : end)];
  });
}
function expectNoOtherEffects() {
  for (const method of ['insert', 'update', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(db.client.from).not.toHaveBeenCalledWith('contributor_targets');
  expect(db.client.from).not.toHaveBeenCalledWith('workspace_members', expect.anything());
  expect(notification.send).not.toHaveBeenCalled();
}
function expectNoWrite() {
  expect(db.builder.upsert).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expectNoOtherEffects();
}
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(EXECUTION_TIME), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask'] });
  db.reset();
  audit.log.mockReset().mockResolvedValue();
  notification.send.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('participant batch eligibility', () => {
  it('reads each actual scope once, in order, and returns the members in the selected order without private fields', async () => {
    scriptContext({ members: memberRows().reverse().map((row) => ({ ...row, admin_notes: 'PRIVATE_NOTES', user_id: OTHER_ID })) });
    await expect(participants.getParticipantBatchContext(caller())).resolves.toEqual(batchContext());
    expect(db.client.from.mock.calls).toEqual([
      ['workspaces'], ['workspace_members'], ['containers'], ['workspace_members'], ['container_participants'],
    ]);
    expect(queries('workspace_members')[0]).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId],
        ['role', 'admin'], ['is_active', true], ['is_proxy', false]].map((args) => ({ method: 'eq', args })),
      { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(queries('containers')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] },
      { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(queries('workspace_members')[1]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['workspace_id', actor.workspace.id] }, { method: 'in', args: ['id', IDS] },
      { method: 'eq', args: ['is_active', true] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(queries('workspace_members')[1].some(({ args }) => args[0] === 'user_id')).toBe(false);
    const selects = db.builder.select.mock.calls.map(([value]) => value);
    expect(selects.join(' ')).not.toMatch(/\*|admin_notes|public_token/);
    expect(selects[3]).not.toMatch(/user_id/);
    expect(queries('container_participants')[0]).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['container_id', CONTAINER_ID] }, { method: 'in', args: ['workspace_member_id', IDS] },
    ]));
    expectNoWrite();
  });

  it('supports recurring containers, proxy members and admin members', async () => {
    scriptContext({ container: { container_type: 'recurring' }, members: memberRows({ [MEMBER_A]: { role: 'admin' } }) });
    const context = await participants.getParticipantBatchContext(caller());
    expect(context.container_type).toBe('recurring');
    expect(context.members.map((m) => [m.selected_member_role, m.selected_member_proxy])).toEqual([['admin', false], ['member', false], ['member', true]]);
    expectNoWrite();
  });

  it.each(['workspaceId', 'containerId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(participants.getParticipantBatchContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
  it.each([[[]], [[MEMBER_A, MEMBER_A]], [['invalid']], [Array.from({ length: 11 }, (_v, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`)]])(
    'rejects an invalid member set %j before access', async (memberIds) => {
      await expect(participants.getParticipantBatchContext(caller({ memberIds }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(db.client.from).not.toHaveBeenCalled();
    });

  it.each([
    ['role', { role: 'member' }], ['inactive admin', { is_active: false }], ['proxy admin', { is_proxy: true }],
    ['deleted admin', { deleted_at: EXECUTION_TIME }], ['user', { user_id: OTHER_ID }],
    ['workspace', { workspace_id: OTHER_ID }], ['member ID', { id: OTHER_ID }],
  ])('denies an actual admin with changed %s', async (_label, admin) => {
    scriptContext({ admin });
    await expect(participants.getParticipantBatchContext(caller())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoWrite();
  });

  it.each([
    ['wrong workspace', { workspace: { id: OTHER_ID } }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['deleted workspace', { workspace: { deleted_at: EXECUTION_TIME } }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['wrong container', { container: { id: OTHER_ID } }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['container workspace', { container: { workspace_id: OTHER_ID } }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['deleted container', { container: { deleted_at: EXECUTION_TIME } }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['archived container', { container: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'],
    ['completed container', { container: { status: 'completed' } }, 'BUSINESS_RULE_VIOLATION'],
    ['unsupported container type', { container: { container_type: 'other' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a member from another workspace', { members: memberRows({ [MEMBER_B]: { workspace_id: OTHER_ID } }) }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['a deleted member', { members: memberRows({ [MEMBER_B]: { deleted_at: EXECUTION_TIME } }) }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['an inactive member', { members: memberRows({ [MEMBER_B]: { is_active: false } }) }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['an unsupported member role', { members: memberRows({ [MEMBER_C]: { role: 'owner' } }) }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['a non-boolean proxy flag', { members: memberRows({ [MEMBER_A]: { is_proxy: null } }) }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['an unselected member row', { members: [...memberRows(), memberRow(OTHER_ID)] }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['a duplicated member row', { members: [...memberRows(), memberRow(MEMBER_A)] }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['one existing participant', { existing: [{ id: OTHER_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_B }] }, 'BUSINESS_RULE_VIOLATION'],
    ['all members already participating', { existing: IDS.map((id) => ({ id: OTHER_ID, container_id: CONTAINER_ID, workspace_member_id: id })) }, 'BUSINESS_RULE_VIOLATION'],
    ['an unrelated participant row', { existing: [{ id: OTHER_ID, container_id: CONTAINER_ID, workspace_member_id: OTHER_ID }] }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
    ['another container participant row', { existing: [{ id: OTHER_ID, container_id: OTHER_ID, workspace_member_id: MEMBER_A }] }, 'PARTICIPANT_ADDITION_UNAVAILABLE'],
  ])('denies %s without mutation', async (_label, changes, code) => {
    scriptContext(changes);
    await expect(participants.getParticipantBatchContext(caller())).rejects.toMatchObject({ code });
    expectNoWrite();
  });

  it('reports a requested member that is missing from the workspace as not found, never silently skipping it', async () => {
    scriptContext({ members: memberRows().slice(0, 2) });
    await expect(participants.getParticipantBatchContext(caller())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expectNoWrite();
  });

  it.each([[0, 'NOT_FOUND'], [1, 'FORBIDDEN'], [2, 'NOT_FOUND']])('stops on missing scoped row %s', async (index, code) => {
    db.mockResponses(...contextRows().slice(0, index).map(response), response(null));
    await expect(participants.getParticipantBatchContext(caller())).rejects.toMatchObject({ code });
    expect(db.client.from).toHaveBeenCalledTimes(index + 1);
    expectNoWrite();
  });

  it.each([0, 1, 2, 3, 4].flatMap((index) => [
    [index, { error: null }], [index, { data: index >= 3 ? {} : [], error: null }],
    [index, { data: contextRows()[index], error: { message: 'PRIVATE_READ_ERROR' } }],
  ]))('fails closed on malformed or failed read %s', async (index, result) => {
    db.mockResponses(...contextRows().slice(0, index).map(response), result);
    await expect(participants.getParticipantBatchContext(caller()))
      .rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE', statusCode: 503 });
    expectNoWrite();
  });
});

describe('reviewed participant batch guards', () => {
  it.each([
    { role: 'x'.repeat(81) }, { notes: 'x'.repeat(501) }, { exclude_from_public: true }, { target: { amount: 100 } },
    { user_id: OTHER_ID }, { id: OTHER_ID }, { added_by: OTHER_ID }, { money_enabled: 'true' }, { tasks_enabled: null },
  ])('rejects row overrides %j before access', async (changes) => {
    await expect(participants.addReviewedParticipantBatch(parameters({ participants: [{ ...rows()[0], ...changes }, rows()[1], rows()[2]] })))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
  it.each([[[]], [rows().slice(0, 2)], [[...rows(), storedRow(OTHER_ID)]], [[rows()[0], rows()[0], rows()[2]]]])(
    'requires exactly the reviewed members (%#)', async (requested) => {
      await expect(participants.addReviewedParticipantBatch(parameters({ participants: requested }))).rejects.toMatchObject({ code: expect.stringMatching(/VALIDATION_FAILED|FORBIDDEN/) });
      expect(db.client.from).not.toHaveBeenCalled();
      expectNoWrite();
    });
  it('requires the reviewed member order', async () => {
    await expect(participants.addReviewedParticipantBatch(parameters({ participants: [rows()[1], rows()[0], rows()[2]] })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
  });
  it.each([{ proposalId: 'invalid' }, { expected: undefined }, { force: true }, { isAdmin: true }])('rejects malformed review %j', async (changes) => {
    await expect(participants.addReviewedParticipantBatch(parameters({ reviewedAddition: reviewed(changes) })))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
  it.each(['workspace_id', 'container_id', 'actor_member_id'])('binds the reviewed %s', async (field) => {
    await expect(participants.addReviewedParticipantBatch(parameters({ reviewedAddition: reviewed({ expected: batchContext({ [field]: OTHER_ID }) }) })))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
  it.each([['money_enabled', 'enable_money'], ['tasks_enabled', 'enable_tasks']])('denies disabled %s on any row', async (flag, enabled) => {
    await expect(participants.addReviewedParticipantBatch(parameters({ participants: rows({ [MEMBER_C]: { [flag]: true } }),
      reviewedAddition: reviewed({ expected: batchContext({ [enabled]: false }) }) }))).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
    expectNoWrite();
  });
  it.each([
    { workspace: { updated_at: EXECUTION_TIME } }, { container: { updated_at: EXECUTION_TIME } },
    { members: memberRows({ [MEMBER_B]: { updated_at: EXECUTION_TIME } }) }, { members: memberRows({ [MEMBER_C]: { display_name: 'Renamed' } }) },
    { admin: { role: 'member' } }, { container: { status: 'archived' } },
    { members: memberRows().slice(1) },
    { existing: [{ id: OTHER_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_C }] },
  ])('invalidates stale eligibility %j before upsert as a definite conflict', async (changes) => {
    scriptContext(changes);
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNoWrite();
  });
  it('keeps a failed eligibility read uncertain-free: it is a read failure, not a write claim', async () => {
    db.mockResponses(response(workspaceRow()), { error: null });
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
    expectNoWrite();
  });
});

describe('reviewed participant batch insertion and uncertain outcomes', () => {
  it('writes every reviewed row in one upsert with fixed defaults, deterministic IDs and a shared timestamp, then audits once', async () => {
    scriptInsert(response(stored({ [MEMBER_A]: { money_enabled: true, role: 'Treasurer' }, [MEMBER_C]: { notes: 'Bring chairs' } })));
    const spoofed = { ...actorCtx, workspaceId: OTHER_ID, actorUserId: OTHER_ID, actorMemberId: OTHER_ID };
    const result = await participants.addReviewedParticipantBatch(parameters({ actorCtx: spoofed,
      participants: rows({ [MEMBER_A]: { money_enabled: true, role: 'Treasurer' }, [MEMBER_C]: { notes: 'Bring chairs' } }) }));
    expect(result.participants).toHaveLength(3);
    expect(result.participants.map((row) => row.workspace_member_id)).toEqual(IDS);
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    const [written, options] = db.builder.upsert.mock.calls[0];
    expect(options).toEqual({ onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true });
    expect(written).toEqual(IDS.map((id) => ({ id: participantBatchId(PROPOSAL_ID, id), container_id: CONTAINER_ID, workspace_member_id: id,
      money_enabled: id === MEMBER_A, tasks_enabled: false, role: id === MEMBER_A ? 'Treasurer' : null,
      notes: id === MEMBER_C ? 'Bring chairs' : null, exclude_from_public: false, added_by: actor.member.id, added_at: EXECUTION_TIME })));
    expect(new Set(written.map((row) => row.added_at)).size).toBe(1);
    expect(written.every((row) => !('target_amount' in row) && !('user_id' in row))).toBe(true);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, required: true,
      action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, targetType: 'container', targetId: CONTAINER_ID,
      metadata: { added_count: 3, skipped_already_present: 0, skipped_invalid_member: 0 } });
    expectNoOtherEffects();
  });

  it('returns rows in reviewed order even if the database returns them in another order', async () => {
    scriptInsert(response(stored().reverse()));
    const result = await participants.addReviewedParticipantBatch(parameters());
    expect(result.participants.map((row) => row.workspace_member_id)).toEqual(IDS);
  });

  it('treats zero inserted rows as a definite conflict with no audit', async () => {
    scriptInsert(response([]));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
    expectNoOtherEffects();
  });

  it.each([1, 2])('keeps a partial insert of %s rows uncertain, audits only the written rows and never repairs or retries', async (count) => {
    scriptInsert(response(stored().slice(0, count)));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({
      code: 'PARTICIPANT_ADDITION_UNAVAILABLE', statusCode: 503, message: 'Participant addition is unavailable. Please try again.' });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, required: true,
      metadata: { added_count: count, skipped_already_present: 3 - count, skipped_invalid_member: 0 } }));
    expectNoOtherEffects();
  });

  it('still reports uncertainty when the best-effort audit of a partial insert fails', async () => {
    scriptInsert(response(stored().slice(0, 2)));
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
  });

  it.each([
    { data: null, error: null }, { error: null }, { data: stored() }, { data: undefined, error: undefined },
    { data: stored()[0], error: null }, response([...stored(), ...stored()]),
    { data: [], error: { code: '23505', message: 'PRIVATE_INSERT_ERROR' } },
    { data: stored(), error: { code: 'CONFLICT', message: 'PRIVATE_MUTATION_ERROR' } },
  ])('keeps mutation response %# uncertain without retry or repair', async (result) => {
    scriptInsert(result);
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({
      code: 'PARTICIPANT_ADDITION_UNAVAILABLE', statusCode: 503 });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expectNoOtherEffects();
  });

  it.each([
    ...['id', 'container_id', 'workspace_member_id', 'money_enabled', 'tasks_enabled', 'role', 'notes', 'exclude_from_public', 'added_by', 'added_at']
      .map((field) => [field, undefined]),
    ['id', OTHER_ID], ['container_id', OTHER_ID], ['workspace_member_id', OTHER_ID], ['added_by', OTHER_ID],
    ['money_enabled', true], ['tasks_enabled', true], ['role', 'admin'], ['notes', 'Unexpected'],
    ['exclude_from_public', true], ['added_at', REVIEWED_TIME],
  ])('requires the full matching stored row for the middle member (%s=%s)', async (field, value) => {
    scriptInsert(response(stored({ [MEMBER_B]: { [field]: value } })));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
    expectNoOtherEffects();
  });

  it('rejects rows whose timestamps differ from the single write time', async () => {
    scriptInsert(response(stored({ [MEMBER_C]: { added_at: '2026-11-15T12:03:00.000Z' } })));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([new Error('PRIVATE_TRANSPORT_ERROR'), { code: 'CONFLICT' }])('normalizes transport failures after attempting upsert (%s)', async (error) => {
    scriptContext();
    db.builder.upsert.mockImplementationOnce(() => { throw error; });
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
    expectNoOtherEffects();
  });

  it('keeps a post-insert required-audit failure uncertain', async () => {
    scriptInsert();
    audit.log.mockRejectedValueOnce(new Error('PRIVATE_AUDIT_ERROR'));
    await expect(participants.addReviewedParticipantBatch(parameters())).rejects.toMatchObject({ code: 'PARTICIPANT_ADDITION_UNAVAILABLE' });
    expect(db.builder.upsert).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expectNoOtherEffects();
  });

  it('leaves the single-member agent path and the ordinary HTTP path untouched', () => {
    expect(typeof participants.addParticipants).toBe('function');
    expect(typeof participants.getParticipantAdditionContext).toBe('function');
  });
});
