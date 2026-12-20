jest.mock('../../../src/agent/services/tool-registry.service', () => ({ executeReadTool: jest.fn() }));

const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { resolveTarget } = require('../../../src/agent/services/target-resolution.service');
const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { context } = require('../../helpers/agent-proposal');

const actor = context();
const admin = { ...actor, member: { ...actor.member, role: 'admin' } };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const accepted = (field, payload) => chatInputSchema.safeParse({ message: 'That one.', [field]: payload }).success;

afterEach(() => { jest.restoreAllMocks(); executeReadTool.mockReset(); });
const spy = (module, name, impl) => jest.spyOn(require(`../../../src/agent/services/${module}`), name).mockImplementation(impl);

describe('mark_notification_read', () => {
  const notifications = [
    { id: id(1), title: 'Rent due', body: 'Monthly dues are due Friday', created_at: '2026-12-01T00:00:00Z' },
    { id: id(2), title: 'Task assigned', body: 'Tent setup', created_at: '2026-12-02T00:00:00Z' },
  ];
  beforeEach(() => {
    executeReadTool.mockResolvedValue({ notifications, pagination: { next_page: null } });
    spy('notification-proposal.service', 'selectNotification', async ({ notificationId }) => ({ id: notificationId }));
  });

  it('lists the member\'s own unread notifications when several are unread and nothing is described', async () => {
    const result = await resolveTarget({ context: actor, purpose: 'mark_notification_read' });
    expect(executeReadTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'list_notifications', context: actor, args: expect.objectContaining({ is_read: false }) }));
    expect(result.kind).toBe('choose');
    expect(result.request).toMatchObject({ purpose: 'mark_notification_read', selected_field: 'selected_notification_id', status: 'listing' });
    expect(result.request.candidates.map((c) => c.selection)).toEqual([id(1), id(2)]);
    expect(accepted('selected_notification_id', result.request.candidates[0].selection)).toBe(true);
  });

  it('binds the notification directly when it is the only unread one, without a picker', async () => {
    executeReadTool.mockResolvedValue({ notifications: [notifications[0]], pagination: { next_page: null } });
    const result = await resolveTarget({ context: actor, purpose: 'mark_notification_read' });
    expect(result).toMatchObject({ kind: 'bound', tool: 'mark_notification_read', selectionKey: 'selection', selection: { id: id(1) },
      label: { title: 'Rent due' } });
  });

  it('binds the one notification that matches what the user described', async () => {
    const result = await resolveTarget({ context: actor, purpose: 'mark_notification_read', query: 'rent' });
    expect(result).toMatchObject({ kind: 'bound', selection: { id: id(1) }, label: { title: 'Rent due' } });
  });

  it('shows a picker when the one unread notification is not the whole inbox page', async () => {
    executeReadTool.mockResolvedValue({ notifications: [notifications[0]], pagination: { next_page: 2 } });
    expect((await resolveTarget({ context: actor, purpose: 'mark_notification_read' })).kind).toBe('choose');
  });

  it('reports not_found when nothing matches', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'mark_notification_read', query: 'wedding' }))
      .toMatchObject({ kind: 'not_found' });
  });

  it('says there are more when the inbox has another page', async () => {
    executeReadTool.mockResolvedValue({ notifications, pagination: { next_page: 2 } });
    expect((await resolveTarget({ context: actor, purpose: 'mark_notification_read' })).request.has_more).toBe(true);
  });

  it('reports not_found when the selector refuses', async () => {
    spy('notification-proposal.service', 'selectNotification', async () => { throw new BusinessRuleError('gone'); });
    expect(await resolveTarget({ context: actor, purpose: 'mark_notification_read' })).toMatchObject({ kind: 'not_found', ineligible_matches: 2 });
  });
});

describe('revoke_invite', () => {
  beforeEach(() => {
    executeReadTool.mockResolvedValue({ invites: [{ id: id(5), created_by_name: 'Ada', created_at: '2026-12-01T10:00:00Z', expires_at: '2026-12-08T10:00:00Z' }],
      pagination: { next_page: null } });
    spy('invite-proposal.service', 'selectInviteRevocation', async ({ inviteId }) => ({ id: inviteId }));
  });

  it('is unavailable to a member and reads nothing', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'revoke_invite' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
    expect(executeReadTool).not.toHaveBeenCalled();
  });

  it('offers the available invites as a picker the client can send back', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'revoke_invite' });
    expect(executeReadTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'list_invites', args: expect.objectContaining({ status: 'available' }) }));
    expect(result.request).toMatchObject({ selected_field: 'selected_invite', status: 'listing',
      candidates: [{ selection: { invite_id: id(5) }, title: 'Invite link' }] });
    expect(result.request.candidates[0].subtitle).toContain('created 2026-12-01');
    expect(accepted('selected_invite', result.request.candidates[0].selection)).toBe(true);
  });

  it('reports not_found when there are no available invites', async () => {
    executeReadTool.mockResolvedValue({ invites: [], pagination: { next_page: null } });
    expect(await resolveTarget({ context: admin, purpose: 'revoke_invite' })).toMatchObject({ kind: 'not_found' });
  });
});

describe('delete_milestone', () => {
  const items = [
    { type: 'milestone', title: 'Family Reunion 2020', date: '2020-08-01', reference_id: id(7) },
    { type: 'container_completed', title: 'Family Reunion 2020 party', date: '2021-01-01', reference_id: id(8) },
    { type: 'milestone', title: 'Graduation', date: '2024-07-01', reference_id: id(9) },
  ];
  beforeEach(() => {
    executeReadTool.mockResolvedValue({ items, has_more: false });
    spy('milestone-deletion-proposal.service', 'selectMilestoneDeletion', async ({ milestoneId }) => ({ id: milestoneId }));
  });

  it('is unavailable to a member', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'delete_milestone', query: 'reunion' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
  });

  it('needs something to search for', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'delete_milestone' })).toEqual({ kind: 'needs_details' });
  });

  it('matches milestones only, never completed events, and never auto-binds', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'delete_milestone', query: 'reunion' });
    expect(result.kind).toBe('choose');
    expect(result.request.candidates).toEqual([expect.objectContaining({ selection: { milestone_id: id(7) }, title: 'Family Reunion 2020' })]);
    expect(accepted('selected_milestone_deletion', result.request.candidates[0].selection)).toBe(true);
  });

  it('reports not_found for an unknown title', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'delete_milestone', query: 'wedding' })).toMatchObject({ kind: 'not_found' });
  });
});

describe('create_invite', () => {
  beforeEach(() => spy('invite-creation-proposal.service', 'selectInviteCreation', async () => ({ ok: true })));

  it('is unavailable to a member', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'create_invite' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
  });

  it('offers one candidate, the empty selection, and never binds on its own', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'create_invite' });
    expect(result.kind).toBe('choose');
    expect(result.request).toMatchObject({ selected_field: 'selected_invite_creation', status: 'listing',
      candidates: [{ selection: {}, title: 'Create a new invite link' }] });
    expect(accepted('selected_invite_creation', result.request.candidates[0].selection)).toBe(true);
    expect(executeReadTool).not.toHaveBeenCalled();
  });

  it('reports not_found when invites cannot be created', async () => {
    spy('invite-creation-proposal.service', 'selectInviteCreation', async () => { throw new BusinessRuleError('Not allowed'); });
    expect(await resolveTarget({ context: admin, purpose: 'create_invite' })).toMatchObject({ kind: 'not_found' });
  });
});
