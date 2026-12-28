// P-01 against the real schema: the unit tests mock the database, so only this
// catches a wrong column, status or join.
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { seedContainerWithParticipants, seedLedgerEntry } = require('../../helpers/dbHelper');
const { getAttentionItems } = require('../../../src/agent/services/attention-tools.service');

describe('what needs my attention', () => {
  const h = agentHarness(getTestApp());
  const { supabaseAdmin } = h;
  const insert = async (table, row) => {
    const { data, error } = await supabaseAdmin.from(table).insert(row).select().single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data;
  };
  const contextOf = (tenant, role = 'admin') => ({
    userId: tenant.admin.member.user_id, requestId: 'r',
    member: { id: tenant.admin.member.id, workspaceId: tenant.workspace.id, role, isActive: true },
    workspace: { id: tenant.workspace.id, name: tenant.workspace.name, baseCurrency: tenant.workspace.base_currency },
  });

  async function setup() {
    const tenant = await h.seedTenant();
    const member = await tenant.addMember({ display_name: 'Ada' });
    const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: tenant.workspace.id,
      createdBy: tenant.admin.member.id, containerOverrides: { name: 'Wedding', enable_money: true, enable_tasks: true },
      participants: [{ workspace_member_id: member.member.id, money_enabled: true, tasks_enabled: true }] });
    const entry = (status) => seedLedgerEntry(supabaseAdmin, { workspace_id: tenant.workspace.id,
      container_id: container.id, contributor_id: member.member.id, recorded_by: member.member.id,
      original_amount: 500, base_amount: 500, original_currency: tenant.workspace.base_currency, status });
    const task = (title, extra) => insert('container_tasks', { container_id: container.id, title,
      assigned_to: member.member.id, created_by: tenant.admin.member.id, ...extra });
    return { tenant, member, entry, task };
  }

  it('lists each kind of waiting item and nothing that is finished', async () => {
    const ctx = await setup();
    await ctx.entry('pending');
    await ctx.entry('confirmed');
    const disputed = await ctx.entry('disputed');
    await insert('disputes', { workspace_id: ctx.tenant.workspace.id, ledger_entry_id: disputed.id,
      raised_by: ctx.member.member.id, reason: 'Recorded twice' });
    const now = new Date().toISOString();
    await ctx.task('Book venue', { status: 'pending', due_date: '2020-01-01' });
    await ctx.task('Order chairs', { status: 'completed', completed_at: now });
    await ctx.task('Print cards', { status: 'completed', completed_at: now, admin_confirmed_at: now });
    await ctx.task('Old errand', { status: 'pending', due_date: '2020-01-01', deleted_at: now });

    const found = await getAttentionItems({ context: contextOf(ctx.tenant) });
    expect(found.payments_awaiting_confirmation).toMatchObject({ count: 1, items: [{ member: 'Ada', container: 'Wedding' }] });
    expect(found.open_disputes).toMatchObject({ count: 1, items: [{ raised_by: 'Ada', reason: 'Recorded twice' }] });
    expect(found.tasks_awaiting_confirmation.items.map((t) => t.title)).toEqual(['Order chairs']);
    expect(found.overdue_tasks.items.map((t) => t.title)).toEqual(['Book venue']);
  });

  it('is empty for a new workspace and refused to a member', async () => {
    const tenant = await h.seedTenant();
    const found = await getAttentionItems({ context: contextOf(tenant) });
    expect(found.payments_awaiting_confirmation).toEqual({ count: 0, items: [] });
    expect(found.open_disputes).toEqual({ count: 0, items: [] });
    await expect(getAttentionItems({ context: contextOf(tenant, 'member') })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
