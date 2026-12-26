// The reviewed admin actions against real services: nothing changes until the
// card is approved, and a record that changed after review is left alone.
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { seedContainerWithParticipants } = require('../../helpers/dbHelper');
const { buildTask } = require('../../fixtures/factories/task.factory');
const { buildGroup, buildGroupMember } = require('../../fixtures/factories/group.factory');

describe('reviewed assistant actions', () => {
  const h = agentHarness(getTestApp());
  const { supabaseAdmin } = h;

  const insert = async (table, row) => {
    const { data, error } = await supabaseAdmin.from(table).insert(row).select().single();
    if (error) throw new Error(error.message);
    return data;
  };
  const row = async (table, id) => (await supabaseAdmin.from(table).select('*').eq('id', id).single()).data;
  const container = async (tenant, overrides = {}, participants = []) => (await seedContainerWithParticipants(supabaseAdmin, {
    workspaceId: tenant.workspace.id, createdBy: tenant.admin.member.id, containerOverrides: overrides, participants })).container;

  describe('update_task_details', () => {
    async function setup() {
      const tenant = await h.seedTenant();
      const event = await container(tenant, { name: 'Wedding', enable_tasks: true });
      const task = await insert('container_tasks', buildTask({ container_id: event.id, created_by: tenant.admin.member.id,
        title: 'Book venue', description: 'Call the hall', due_date: '2027-01-10' }));
      return { tenant, event, task };
    }
    const propose = (tenant, args, extra) => h.propose(tenant, { tool: 'update_task_details', target: { query: 'Book venue' }, args, ...extra });

    it('changes only the requested fields, and only after approval', async () => {
      const { tenant, task } = await setup();
      const res = await propose(tenant, { due_date: '2027-01-15' });
      expect(res.body.error).toBeUndefined();
      const { proposal } = res.body.data;
      expect(proposal).toMatchObject({ tool: 'update_task_details', tier: 3, parameters: { due_date: '2027-01-15' } });
      expect(proposal.before.view.due_date).toBe('2027-01-10');
      expect((await row('container_tasks', task.id)).due_date).toBe('2027-01-10');

      const approved = await h.decide(tenant, tenant.admin, proposal.id);
      expect(approved.body.data).toMatchObject({ status: 'executed', result: { action: 'update_task_details', target_id: task.id } });
      expect(await row('container_tasks', task.id)).toMatchObject({ due_date: '2027-01-15', title: 'Book venue', description: 'Call the hall' });
    });

    it('leaves a task alone when it changed after the card was made', async () => {
      const { tenant, task } = await setup();
      const res = await propose(tenant, { title: 'Book the hall' });
      await supabaseAdmin.from('container_tasks').update({ title: 'Changed elsewhere' }).eq('id', task.id);

      const approved = await h.decide(tenant, tenant.admin, res.body.data.proposal.id);
      expect(approved.status).toBe(409);
      expect(approved.body.error.code).toBe('AGENT_PROPOSAL_STALE');
      expect((await row('container_tasks', task.id)).title).toBe('Changed elsewhere');
    });

    it('does nothing when rejected', async () => {
      const { tenant, task } = await setup();
      const res = await propose(tenant, { description: null });
      await h.decide(tenant, tenant.admin, res.body.data.proposal.id, 'reject');
      expect((await row('container_tasks', task.id)).description).toBe('Call the hall');
    });

    it('is not available to a member, even with a forged selection', async () => {
      const { tenant, event, task } = await setup();
      const member = await tenant.addMember();
      h.queue(h.say('ok'));
      const res = await h.chat(tenant, member, 'Rename it', { selected_action: {
        tool: 'update_task_details', container_id: event.id, task_id: task.id } });
      expect(res.status).toBe(403);
    });

    it("cannot reach another workspace's task", async () => {
      const { event, task } = await setup();
      const other = await h.seedTenant();
      h.queue(h.say('ok'));
      const res = await h.chat(other, other.admin, 'Rename it', { selected_action: {
        tool: 'update_task_details', container_id: event.id, task_id: task.id } });
      expect(res.status).toBe(404);
    });
  });

  const expectExecuted = async (tenant, res) => {
    expect(res.body.error).toBeUndefined();
    expect(res.body.data.proposal).toBeDefined();
    const approved = await h.decide(tenant, tenant.admin, res.body.data.proposal.id);
    expect(approved.body.error).toBeUndefined();
    expect(approved.body.data.status).toBe('executed');
    return { proposal: res.body.data.proposal, approved };
  };
  const rowsWhere = async (table, column, value) => (await supabaseAdmin.from(table).select('*').eq(column, value)).data;

  describe('milestones', () => {
    it('creates a milestone only after approval, then edits it', async () => {
      const tenant = await h.seedTenant();
      const res = await h.propose(tenant, { tool: 'create_milestone', args: { title: 'Ada graduates', milestone_date: '2026-11-02' } });
      expect(await rowsWhere('milestones', 'workspace_id', tenant.workspace.id)).toHaveLength(0);
      await expectExecuted(tenant, res);
      const [made] = await rowsWhere('milestones', 'workspace_id', tenant.workspace.id);
      expect(made).toMatchObject({ title: 'Ada graduates', milestone_date: '2026-11-02', milestone_type: 'custom' });

      const edit = await h.propose(tenant, { tool: 'update_milestone', target: { query: 'Ada graduates' },
        args: { milestone_type: 'graduation' } });
      await expectExecuted(tenant, edit);
      expect((await row('milestones', made.id)).milestone_type).toBe('graduation');
    });
  });

  describe('restore_container', () => {
    it('offers only deleted containers and restores the tapped one', async () => {
      const tenant = await h.seedTenant();
      const gone = await container(tenant, { name: 'Reunion', deleted_at: new Date().toISOString() });
      h.queue(h.call('select_target', { purpose: 'restore_container', query: 'Reunion' }));
      const picker = await h.chat(tenant, tenant.admin, 'Bring back the reunion');
      const [candidate] = picker.body.data.selection_request.candidates;
      expect(candidate.selection).toEqual({ tool: 'restore_container', container_id: gone.id });

      h.queue(h.call('restore_container'), h.say('Done.'));
      const res = await h.chat(tenant, tenant.admin, 'That one.', { selected_action: candidate.selection });
      await expectExecuted(tenant, res);
      expect((await row('containers', gone.id)).deleted_at).toBeNull();
    });
  });

  describe('create_public_link', () => {
    it('returns the link once and keeps it out of the card and its status', async () => {
      const tenant = await h.seedTenant();
      const event = await container(tenant, { name: 'Gala' });
      const res = await h.chat(tenant, tenant.admin, 'x', (h.queue(h.call('create_public_link'), h.say('ok')),
        { selected_action: { tool: 'create_public_link', container_id: event.id } }));
      const { proposal, approved } = await expectExecuted(tenant, res);
      const { public_token: token } = await row('containers', event.id);
      expect(approved.body.data.one_time.public_url).toContain(token);
      const again = await h.decide(tenant, tenant.admin, proposal.id);
      expect(JSON.stringify(again.body)).not.toContain(token);
      const audit = await rowsWhere('audit_logs', 'workspace_id', tenant.workspace.id);
      expect(JSON.stringify([proposal, audit])).not.toContain(token);
    });
  });

  describe('add_participants_from_group', () => {
    it('adds the active members who are not already in, and shows the counts', async () => {
      const tenant = await h.seedTenant();
      const [ada, bayo, left] = [await tenant.addMember(), await tenant.addMember(), await tenant.addMember({ is_active: false })];
      const event = await container(tenant, { name: 'Retreat' }, [{ workspace_member_id: ada.member.id }]);
      const group = await insert('groups', buildGroup({ workspace_id: tenant.workspace.id, created_by: tenant.admin.member.id, name: 'Cousins' }));
      for (const person of [ada, bayo, left]) {
        await insert('group_members', buildGroupMember({ group_id: group.id, workspace_member_id: person.member.id }));
      }
      const res = await h.propose(tenant, { tool: 'add_participants_from_group', target: { query: 'Retreat', member_query: 'Cousins' } });
      // Compound targets always show a picker.
      const [candidate] = res.body.data.selection_request.candidates;
      h.queue(h.call('add_participants_from_group'), h.say('ok'));
      const card = await h.chat(tenant, tenant.admin, 'That one.', { selected_action: candidate.selection });
      expect(card.body.data.proposal.before.view).toMatchObject({ already_in: 1, inactive: 1 });
      expect(card.body.data.proposal.after).toEqual({ adding: 1 });
      await expectExecuted(tenant, card);
      const members = (await rowsWhere('container_participants', 'container_id', event.id)).map((p) => p.workspace_member_id);
      expect(members.sort()).toEqual([ada.member.id, bayo.member.id].sort());
    });
  });

  describe('remove_group_member', () => {
    it('removes one person from one group', async () => {
      const tenant = await h.seedTenant();
      const person = await tenant.addMember();
      const group = await insert('groups', buildGroup({ workspace_id: tenant.workspace.id, created_by: tenant.admin.member.id }));
      await insert('group_members', buildGroupMember({ group_id: group.id, workspace_member_id: person.member.id }));
      h.queue(h.call('remove_group_member'), h.say('ok'));
      const res = await h.chat(tenant, tenant.admin, 'x', { selected_action: {
        tool: 'remove_group_member', group_id: group.id, member_id: person.member.id } });
      await expectExecuted(tenant, res);
      expect(await rowsWhere('group_members', 'group_id', group.id)).toHaveLength(0);
    });
  });

});

