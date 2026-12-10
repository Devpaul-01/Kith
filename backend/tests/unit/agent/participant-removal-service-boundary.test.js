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

const participants = require('../../../src/services/participant.service');
const audit = require('../../../src/services/audit.service');
const notification = require('../../../src/services/notification.service');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { ConflictError } = require('../../../src/utils/errors');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const h = require('../../helpers/agent-participant-removal');
const db = require('../../../src/config/supabase').__mockInstance;

const originalMaybeSingle = db.builder.maybeSingle.getMockImplementation();
const actor = h.adminContext();
const actorCtx = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id,
  ipAddress: '127.0.0.1', userAgent: 'participant-removal-boundary-test' };
const unavailable = { code: 'PARTICIPANT_REMOVAL_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID, participantId: h.PARTICIPANT_ID,
  callerId: actor.member.id, userId: actor.userId, ...changes });
const response = (data) => ({ data, error: null });
const count = (value) => ({ data: null, count: value, error: null });

// Read order: actor, container, participant, unsettled entries, open tasks, targets, carry-forwards, paid entries (last).
const contextScript = (changes = {}) => [
  response('actor' in changes ? changes.actor : h.actorRow()), response('container' in changes ? changes.container : h.containerRow()),
  response('participant' in changes ? changes.participant : h.participantRow()),
  'unsettled' in changes ? changes.unsettled : count(2), 'tasks' in changes ? changes.tasks : count(3),
  'targets' in changes ? changes.targets : count(4), 'carry' in changes ? changes.carry : count(1),
  'paid' in changes ? changes.paid : count(0),
];
const scriptContext = (changes = {}) => db.mockResponses(...contextScript(changes));
const apply = (overrides = {}) => participants.removeReviewedParticipant({ workspaceId: actor.workspace.id, containerId: h.CONTAINER_ID,
  participantId: h.PARTICIPANT_ID, expected: h.removalContext(), actorCtx, proposalId: h.PROPOSAL_ID, ...overrides });
const scriptWrite = (write = response(h.deletedRow()), changes = {}) => db.mockResponses(...contextScript(changes), write);
const expectNoWrite = () => {
  for (const method of ['insert', 'update', 'upsert', 'delete']) expect(db.builder[method]).not.toHaveBeenCalled();
  expect(db.client.rpc).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
  expect(notification.send).not.toHaveBeenCalled();
};

beforeEach(() => {
  db.reset(); db.builder.maybeSingle.mockImplementation(originalMaybeSingle);
  audit.log.mockReset().mockResolvedValue(); notification.send.mockReset().mockResolvedValue();
});

describe('getParticipantRemovalContext', () => {
  it('reads the admin, container, participant and five head counts in order, returning only the safe snapshot', async () => {
    scriptContext({ container: h.containerRow({ public_token: 'never-selected', secret: 'PRIVATE' }),
      participant: h.participantRow({ notes: 'PRIVATE_NOTE', secret: 'PRIVATE' }) });
    const selected = await participants.getParticipantRemovalContext(caller());
    expect(selected).toEqual(h.removalContext());
    expect(JSON.stringify(selected)).not.toMatch(/PRIVATE|never-selected|Pays monthly/);
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants',
      'ledger_entries', 'container_tasks', 'contributor_targets', 'cycle_carry_forwards', 'ledger_entries']);
    const calls = db.getCalls();
    expect(calls).toEqual(expect.arrayContaining([
      ...[['id', actor.member.id], ['workspace_id', actor.workspace.id], ['user_id', actor.userId], ['role', 'admin'], ['is_active', true],
        ['is_proxy', false], ['id', h.CONTAINER_ID], ['id', h.PARTICIPANT_ID], ['contributor_id', h.MEMBER_ID], ['assigned_to', h.MEMBER_ID]]
        .map((args) => ({ method: 'eq', args }))]));
    // Both ledger counts are scoped to this contributor.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'contributor_id')).toEqual(Array(2).fill({ method: 'eq', args: ['contributor_id', h.MEMBER_ID] }));
    // Container-scoped: container read excluded; participant, two ledger counts and the task count.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'container_id')).toHaveLength(4);
    // The target and carry-forward counts are scoped to this participant only.
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'container_participant_id')).toEqual(Array(2).fill({ method: 'eq', args: ['container_participant_id', h.PARTICIPANT_ID] }));
    expect(calls.filter((c) => c.method === 'eq' && c.args[0] === 'workspace_id')).toHaveLength(2);
    // The admin, the container and the task count each filter soft-deleted rows.
    expect(calls.filter((c) => c.method === 'is' && c.args[0] === 'deleted_at')).toHaveLength(3);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*/);
    expect(db.builder.select.mock.calls.slice(-5).map(([, options]) => options)).toEqual(Array(5).fill({ count: 'exact', head: true }));
    expectNoWrite();
  });

  it('counts unsettled entries and open tasks, then checks the paid statuses last', async () => {
    scriptContext();
    await participants.getParticipantRemovalContext(caller());
    const statuses = db.getCalls().filter((call) => call.method === 'in').map((call) => call.args);
    expect(statuses).toEqual([['status', ['pending', 'proof_uploaded', 'disputed']], ['status', ['pending', 'in_progress', 'overdue']],
      ['status', ['confirmed', 'resolved']]]);
  });

  it.each(['active', 'completed', 'archived', 'cancelled'])('accepts a participant of a %s container, including zero counts', async (status) => {
    scriptContext({ container: h.containerRow({ status, container_type: 'recurring', enable_money: false }), unsettled: count(0), tasks: count(0),
      targets: count(0), carry: count(0) });
    await expect(participants.getParticipantRemovalContext(caller())).resolves.toEqual(h.removalContext(
      { status, container_type: 'recurring', enable_money: false }, {},
      { unsettled_entry_count: 0, open_task_count: 0, target_count: 0, carry_forward_count: 0 }));
  });

  it('shows the member state without blocking: inactive, proxy, admin-role and role-less participants are eligible', async () => {
    scriptContext({ participant: h.participantRow({ role: null, money_enabled: false }, { is_active: false, is_proxy: true, role: 'admin' }) });
    await expect(participants.getParticipantRemovalContext(caller())).resolves.toEqual(h.removalContext({}, {
      role: null, money_enabled: false, member_active: false, selected_member_proxy: true, selected_member_role: 'admin' }));
    scriptContext({ participant: h.participantRow({}, { deleted_at: '2026-11-20T00:00:00.000Z' }) });
    await expect(participants.getParticipantRemovalContext(caller())).resolves.toEqual(h.removalContext({}, { member_active: false }));
  });

  it.each(['workspaceId', 'containerId', 'participantId', 'callerId', 'userId'])('rejects invalid %s before access', async (field) => {
    await expect(participants.getParticipantRemovalContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actor: null }, 'FORBIDDEN'], [{ actor: h.actorRow({ role: 'member' }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ is_proxy: true }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actor: h.actorRow({ user_id: OTHER_ID }) }, 'FORBIDDEN'],
    [{ actor: h.actorRow({ is_active: false }) }, 'FORBIDDEN'], [{ container: null }, 'NOT_FOUND'], [{ participant: null }, 'NOT_FOUND'],
    [{ paid: count(1) }, 'BUSINESS_RULE_VIOLATION'], [{ paid: count(25) }, 'BUSINESS_RULE_VIOLATION'],
  ])('maps scope and paid-entry restrictions to safe errors %#', async (changes, code) => {
    scriptContext(changes);
    await expect(participants.getParticipantRemovalContext(caller())).rejects.toMatchObject({ code });
  });

  it('refuses a participant with confirmed or resolved entries with the ordinary message', async () => {
    scriptContext({ paid: count(2) });
    await expect(participants.getParticipantRemovalContext(caller())).rejects.toThrow('Cannot remove participant with confirmed (or resolved) ledger entries');
  });

  it.each([
    [{ container: h.containerRow({ id: OTHER_ID }) }], [{ container: h.containerRow({ workspace_id: OTHER_ID }) }],
    [{ container: h.containerRow({ name: '' }) }], [{ container: h.containerRow({ updated_at: 'bad' }) }],
    [{ container: h.containerRow({ container_type: 'other' }) }], [{ container: h.containerRow({ status: 'deleted' }) }],
    [{ container: h.containerRow({ deleted_at: h.REVIEWED_TIME }) }],
    [{ participant: h.participantRow({ id: OTHER_ID }) }], [{ participant: h.participantRow({ container_id: OTHER_ID }) }],
    [{ participant: h.participantRow({ workspace_member_id: 'x' }) }], [{ participant: h.participantRow({ added_at: 'bad' }) }],
    [{ participant: h.participantRow({ workspace_members: null }) }], [{ participant: h.participantRow({ workspace_members: [] }) }],
    [{ participant: h.participantRow({}, { workspace_id: OTHER_ID }) }], [{ participant: h.participantRow({}, { is_proxy: 'no' }) }],
    [{ participant: h.participantRow({}, { is_active: null }) }], [{ participant: h.participantRow({}, { role: 'owner' }) }],
    [{ participant: h.participantRow({}, { display_name: 5 }) }], [{ participant: h.participantRow({}, { display_name: '' }) }],
    [{ participant: h.participantRow({}, { deleted_at: 5 }) }],
    [{ unsettled: { data: null, count: null, error: null } }], [{ unsettled: count(-1) }], [{ tasks: count(1.5) }],
    [{ targets: { data: null, count: '1', error: null } }], [{ carry: { data: null, count: 1, error: { message: 'PRIVATE' } } }],
    [{ paid: { data: null, count: null, error: null } }], [{ paid: { data: null, count: 0, error: { message: 'PRIVATE' } } }],
  ])('keeps malformed, unscoped or uncountable reads unavailable %#', async (changes) => {
    scriptContext(changes);
    const failure = await participants.getParticipantRemovalContext(caller()).catch((error) => error);
    expect(failure).toMatchObject(unavailable);
    expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
  });

  it.each([{ error: null }, { data: [], error: null }, { data: h.actorRow(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed or malformed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      const failure = await participants.getParticipantRemovalContext(caller()).catch((error) => error);
      expect(failure).toMatchObject(unavailable);
      expect(JSON.stringify(failure.message)).not.toContain('PRIVATE');
    });
});

describe('removeReviewedParticipant', () => {
  it('re-reads the context, deletes with one conditional write, then audits', async () => {
    scriptWrite();
    await expect(apply()).resolves.toEqual(h.result());
    expect(db.client.from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'containers', 'container_participants',
      'ledger_entries', 'container_tasks', 'contributor_targets', 'cycle_carry_forwards', 'ledger_entries', 'container_participants']);
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    const calls = db.getCalls();
    const writeCalls = calls.slice(calls.findIndex((call) => call.method === 'delete'));
    expect(writeCalls).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', h.PARTICIPANT_ID] }, { method: 'eq', args: ['container_id', h.CONTAINER_ID] },
      { method: 'eq', args: ['workspace_member_id', h.MEMBER_ID] }, { method: 'eq', args: ['money_enabled', true] },
      { method: 'eq', args: ['tasks_enabled', true] }, { method: 'eq', args: ['exclude_from_public', false] },
      { method: 'eq', args: ['added_at', h.ADDED_TIME] }, { method: 'eq', args: ['role', 'Treasurer'] },
      { method: 'select', args: ['id, container_id, workspace_member_id'] },
    ]));
    expect(audit.log).toHaveBeenCalledWith({ ...actorCtx, workspaceId: actor.workspace.id, action: AUDIT_ACTIONS.CONTAINER_PARTICIPANT_REMOVED,
      targetType: 'container', targetId: h.CONTAINER_ID, required: true, metadata: { agent_initiated: true, proposal_id: h.PROPOSAL_ID,
        participant_id: h.PARTICIPANT_ID, workspace_member_id: h.MEMBER_ID, unsettled_entry_count: 2, open_task_count: 3,
        deleted_target_count: 4, deleted_carry_forward_count: 1 } });
    expect(AUDIT_ACTIONS.CONTAINER_PARTICIPANT_REMOVED).toBe('container.participant_removed');
  });

  it('conditions a role-less participant on a null role', async () => {
    scriptWrite(response(h.deletedRow()), { participant: h.participantRow({ role: null }) });
    await expect(apply({ expected: h.removalContext({}, { role: null }) })).resolves.toEqual(h.result());
    const calls = db.getCalls();
    const writeCalls = calls.slice(calls.findIndex((call) => call.method === 'delete'));
    expect(writeCalls).toEqual(expect.arrayContaining([{ method: 'is', args: ['role', null] }]));
    expect(writeCalls).not.toEqual(expect.arrayContaining([{ method: 'eq', args: ['role', null] }]));
  });

  it('deletes only the participant row: never entries, tasks, targets, carry-forwards or the member, and sends nothing', async () => {
    scriptWrite();
    await apply();
    expect(db.builder.delete).toHaveBeenCalledTimes(1);
    expect(db.client.from.mock.calls.map(([table]) => table).filter((table) => table === 'container_participants')).toHaveLength(2);
    expect(db.builder.insert).not.toHaveBeenCalled();
    expect(db.builder.update).not.toHaveBeenCalled();
    expect(db.builder.upsert).not.toHaveBeenCalled();
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(notification.send).not.toHaveBeenCalled();
  });

  it('builds the receipt only from known fields', async () => {
    scriptWrite(response({ ...h.deletedRow(), notes: 'PRIVATE', role: 'PRIVATE_ROLE' }));
    const result = await apply();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
    expect(Object.keys(result).sort()).toEqual(['container_id', 'participant_id', 'workspace_member_id']);
  });

  it('re-checks the paid-entry restriction at execution, last before the write', async () => {
    scriptContext({ paid: count(1) });
    await expect(apply()).rejects.toBeInstanceOf(ConflictError);
    expectNoWrite();
  });

  it('treats any change to the participant, container, counts or admin after review as a conflict without writing', async () => {
    for (const changes of [{ container: h.containerRow({ name: 'Renamed' }) }, { container: h.containerRow({ updated_at: '2026-12-06T00:00:00.000Z' }) },
      { container: h.containerRow({ status: 'archived' }) }, { participant: h.participantRow({ role: 'Chair' }) },
      { participant: h.participantRow({ money_enabled: false }) }, { participant: h.participantRow({ tasks_enabled: false }) },
      { participant: h.participantRow({ exclude_from_public: true }) }, { participant: h.participantRow({ added_at: '2026-11-02T00:00:00.000Z' }) },
      { participant: h.participantRow({}, { display_name: 'Renamed' }) }, { participant: h.participantRow({}, { is_active: false }) },
      { unsettled: count(3) }, { tasks: count(0) }, { targets: count(5) }, { carry: count(0) }]) {
      db.reset(); audit.log.mockClear();
      scriptContext(changes);
      await expect(apply()).rejects.toBeInstanceOf(ConflictError);
      expectNoWrite();
    }
  });

  it('ignores a change to the free-text notes, which are not part of the card', async () => {
    scriptWrite(response(h.deletedRow()), { participant: h.participantRow({ notes: 'rewritten' }) });
    await expect(apply()).resolves.toEqual(h.result());
  });

  it.each([
    [{ actor: null }], [{ actor: h.actorRow({ role: 'member' }) }], [{ container: null }], [{ participant: null }], [{ paid: count(1) }],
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
    ['a database error', { data: null, error: { message: 'PRIVATE' } }], ['no data key', { error: null }], ['a malformed row', response({ id: h.PARTICIPANT_ID })],
    ['a different participant', response(h.deletedRow({ id: OTHER_ID }))], ['a different container', response(h.deletedRow({ container_id: OTHER_ID }))],
    ['a different member', response(h.deletedRow({ workspace_member_id: OTHER_ID }))],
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
      expect(db.builder.delete).toHaveBeenCalledTimes(1);
      expect(audit.log).not.toHaveBeenCalled();
    });

  it('keeps a failed required audit uncertain', async () => {
    scriptWrite();
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(apply()).rejects.toMatchObject(unavailable);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ required: true }));
  });

  it.each([
    [{ expected: { ...h.removalContext(), workspace_id: OTHER_ID } }], [{ containerId: OTHER_ID }], [{ participantId: OTHER_ID }], [{ proposalId: 'x' }],
    [{ actorCtx: { ...actorCtx, actorUserId: 'x' } }], [{ actorCtx: { ...actorCtx, workspaceId: OTHER_ID } }], [{ actorCtx: { ...actorCtx, actorMemberId: OTHER_ID } }],
    [{ actorCtx: undefined }], [{ expected: { ...h.removalContext(), member_role: 'member' } }],
    [{ expected: h.removalContext({}, {}, { paid_entry_count: 1 }) }], [{ expected: h.removalContext({}, { notes: 'x' }) }],
    [{ expected: undefined }], [{ participantId: 'x' }],
  ])('rejects mismatched or unreviewed details before reading or writing %#', async (changes) => {
    await expect(apply(changes)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

describe('ordinary removeParticipant route behaviour', () => {
  it('is unchanged: the reviewed path is a separate function', () => {
    expect(typeof participants.removeParticipant).toBe('function');
    expect(participants.removeParticipant).not.toBe(participants.removeReviewedParticipant);
  });
});
