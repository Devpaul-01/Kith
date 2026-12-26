// Finding a record by name must work against the real search functions: unit
// tests replace them, so a wrong argument shape only shows here.
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { seedContainerWithParticipants } = require('../../helpers/dbHelper');

describe('assistant target search against the real database', () => {
  const h = agentHarness(getTestApp());

  it.each(['delete_container', 'archive_container', 'update_container', 'bulk_create_tasks'])(
    'finds a container by name for %s', async (purpose) => {
      const tenant = await h.seedTenant();
      await seedContainerWithParticipants(h.supabaseAdmin, { workspaceId: tenant.workspace.id,
        createdBy: tenant.admin.member.id, containerOverrides: { name: 'Retreat', enable_tasks: true } });
      h.queue(h.call('select_target', { purpose, query: 'Retreat' }), h.call(purpose, {}), h.say('ok'));
      const res = await h.chat(tenant, tenant.admin, 'the retreat');
      expect(res.body.error?.details).toBeUndefined();
      // Either a picker, or a clear match that was bound and passed to the write tool.
      expect(res.body.error?.code).not.toBe('VALIDATION_FAILED');
    });

  it('finds a container by name to record a contribution', async () => {
    const tenant = await h.seedTenant();
    await seedContainerWithParticipants(h.supabaseAdmin, { workspaceId: tenant.workspace.id, createdBy: tenant.admin.member.id,
      containerOverrides: { name: 'Retreat' }, participants: [{ workspace_member_id: tenant.admin.member.id }] });
    h.queue(h.call('select_target', { purpose: 'create_ledger_entry', query: 'Retreat' }), h.say('ok'));
    const res = await h.chat(tenant, tenant.admin, 'I paid into the retreat');
    expect(res.status).toBe(200);
  });
});
