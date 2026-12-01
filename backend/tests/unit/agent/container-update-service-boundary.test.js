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
const { ConflictError } = require('../../../src/utils/errors');
const { AUDIT_ACTIONS } = require('../../../src/constants/audit-actions');
const { context, member } = require('../../helpers/agent-dispute-raise');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const db = require('../../../src/config/supabase').__mockInstance;

const actor = context();
const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const UPDATED_AT = '2026-11-26T10:00:00.123456+00:00';
const NEW_UPDATED_AT = '2026-12-01T09:00:00.000Z';
const unavailable = { code: 'CONTAINER_UPDATE_UNAVAILABLE', statusCode: 503 };
const caller = (changes = {}) => ({ workspaceId: actor.workspace.id, containerId: CONTAINER_ID, callerId: actor.member.id, userId: actor.userId, ...changes });
const row = (changes = {}) => ({ id: CONTAINER_ID, workspace_id: actor.workspace.id, name: 'Wedding', subtitle: null, description: null,
  container_type: 'event', status: 'active', event_date: null, event_type: null, event_type_category: 'other', recurrence_start: null,
  recurrence_end: null, carry_forward_unpaid: false, budget_target: null, budget_currency: null, public_show_names: true,
  enable_money: false, enable_tasks: false, updated_at: UPDATED_AT, deleted_at: null, public_token: 'never-selected', ...changes });
const response = (data) => ({ data, error: null });
const admin = (changes = {}) => member({ role: 'admin', ...changes });
const workspaceRow = (changes = {}) => ({ id: actor.workspace.id, base_currency: 'GBP', deleted_at: null, ...changes });
const script = ({ actorRow = admin(), container = row(), workspace = workspaceRow() } = {}) =>
  db.mockResponses(response(actorRow), response(container), response(workspace));
const reviewed = (changes = {}, extra = {}) => ({ workspace_id: actor.workspace.id, actor_member_id: actor.member.id, member_role: 'admin',
  workspace_base_currency: 'GBP',
  container: { container_id: CONTAINER_ID, name: 'Wedding', subtitle: null, description: null, container_type: 'event', status: 'active',
    event_date: null, event_type: null, event_type_category: 'other', recurrence_start: null, recurrence_end: null,
    carry_forward_unpaid: false, budget_target: null, budget_currency: null, public_show_names: true, enable_money: false,
    enable_tasks: false, updated_at: UPDATED_AT, ...changes }, ...extra });
const ACTOR_CTX = { workspaceId: actor.workspace.id, actorUserId: actor.userId, actorMemberId: actor.member.id, ipAddress: null, userAgent: null };
const NOW = new Date(NEW_UPDATED_AT);
const update = (changes = { name: 'Big wedding' }, extra = {}) => containers.updateReviewedContainer({ workspaceId: actor.workspace.id,
  containerId: CONTAINER_ID, expected: reviewed(), changes, actorCtx: ACTOR_CTX, proposalId: OTHER_ID, now: NOW, ...extra });
const writtenRow = (changes = {}) => ({ id: CONTAINER_ID, status: 'active', updated_at: NEW_UPDATED_AT, name: 'Big wedding', ...changes });

beforeEach(() => { db.reset(); jest.clearAllMocks(); audit.log.mockResolvedValue(); });

describe('getContainerUpdateContext', () => {
  it('returns only the editable snapshot, scoped to the admin, workspace and non-deleted container', async () => {
    script();
    await expect(containers.getContainerUpdateContext(caller())).resolves.toEqual(reviewed());
    expect(db.client.from.mock.calls).toEqual([['workspace_members'], ['containers'], ['workspaces']]);
    expect(db.builder.select.mock.calls.map(([value]) => value).join(' ')).not.toMatch(/\*|public_token|cover_photos/);
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['user_id', actor.userId] }, { method: 'eq', args: ['is_proxy', false] },
      { method: 'eq', args: ['id', CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] },
      { method: 'eq', args: ['id', actor.workspace.id] }, { method: 'is', args: ['deleted_at', null] },
    ]));
    for (const method of ['insert', 'update', 'delete', 'upsert']) expect(db.builder[method]).not.toHaveBeenCalled();
  });

  it('reports a legacy row without a category as other', async () => {
    script({ container: row({ event_type_category: null }) });
    await expect(containers.getContainerUpdateContext(caller())).resolves.toMatchObject({ container: { event_type_category: 'other' } });
  });

  it('carries the workspace base currency and an existing budget', async () => {
    script({ container: row({ enable_money: true, budget_target: 100, budget_currency: 'USD' }), workspace: workspaceRow({ base_currency: 'GBP' }) });
    await expect(containers.getContainerUpdateContext(caller())).resolves.toMatchObject({
      workspace_base_currency: 'GBP', container: { budget_target: 100, budget_currency: 'USD' } });
  });

  it.each(['workspaceId', 'containerId', 'callerId', 'userId'])('rejects malformed %s before reading', async (field) => {
    await expect(containers.getContainerUpdateContext(caller({ [field]: 'invalid' }))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it.each([
    [{ actorRow: null }, 'FORBIDDEN'], [{ actorRow: admin({ role: 'member' }) }, 'FORBIDDEN'],
    [{ actorRow: admin({ id: OTHER_ID }) }, 'FORBIDDEN'], [{ actorRow: admin({ is_active: false }) }, 'FORBIDDEN'],
    [{ container: null }, 'NOT_FOUND'], [{ container: row({ status: 'archived' }) }, 'BUSINESS_RULE_VIOLATION'],
    [{ container: row({ status: 'completed' }) }, 'BUSINESS_RULE_VIOLATION'], [{ container: row({ status: 'cancelled' }) }, 'BUSINESS_RULE_VIOLATION'],
  ])('fails closed on missing or ineligible rows %j', async (changes, code) => {
    script(changes);
    await expect(containers.getContainerUpdateContext(caller())).rejects.toMatchObject({ code });
  });

  it.each([
    [{ container: row({ id: OTHER_ID }) }], [{ container: row({ workspace_id: OTHER_ID }) }], [{ container: row({ name: '' }) }],
    [{ container: row({ updated_at: 'not-a-time' }) }], [{ container: row({ container_type: 'other' }) }],
    [{ container: row({ deleted_at: UPDATED_AT }) }], [{ actorRow: admin({ role: 'owner' }) }],
    [{ workspace: null }], [{ workspace: workspaceRow({ id: OTHER_ID }) }], [{ workspace: workspaceRow({ base_currency: 'XXX' }) }],
    [{ container: row({ budget_target: '10' }) }],
  ])('keeps malformed or unscoped rows unavailable %j', async (changes) => {
    script(changes);
    await expect(containers.getContainerUpdateContext(caller())).rejects.toMatchObject(unavailable);
  });

  it.each([{ error: null }, { data: [], error: null }, { data: row(), error: { message: 'PRIVATE_READ_ERROR' } }])(
    'normalizes a failed read without exposing details %j', async (result) => {
      db.mockResponses(result);
      await expect(containers.getContainerUpdateContext(caller())).rejects.toMatchObject(unavailable);
    });
});

describe('updateReviewedContainer', () => {
  it('updates only the reviewed changes with one conditional write, then audits as agent-initiated', async () => {
    db.mockResponses(response(writtenRow()));
    await expect(update()).resolves.toEqual({ container_id: CONTAINER_ID, changes: { name: 'Big wedding' }, updated_at: NEW_UPDATED_AT });
    expect(db.client.from.mock.calls).toEqual([['containers']]);
    expect(db.getCalls().find((c) => c.method === 'update').args[0]).toEqual({ name: 'Big wedding', updated_at: NEW_UPDATED_AT });
    expect(db.getCalls()).toEqual(expect.arrayContaining([
      { method: 'eq', args: ['id', CONTAINER_ID] }, { method: 'eq', args: ['workspace_id', actor.workspace.id] },
      { method: 'eq', args: ['status', 'active'] }, { method: 'eq', args: ['updated_at', UPDATED_AT] },
      { method: 'is', args: ['deleted_at', null] },
    ]));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ ...ACTOR_CTX, action: AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED,
      targetType: 'container', targetId: CONTAINER_ID, required: true,
      metadata: { fields: ['name'], agent_initiated: true, proposal_id: OTHER_ID } }));
  });

  it('writes a budget with its base currency and reads every changed column back', async () => {
    const changes = { budget_target: 250, budget_currency: 'GBP', enable_money: true };
    db.mockResponses(response(writtenRow({ name: undefined, ...changes })));
    await expect(update(changes)).resolves.toMatchObject({ changes });
    expect(db.getCalls().find((c) => c.method === 'update').args[0]).toEqual({ ...changes, updated_at: NEW_UPDATED_AT });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
      metadata: { fields: ['budget_target', 'budget_currency', 'enable_money'], agent_initiated: true, proposal_id: OTHER_ID } }));
  });

  it('treats zero matched rows as a definite conflict and writes no audit', async () => {
    db.mockResponses(response(null));
    await expect(update()).rejects.toBeInstanceOf(ConflictError);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    ['a database error', { data: null, error: { message: 'PRIVATE_ERROR' } }], ['no response data key', { error: null }],
    ['a malformed row', response({ id: CONTAINER_ID })], ['a different container', response(writtenRow({ id: OTHER_ID }))],
    ['a changed column that did not take effect', response(writtenRow({ name: 'Something else' }))],
    ['a missing changed column', response({ id: CONTAINER_ID, status: 'active', updated_at: NEW_UPDATED_AT })],
    ['a row alongside an error', { data: writtenRow(), error: { message: 'PRIVATE_ERROR' } }],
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
    db.mockResponses(response(writtenRow()));
    audit.log.mockRejectedValue(new Error('audit down'));
    await expect(update()).rejects.toMatchObject(unavailable);
  });

  it.each([
    ['another workspace', { expected: reviewed({}, { workspace_id: OTHER_ID }) }], ['another container', { containerId: OTHER_ID }],
    ['incomplete review details', { expected: { member_role: 'admin' } }], ['an archived container', { expected: reviewed({ status: 'archived' }) }],
    ['empty changes', { changes: {} }], ['unsupported fields', { changes: { cover_photos: [] } }],
    ['disabling money', { expected: reviewed({ enable_money: true }), changes: { enable_money: false } }],
    ['a same-value change', { changes: { name: 'Wedding' } }],
    ['a currency that is not derived', { changes: { budget_target: 5, budget_currency: 'USD', enable_money: true } }],
    ['a budget without its currency', { changes: { budget_target: 5, enable_money: true } }],
  ])('rejects %s before writing', async (_label, overrides) => {
    await expect(update(undefined, overrides)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(db.client.from).not.toHaveBeenCalled();
  });

  it('refuses a pool end date that is already in the past without writing', async () => {
    const pool = reviewed({ container_type: 'recurring', recurrence_start: '2026-01-01' });
    await expect(update({ recurrence_end: '2026-11-30' }, { expected: pool })).rejects.toBeInstanceOf(ConflictError);
    expect(db.client.from).not.toHaveBeenCalled();
  });
});
