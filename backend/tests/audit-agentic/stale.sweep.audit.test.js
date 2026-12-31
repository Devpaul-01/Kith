// The record changes between "card shown" and "Approve". The card shows the old
// facts, so approval must refuse (or at the very least not overwrite the change).
const fs = require('fs');
const path = require('path');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { CASES } = require('./cases');
const { seedLedgerEntry } = require('../helpers/dbHelper');

const set = (table, id, values) => async (h) => {
  const { error } = await h.db.from(table).update(values).eq('id', id);
  if (error) throw new Error(`${table}: ${error.message}`);
};
const later = () => new Date(Date.now() + 1000).toISOString();

/** [tool, description of the outside change, mutate(w) -> async (h)] */
const CHANGES = [
  ['mark_notification_read', 'notification already read', (w) => set('notifications', w.notification.id, { is_read: true, read_at: later() })],
  ['update_my_profile', 'bio edited elsewhere', (w) => set('users', w.admin.member.user_id, { bio: 'Edited on another device', updated_at: later() })],
  ['delete_contact', 'contact value changed', (w) => set('user_contacts', w.contact.id, { value: 'changed@example.test' })],
  ['update_task', 'task reassigned away', (w) => set('container_tasks', w.myTask.id, { assigned_to: w.ada.member.id, updated_at: later() })],
  ['admin_confirm_task', 'task reopened', (w) => set('container_tasks', w.doneTask.id, { status: 'pending', completed_at: null, completed_by: null, updated_at: later() })],
  ['create_task', 'container archived', (w) => set('containers', w.wedding.id, { status: 'archived', updated_at: later() })],
  ['bulk_create_tasks', 'container completed', (w) => set('containers', w.wedding.id, { status: 'completed', completed_at: later(), updated_at: later() })],
  ['reassign_task', 'task reassigned by someone else', (w) => set('container_tasks', w.task.id, { assigned_to: w.me, updated_at: later() })],
  ['update_task_details', 'title edited', (w) => set('container_tasks', w.task.id, { title: 'Venue booked already', updated_at: later() })],
  ['override_task_status', 'task completed meanwhile', (w) => set('container_tasks', w.task.id, { status: 'completed', completed_at: later(), completed_by: w.ada.member.id, updated_at: later() })],
  ['delete_task', 'task completed meanwhile', (w) => set('container_tasks', w.task.id, { status: 'completed', completed_at: later(), completed_by: w.ada.member.id, updated_at: later() })],
  ['raise_dispute', 'entry disputed by someone else', (w) => set('ledger_entries', w.entryMineConfirmed.id, { status: 'disputed' })],
  ['add_dispute_note', 'dispute resolved', (w) => set('disputes', w.dispute.id, { status: 'resolved', resolution_note: 'closed', resolved_by: w.me, resolved_at: later() })],
  ['resolve_dispute', 'new evidence note added', (w) => set('disputes', w.dispute.id, { reason: 'Actually the amount is double counted' })],
  ['create_ledger_entry', 'container archived', (w) => set('containers', w.wedding.id, { status: 'archived', updated_at: later() })],
  ['confirm_ledger_entry', 'proof added to the entry', (w) => set('ledger_entries', w.entryPending.id, { status: 'proof_uploaded', proofs: [{ url: 'x/y.jpg', name: 'y.jpg', mime_type: 'image/jpeg', size: 1, uploaded_by: w.ada.member.id, uploaded_at: later() }] })],
  ['add_correction', 'entry disputed', (w) => set('ledger_entries', w.entryConfirmed.id, { status: 'disputed' })],
  ['delete_ledger_entry', 'entry confirmed by another admin', (w) => set('ledger_entries', w.entryMine.id, { status: 'confirmed', confirmed_at: later(), confirmed_by: w.me })],
  ['record_contribution_for_member', 'member removed', (w) => set('workspace_members', w.emeka.member.id, { is_active: false, deleted_at: later() })],
  ['confirm_pending_payments', 'another payment arrived after review', (w) => async (h) => {
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.wedding.id, contributor_id: w.emeka.member.id,
      recorded_by: w.emeka.member.id, original_amount: 9999, base_amount: 9999, note: 'arrived after review' });
  }],
  ['create_group', 'a chosen member removed', (w) => set('workspace_members', w.emeka.member.id, { is_active: false, deleted_at: later() })],
  ['update_group', 'description edited elsewhere', (w) => set('groups', w.group.id, { description: 'Edited by another admin', updated_at: later() })],
  ['add_group_members', 'group renamed', (w) => set('groups', w.group.id, { name: 'Renamed', updated_at: later() })],
  ['remove_group_member', 'group renamed', (w) => set('groups', w.group.id, { name: 'Renamed', updated_at: later() })],
  ['delete_group', 'a member joined the group', (w) => async (h) => { await h.db.from('group_members').insert({ group_id: w.group.id, workspace_member_id: w.tunde.member.id }); }],
  ['revoke_invite', 'invite already used', (w) => set('invite_links', w.invite.id, { used_at: later(), used_by_user_id: w.ada.member.user_id })],
  ['update_container', 'renamed elsewhere', (w) => set('containers', w.wedding.id, { name: 'Renamed elsewhere', updated_at: later() })],
  ['archive_container', 'renamed elsewhere', (w) => set('containers', w.wedding.id, { name: 'Renamed elsewhere', updated_at: later() })],
  ['complete_container', 'another payment arrived after review', (w) => async (h) => {
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.wedding.id, contributor_id: w.emeka.member.id,
      recorded_by: w.emeka.member.id, original_amount: 9999, base_amount: 9999, note: 'arrived after review' });
  }],
  ['delete_container', 'money recorded in it after review', (w) => async (h) => {
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.emptyContainer.id, contributor_id: w.emeka.member.id,
      recorded_by: w.emeka.member.id, original_amount: 500, base_amount: 500, status: 'confirmed', confirmed_at: later(), confirmed_by: w.me, note: 'arrived after review' });
  }],
  ['create_public_link', 'a link was created meanwhile', (w) => set('containers', w.wedding.id, { public_token: `other-${w.wedding.id}`, updated_at: later() })],
  ['convert_to_recurring', 'event renamed', (w) => set('containers', w.wedding.id, { name: 'Renamed elsewhere', updated_at: later() })],
  ['update_member', 'member edited elsewhere', (w) => set('workspace_members', w.tunde.member.id, { relationship_to_head: 'Uncle', updated_at: later() })],
  ['delete_member', 'member made a payment after review', (w) => async (h) => {
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.wedding.id, contributor_id: w.tunde.member.id,
      recorded_by: w.tunde.member.id, original_amount: 700, base_amount: 700, note: 'arrived after review' });
  }],
  ['add_participants', 'member removed', (w) => set('workspace_members', w.tunde.member.id, { is_active: false, deleted_at: later() })],
  ['add_participants_batch', 'member removed', (w) => set('workspace_members', w.tunde.member.id, { is_active: false, deleted_at: later() })],
  ['add_participants_from_group', 'group membership grew', (w) => async (h) => { await h.db.from('group_members').insert({ group_id: w.group.id, workspace_member_id: w.emeka.member.id }); await h.db.from('group_members').insert({ group_id: w.group.id, workspace_member_id: w.me }); }],
  ['update_participant', 'notes edited elsewhere', (w) => set('container_participants', w.adaPart.id, { notes: 'Edited by another admin' })],
  ['set_target', 'another target set meanwhile', (w) => async (h) => {
    await h.db.from('contributor_targets').insert({ container_participant_id: w.adaPart.id, container_id: w.wedding.id,
      workspace_member_id: w.ada.member.id, target_amount: 999, target_currency: 'USD', is_current: true, set_by: w.me });
  }],
  ['override_cycle', 'cycle closed', (w) => set('container_cycles', w.cycle.id, { status: 'closed', closed_at: later() })],
  ['remove_participant', 'participant paid after review', (w) => async (h) => {
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.pool.id, cycle_id: w.cycle.id, contributor_id: w.emeka.member.id,
      recorded_by: w.emeka.member.id, original_amount: 400, base_amount: 400, note: 'arrived after review' });
  }],
  ['delete_milestone', 'milestone renamed', (w) => set('milestones', w.milestone.id, { title: 'Renamed elsewhere', updated_at: later() })],
  ['update_milestone', 'milestone renamed', (w) => set('milestones', w.milestone.id, { title: 'Renamed elsewhere', updated_at: later() })],
  ['restore_container', 'already restored', (w) => set('containers', w.wedding.id, { deleted_at: null, updated_at: later() })],
  ['remind_members', 'everyone has since paid', (w) => async (h) => {
    for (const id of [w.ada.member.id, w.emeka.member.id]) {
      await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: w.pool.id, cycle_id: w.cycle.id, contributor_id: id,
        recorded_by: id, original_amount: 40, base_amount: 40, status: 'confirmed', confirmed_at: later(), confirmed_by: w.me });
    }
  }],
];

describe('stale card sweep', () => {
  const h = auditHarness(getTestApp());
  const specs = new Map(CASES);
  const results = [];
  afterAll(() => {
    fs.writeFileSync(process.env.STALE_OUT || path.join(__dirname, '.stale.json'), JSON.stringify(results, null, 1));
  });

  it.each(CHANGES)('%s refuses approval after: %s', async (tool, change, mutate) => {
    const w = await h.world();
    const s = specs.get(tool)(w);
    if (s.before) await s.before(h);
    const res = await h.proposeWrite(w, { tool, ...s });
    const proposal = h.proposalOf(res);
    expect(proposal).toBeDefined();
    await mutate(w)(h);
    const done = await h.execute(w, proposal);
    const outcome = { tool, change, status: done.status, state: done.body?.data?.status ?? done.body?.error?.code,
      summary: proposal.summary };
    results.push(outcome);
    expect({ state: outcome.state }).not.toEqual({ state: 'executed' });
  });
});
