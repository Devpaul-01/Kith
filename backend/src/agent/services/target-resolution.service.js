const { ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { executeReadTool } = require('./tool-registry.service');
const { selectionRequestSchema, TARGET_PURPOSES, COMPOUND_PURPOSES, MEMBER_LIST_PURPOSES } = require('../validators/target-resolution.validator');

const CANDIDATE_LIMIT = 10;
const PICKER_MAX = 5;
const STRONG = Object.freeze(['exact', 'substring']);

const clip = (value, max) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const join = (...parts) => clip(parts.filter(Boolean).join(' · '), 300) || null;

function describeTask(task, names) {
  return { title: clip(task.title, 200) || 'Untitled task',
    subtitle: join(names.get(task.container_id), task.status, task.due_date && `due ${task.due_date}`) };
}
function describeEntry(entry, names) {
  return { title: clip(`${entry.contributor_name || 'Member'}: ${entry.original_amount} ${entry.original_currency}`, 200),
    subtitle: join(names.get(entry.container_id), entry.status, entry.note) };
}
function describeDispute(dispute) {
  return { title: clip(dispute.reason, 200) || 'Dispute', subtitle: join(dispute.status, dispute.raised_by_name && `raised by ${dispute.raised_by_name}`) };
}
function describeContainer(container) {
  return { title: clip(container.name, 200) || 'Untitled', subtitle: join(container.container_type, container.status) };
}
function describeMember(member) {
  return { title: clip(member.display_name, 200) || 'Unnamed member', subtitle: join(member.role, member.is_proxy ? 'proxy' : null) };
}
function describeAssignment({ primary: container, secondary: member }) {
  return { title: clip(container.name, 200) || 'Untitled', subtitle: join(member ? `Assign to ${member.display_name}` : 'Unassigned') };
}
function describeParticipant({ primary: container, secondary: member }) {
  return { title: clip(`Add ${member.display_name}`, 200), subtitle: join(`to ${container.name}`) };
}
function describeOnBehalf({ primary: container, secondary: member }) {
  return { title: clip(`Record for ${member.display_name}`, 200), subtitle: join(`in ${container.name}`) };
}
function describeReassignment({ primary: task, secondary: member }) {
  return { title: clip(task.title, 200) || 'Untitled task', subtitle: join(`Reassign to ${member.display_name}`, task.status) };
}
function describeGroup(group) {
  return { title: clip(group.name, 200) || 'Untitled group', subtitle: join(group.description) };
}
function describeNotification(notification) {
  return { title: clip(notification.title, 200) || 'Notification', subtitle: join(notification.body) };
}
function describeInvite(invite) {
  const day = (value) => (value ? String(value).slice(0, 10) : null);
  return { title: 'Invite link', subtitle: join(day(invite.created_at) && `created ${day(invite.created_at)}`,
    invite.created_by_name && `by ${invite.created_by_name}`, day(invite.expires_at) && `expires ${day(invite.expires_at)}`) };
}
function describeMilestone(milestone) {
  return { title: clip(milestone.title, 200) || 'Milestone', subtitle: join(milestone.date && String(milestone.date).slice(0, 10)) };
}
const nameList = (members) => members.map((member) => member.display_name).join(', ');
function describeMembership({ primary: container, secondary: member }) {
  return { title: clip(`${member.display_name} in ${container.name}`, 200), subtitle: null };
}
function describeCycle({ primary: cycle, secondary: member }) {
  const day = (value) => (value ? String(value).slice(0, 10) : null);
  return { title: clip(`Cycle ${cycle.cycle_number} of ${cycle.container_name}`, 200),
    subtitle: join(day(cycle.cycle_start) && `${day(cycle.cycle_start)} to ${day(cycle.cycle_end)}`, cycle.status, member && member.display_name) };
}
function describeProof(entry) {
  return { title: clip(`Proof ${entry.proof_index + 1}: ${entry.proof.name}`, 200),
    subtitle: join(entry.contributor_display_name, `${entry.original_amount} ${entry.original_currency}`, entry.status) };
}
function describeNewGroup({ members }) {
  return { title: clip(members.length ? `Create a group with ${nameList(members)}` : 'Create an empty group', 200), subtitle: null };
}
function describeGroupMembers({ primary: group, members }) {
  return { title: clip(`Add ${nameList(members)} to ${group.name}`, 200), subtitle: null };
}
function describeContact(contact) {
  return { title: clip(contact.label || contact.value, 200), subtitle: join(contact.type, contact.label && contact.value) };
}

// Contacts are the member's own and have no ranked search: match on label or value.
async function searchContacts({ context, query }) {
  const auth = require('../../services/auth.service');
  const contacts = await auth.getUserContacts({ userId: context.userId });
  const needle = query?.toLowerCase();
  const candidates = contacts.flatMap((contact) => {
    if (!needle) return [{ ...contact, match_type: null }];
    const fields = [contact.label, contact.value].filter(Boolean).map((value) => value.toLowerCase());
    if (fields.includes(needle)) return [{ ...contact, match_type: 'exact' }];
    return fields.some((value) => value.includes(needle)) ? [{ ...contact, match_type: 'substring' }] : [];
  }).sort((a, b) => Number(b.match_type === 'exact') - Number(a.match_type === 'exact'));
  return { candidates: candidates.slice(0, CANDIDATE_LIMIT), has_more: candidates.length > CANDIDATE_LIMIT, listing: !needle };
}

// Targets for the shared reviewed actions: the selection always carries its tool name.
function actionTargets(search) {
  const sources = require('./target-sources.service');
  const { selectAction } = require('./action-proposal.service');
  const { getDefinition } = require('./proposal-registry.service');
  const action = (name, config) => ({ tool: getDefinition(name), field: 'selected_action', key: 'actionSelection', ...config });
  const one = (name, ids, config) => action(name, { ...config,
    select: (context, record) => selectAction({ context, tool: name, ids: ids(record) }),
    payload: (record) => ({ tool: name, ...ids(record) }) });
  return {
    update_task_details: one('update_task_details', (task) => ({ container_id: task.container_id, task_id: task.id }),
      { autoBind: true, strong: ['exact'], search: search.tasks, describe: describeTask }),
    update_milestone: one('update_milestone', (milestone) => ({ milestone_id: milestone.id }),
      { autoBind: true, strong: ['exact'], search: sources.searchMilestones, describe: describeMilestone }),
    restore_container: one('restore_container', (c) => ({ container_id: c.id }),
      { autoBind: false, search: sources.searchDeletedContainers, describe: describeContainer }),
    create_public_link: one('create_public_link', (c) => ({ container_id: c.id }),
      { autoBind: false, search: search.containerSearch, describe: describeContainer }),
    remind_members: one('remind_members', (c) => ({ container_id: c.id }),
      { autoBind: true, strong: ['exact'], search: search.containerSearch, describe: describeContainer }),
    confirm_pending_payments: one('confirm_pending_payments', (c) => ({ container_id: c.id }),
      { autoBind: false, search: search.containerSearch, describe: describeContainer }),
    convert_to_recurring: one('convert_to_recurring', (c) => ({ container_id: c.id }),
      { autoBind: false, search: search.containerSearch, describe: describeContainer }),
    add_participants_from_group: action('add_participants_from_group', {
      autoBind: false, primary: search.containerSearch, primaryLabel: 'container', secondary: search.groupSearch, secondaryRequired: true,
      select: (context, container, group) => selectAction({ context, tool: 'add_participants_from_group',
        ids: { container_id: container.id, group_id: group.id } }),
      payload: (container, group) => ({ tool: 'add_participants_from_group', container_id: container.id, group_id: group.id }),
      describe: ({ primary, secondary }) => ({ title: clip(`Add ${secondary.name}`, 200), subtitle: join(`to ${primary.name}`) }) }),
    remove_group_member: action('remove_group_member', {
      autoBind: false, primary: search.groupSearch, primaryLabel: 'group', secondary: search.memberSearch, secondaryRequired: true,
      select: (context, group, member) => selectAction({ context, tool: 'remove_group_member',
        ids: { group_id: group.id, member_id: member.id } }),
      payload: (group, member) => ({ tool: 'remove_group_member', group_id: group.id, member_id: member.id }),
      describe: ({ primary, secondary }) => ({ title: clip(`Remove ${secondary.display_name}`, 200), subtitle: join(`from ${primary.name}`) }) }),
  };
}

function table() {
  const search = require('../../services/search.service');
  const { selectTask } = require('./task-proposal.service');
  const { selectTaskConfirmation } = require('./task-confirmation-proposal.service');
  const { selectContact } = require('./contact-proposal.service');
  const { selectLedgerContainer } = require('./ledger-proposal.service');
  const { selectTaskCreation } = require('./task-creation-proposal.service');
  const { selectTaskReassignment } = require('./task-reassign-proposal.service');
  const { selectParticipantAddition } = require('./participant-addition-proposal.service');
  const { selectLedgerEntry } = require('./ledger-confirmation-proposal.service');
  const { selectCorrection } = require('./ledger-correction-proposal.service');
  const { selectLedgerDeletion } = require('./ledger-deletion-proposal.service');
  const { selectDisputeContribution } = require('./dispute-raise-proposal.service');
  const { selectDisputeResolution } = require('./dispute-resolve-proposal.service');
  const { selectDisputeNote } = require('./dispute-note-proposal.service');
  const { selectContainerArchive } = require('./container-archive-proposal.service');
  const { selectContainerUpdate } = require('./container-update-proposal.service');
  const { selectMemberUpdate } = require('./member-update-proposal.service');
  const { selectContainerDeletion } = require('./container-deletion-proposal.service');
  const { selectContainerCompletion } = require('./container-completion-proposal.service');
  const { selectTaskDeletion } = require('./task-deletion-proposal.service');
  const { selectTaskStatusOverride } = require('./task-status-override-proposal.service');
  const { selectMemberDeletion } = require('./member-deletion-proposal.service');
  const { selectGroupDeletion } = require('./group-deletion-proposal.service');
  const { selectOnBehalf } = require('./ledger-on-behalf-proposal.service');
  const { selectTaskBulkCreation } = require('./task-bulk-creation-proposal.service');
  const groupProposals = require('./group-proposal.service');
  const { selectNotification } = require('./notification-proposal.service');
  const { selectInviteCreation } = require('./invite-creation-proposal.service');
  const { selectInviteRevocation } = require('./invite-proposal.service');
  const { selectMilestoneDeletion } = require('./milestone-deletion-proposal.service');
  const sources = require('./target-sources.service');
  const { selectParticipantBatch } = require('./participant-batch-proposal.service');
  const { selectParticipantUpdate } = require('./participant-update-proposal.service');
  const { selectTargetSet } = require('./participant-target-proposal.service');
  const { selectParticipantRemoval } = require('./participant-removal-proposal.service');
  const { selectCycleOverride } = require('./cycle-override-proposal.service');
  const { selectLedgerProof } = require('./ledger-proof-deletion-proposal.service');
  const { definitions } = require('./proposal-registry.service');
  const tool = (name) => definitions.find((definition) => definition.name === name);
  const caller = (context) => ({ workspaceId: context.workspace.id, callerId: context.member.id,
    isAdmin: context.member.role === 'admin', limit: CANDIDATE_LIMIT });
  const tasks = async ({ context, query }) => (query
    ? search.findTasks({ ...caller(context), query })
    : { candidates: await search.listOpenTasksForMember({ memberId: context.member.id, limit: CANDIDATE_LIMIT }), has_more: false, listing: true });
  const entries = ({ context, query }) => search.findLedgerEntries({ ...caller(context), query });
  const taskPayload = (task) => ({ container_id: task.container_id, task_id: task.id });
  const entryPayload = (entry) => ({ container_id: entry.container_id, entry_id: entry.id });
  const disputePayload = (dispute) => ({ dispute_id: dispute.id });

  // Containers are searched across the workspace; this search rejects the caller fields the others need.
  const containerSearch = ({ context, query }) => search.findContainers({ workspaceId: context.workspace.id, query, limit: CANDIDATE_LIMIT });
  const groupSearch = ({ context, query }) => search.findGroups({ workspaceId: context.workspace.id, query, limit: CANDIDATE_LIMIT });
  // The open and upcoming cycles of the matching recurring pools (a pause or override only applies to those).
  const cycleSearch = async ({ context, query }) => {
    const containers = await containerSearch({ context, query });
    const pools = containers.candidates.filter((container) => container.container_type === 'recurring').slice(0, 2);
    const lists = await Promise.all(pools.map(async (pool) => {
      const byStatus = await Promise.all(['open', 'upcoming'].map((status) => executeReadTool({
        name: 'list_cycles', args: { container_id: pool.id, status, per_page: 5 }, context })));
      return byStatus.flatMap(({ cycles }) => cycles).map((cycle) => ({ ...cycle, container_name: pool.name, match_type: pool.match_type }));
    }));
    return { candidates: lists.flat(), has_more: Boolean(containers.has_more), listing: false };
  };
  // One candidate per attached proof: the entry's own selection lists its proofs, so probe index 0 first.
  const proofSearch = async ({ context, query }) => {
    const found = await entries({ context, query });
    const shown = found.candidates.slice(0, COMPOUND_PARTS);
    const probes = await Promise.allSettled(shown.map((entry) => selectLedgerProof({
      context, containerId: entry.container_id, entryId: entry.id, proofIndex: 0 })));
    const candidates = [];
    for (const [index, probe] of probes.entries()) {
      if (probe.status === 'fulfilled') {
        probe.value.proofs.forEach((proof, proofIndex) => candidates.push({ ...shown[index], proof, proof_index: proofIndex,
          contributor_display_name: probe.value.contributor_display_name, original_amount: probe.value.original_amount,
          original_currency: probe.value.original_currency, status: probe.value.status }));
      } else if (!isIneligible(probe.reason)) throw probe.reason;
    }
    return { candidates, has_more: Boolean(found.has_more) || found.candidates.length > COMPOUND_PARTS, listing: false };
  };
  const participantPayload = (container, _member, result) => ({ container_id: container.id, participant_id: result.participantId });
  const participantOf = async (context, container, member, selectOne) => {
    const participantId = await sources.findParticipantId({ context, containerId: container.id, memberId: member.id });
    await selectOne({ context, containerId: container.id, participantId });
    return { participantId };
  };
  const memberSearch = ({ context, query }) => search.findMembers({ workspaceId: context.workspace.id, query, limit: CANDIDATE_LIMIT });

  // autoBind is true only for Tier 2/3 tools. Tier 4 always needs an explicit tap.
  // bindSingle (low-risk Tier 2 tools that touch no money and delete nothing) goes further: when
  // the search found exactly one record at all and it passed the selector, bind it even if the
  // match is only fuzzy or the user named nothing. The proposal card still names the target
  // before anything runs, so the user is never asked to pick from a list of one.
  return {
    reassign_task: { tool: tool('reassign_task'), field: 'selected_task_reassignment', key: 'taskReassignmentSelection', autoBind: true,
      primary: tasks, primaryLabel: 'task', secondary: memberSearch, secondaryRequired: true,
      select: (context, task, member) => selectTaskReassignment({ context, containerId: task.container_id, taskId: task.id, assigneeId: member.id }),
      payload: (task, member) => ({ container_id: task.container_id, task_id: task.id, assignee_id: member.id }), describe: describeReassignment },
    create_task: { tool: tool('create_task'), field: 'selected_task_creation', key: 'taskCreationSelection', autoBind: true,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: false,
      select: (context, container, member) => selectTaskCreation({ context, containerId: container.id, assigneeId: member?.id ?? null }),
      payload: (container, member) => ({ container_id: container.id, assignee_id: member?.id ?? null }), describe: describeAssignment },
    add_participants: { tool: tool('add_participants'), field: 'selected_participant_addition', key: 'participantAdditionSelection', autoBind: true,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: true,
      select: (context, container, member) => selectParticipantAddition({ context, containerId: container.id, memberId: member.id }),
      payload: (container, member) => ({ container_id: container.id, member_id: member.id }), describe: describeParticipant },
    update_task: { tool: tool('update_task'), field: 'selected_task', key: 'taskSelection', autoBind: true, bindSingle: true, list: true,
      search: tasks, select: (context, c) => selectTask({ context, containerId: c.container_id, taskId: c.id }),
      payload: taskPayload, describe: describeTask },
    admin_confirm_task: { tool: tool('admin_confirm_task'), field: 'selected_task_confirmation', key: 'taskConfirmationSelection', autoBind: true,
      search: tasks, select: (context, c) => selectTaskConfirmation({ context, containerId: c.container_id, taskId: c.id }),
      payload: taskPayload, describe: describeTask },
    delete_contact: { tool: tool('delete_contact'), field: 'selected_contact_id', key: 'contactSelection', autoBind: true, list: true,
      strong: ['exact'], search: searchContacts, select: (context, c) => selectContact({ context, contactId: c.id }),
      payload: (c) => c.id, describe: describeContact },
    add_dispute_note: { tool: tool('add_dispute_note'), field: 'selected_dispute_note', key: 'disputeNoteSelection', autoBind: true, bindSingle: true,
      search: ({ context, query }) => search.findDisputes({ ...caller(context), query }),
      select: (context, c) => selectDisputeNote({ context, disputeId: c.id }), payload: disputePayload, describe: describeDispute },
    resolve_dispute: { tool: tool('resolve_dispute'), field: 'selected_dispute_resolution', key: 'disputeResolutionSelection', autoBind: false,
      search: ({ context, query }) => search.findDisputes({ ...caller(context), query }),
      select: (context, c) => selectDisputeResolution({ context, disputeId: c.id }), payload: disputePayload, describe: describeDispute },
    raise_dispute: { tool: tool('raise_dispute'), field: 'selected_dispute_entry', key: 'disputeSelection', autoBind: false,
      search: entries, select: (context, c) => selectDisputeContribution({ context, containerId: c.container_id, entryId: c.id }),
      payload: entryPayload, describe: describeEntry },
    // A correction is a new money record, so only an exact explicit selection binds it.
    add_correction: { tool: tool('add_correction'), field: 'selected_ledger_correction', key: 'correctionSelection', autoBind: false,
      search: entries, select: (context, c) => selectCorrection({ context, containerId: c.container_id, entryId: c.id }),
      payload: entryPayload, describe: describeEntry },
    // Deletion is irreversible, so only an exact explicit selection binds it.
    delete_ledger_entry: { tool: tool('delete_ledger_entry'), field: 'selected_ledger_deletion', key: 'deletionSelection', autoBind: false,
      search: entries, select: (context, c) => selectLedgerDeletion({ context, containerId: c.container_id, entryId: c.id }),
      payload: entryPayload, describe: describeEntry },
    confirm_ledger_entry: { tool: tool('confirm_ledger_entry'), field: 'selected_ledger_entry', key: 'ledgerEntrySelection', autoBind: true,
      search: entries, select: (context, c) => selectLedgerEntry({ context, containerId: c.container_id, entryId: c.id }),
      payload: entryPayload, describe: describeEntry },
    // Archiving is hard to undo, so only an exact name binds automatically.
    archive_container: { tool: tool('archive_container'), field: 'selected_container_archive', key: 'containerArchiveSelection', autoBind: true,
      strong: ['exact'], search: containerSearch, select: (context, c) => selectContainerArchive({ context, containerId: c.id }),
      payload: (c) => ({ container_id: c.id }), describe: describeContainer },
    // Settings edits are reviewed on a card before approval, so a strong name match binds like other edit tools.
    update_container: { tool: tool('update_container'), field: 'selected_container_update', key: 'containerUpdateSelection', autoBind: true,
      strong: ['exact'], search: containerSearch, select: (context, c) => selectContainerUpdate({ context, containerId: c.id }),
      payload: (c) => ({ container_id: c.id }), describe: describeContainer },
    // Profile edits are reviewed on a card before approval; only an exact display-name match binds automatically.
    update_member: { tool: tool('update_member'), field: 'selected_member_update', key: 'memberUpdateSelection', autoBind: true,
      strong: ['exact'], search: memberSearch, select: (context, m) => selectMemberUpdate({ context, memberId: m.id }),
      payload: (m) => ({ member_id: m.id }), describe: describeMember },
    // Picker-only tools are never bound automatically: a match always becomes a picker and the user's tap is the selection.
    delete_container: { tool: tool('delete_container'), field: 'selected_container_deletion', key: 'containerDeletionSelection', autoBind: false,
      search: containerSearch, select: (context, c) => selectContainerDeletion({ context, containerId: c.id }),
      payload: (c) => ({ container_id: c.id }), describe: describeContainer },
    complete_container: { tool: tool('complete_container'), field: 'selected_container_completion', key: 'containerCompletionSelection', autoBind: false,
      search: containerSearch, select: (context, c) => selectContainerCompletion({ context, containerId: c.id }),
      payload: (c) => ({ container_id: c.id }), describe: describeContainer },
    delete_task: { tool: tool('delete_task'), field: 'selected_task_deletion', key: 'taskDeletionSelection', autoBind: false,
      search: tasks, select: (context, c) => selectTaskDeletion({ context, containerId: c.container_id, taskId: c.id }),
      payload: taskPayload, describe: describeTask },
    override_task_status: { tool: tool('override_task_status'), field: 'selected_task_status_override', key: 'taskStatusOverrideSelection', autoBind: false,
      search: tasks, select: (context, c) => selectTaskStatusOverride({ context, containerId: c.container_id, taskId: c.id }),
      payload: taskPayload, describe: describeTask },
    delete_member: { tool: tool('delete_member'), field: 'selected_member_deletion', key: 'memberDeletionSelection', autoBind: false,
      search: memberSearch, select: (context, m) => selectMemberDeletion({ context, memberId: m.id }),
      payload: (m) => ({ member_id: m.id }), describe: describeMember },
    delete_group: { tool: tool('delete_group'), field: 'selected_group_deletion', key: 'groupDeletionSelection', autoBind: false,
      search: groupSearch, select: (context, g) => selectGroupDeletion({ context, groupId: g.id }),
      payload: (g) => ({ group_id: g.id }), describe: describeGroup },
    record_contribution_for_member: { tool: tool('record_contribution_for_member'), field: 'selected_ledger_on_behalf', key: 'onBehalfSelection', autoBind: false,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: true,
      select: (context, container, member) => selectOnBehalf({ context, containerId: container.id, contributorId: member.id }),
      payload: (container, member) => ({ container_id: container.id, contributor_id: member.id }), describe: describeOnBehalf },
    bulk_create_tasks: { tool: tool('bulk_create_tasks'), field: 'selected_task_bulk_creation', key: 'taskBulkCreationSelection', autoBind: false,
      search: containerSearch, select: (context, c) => selectTaskBulkCreation({ context, containerId: c.id, assigneeIds: [] }),
      payload: (c) => ({ container_id: c.id }), describe: describeContainer },
    update_group: { tool: tool('update_group'), field: 'selected_group', key: 'groupSelections', autoBind: false,
      search: groupSearch, select: (context, g) => groupProposals.selectGroup({ context, groupId: g.id }),
      payload: (g) => ({ group_id: g.id }), describe: describeGroup },
    ...actionTargets({ containerSearch, tasks, groupSearch, memberSearch }),
    mark_notification_read: { tool: tool('mark_notification_read'), field: 'selected_notification_id', key: 'selection', autoBind: true, bindSingle: true, list: true,
      search: sources.searchNotifications, select: (context, n) => selectNotification({ context, notificationId: n.id }),
      payload: (n) => n.id, describe: describeNotification },
    revoke_invite: { tool: tool('revoke_invite'), field: 'selected_invite', key: 'inviteSelection', autoBind: false, list: true,
      search: sources.searchInvites, select: (context, i) => selectInviteRevocation({ context, inviteId: i.id }),
      payload: (i) => ({ invite_id: i.id }), describe: describeInvite },
    delete_milestone: { tool: tool('delete_milestone'), field: 'selected_milestone_deletion', key: 'milestoneDeletionSelection', autoBind: false,
      search: sources.searchMilestones, select: (context, m) => selectMilestoneDeletion({ context, milestoneId: m.id }),
      payload: (m) => ({ milestone_id: m.id }), describe: describeMilestone },
    // Nothing to search for: the one candidate is the action itself, so the user's tap is still the selection.
    create_invite: { tool: tool('create_invite'), field: 'selected_invite_creation', key: 'inviteCreationSelection', autoBind: false, list: true,
      search: async () => ({ candidates: [{ match_type: null }], has_more: false, listing: true }),
      select: (context) => selectInviteCreation({ context, target: {} }),
      payload: () => ({}), describe: () => ({ title: 'Create a new invite link', subtitle: null }) },
    // A member's participation in a container: the participant record is found from the container and the member.
    update_participant: { tool: tool('update_participant'), field: 'selected_participant_update', key: 'participantUpdateSelection', autoBind: false,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: true,
      select: (context, container, member) => participantOf(context, container, member, selectParticipantUpdate),
      payload: participantPayload, describe: describeMembership },
    set_target: { tool: tool('set_target'), field: 'selected_participant_target', key: 'participantTargetSelection', autoBind: false,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: true,
      select: (context, container, member) => participantOf(context, container, member, selectTargetSet),
      payload: participantPayload, describe: describeMembership },
    remove_participant: { tool: tool('remove_participant'), field: 'selected_participant_removal', key: 'participantRemovalSelection', autoBind: false,
      primary: containerSearch, primaryLabel: 'container', secondary: memberSearch, secondaryRequired: true,
      select: (context, container, member) => participantOf(context, container, member, selectParticipantRemoval),
      payload: participantPayload, describe: describeMembership },
    override_cycle: { tool: tool('override_cycle'), field: 'selected_cycle_override', key: 'cycleOverrideSelection', autoBind: false, parts: PICKER_MAX,
      primary: cycleSearch, primaryLabel: 'pool', secondary: memberSearch, secondaryRequired: false,
      select: async (context, cycle, member) => {
        const participantId = member ? await sources.findParticipantId({ context, containerId: cycle.container_id, memberId: member.id }) : null;
        await selectCycleOverride({ context, containerId: cycle.container_id, cycleId: cycle.id, ...(participantId ? { participantId } : {}) });
        return { participantId };
      },
      payload: (cycle, _member, result) => ({ container_id: cycle.container_id, cycle_id: cycle.id,
        ...(result.participantId ? { participant_id: result.participantId } : {}) }), describe: describeCycle },
    delete_proof: { tool: tool('delete_proof'), field: 'selected_ledger_proof', key: 'proofDeletionSelection', autoBind: false,
      search: proofSearch, select: (context, entry) => selectLedgerProof({ context, containerId: entry.container_id, entryId: entry.id, proofIndex: entry.proof_index }),
      payload: (entry) => ({ container_id: entry.container_id, entry_id: entry.id, proof_index: entry.proof_index }), describe: describeProof },
    // Member lists: member_query holds the names, separated by commas.
    create_group: { tool: tool('create_group'), field: 'selected_group_creation', key: 'groupSelections', autoBind: false,
      members: { required: false, max: 25 }, memberSearch,
      select: (context, _none, ids) => groupProposals.selectGroupCreation({ context, memberIds: ids }),
      payload: (_none, ids) => ({ member_ids: ids }), describe: describeNewGroup },
    add_group_members: { tool: tool('add_group_members'), field: 'selected_group_members', key: 'groupSelections', autoBind: false,
      members: { required: true, max: 25 }, memberSearch, primary: groupSearch, primaryLabel: 'group',
      select: (context, group, ids) => groupProposals.selectGroupMembers({ context, groupId: group.id, memberIds: ids }),
      payload: (group, ids) => ({ group_id: group.id, member_ids: ids }), describe: describeGroupMembers },
    add_participants_batch: { tool: tool('add_participants_batch'), field: 'selected_participant_additions', key: 'participantBatchSelection', autoBind: false,
      members: { required: true, max: 10 }, memberSearch, primary: containerSearch, primaryLabel: 'container',
      select: (context, container, ids) => selectParticipantBatch({ context, containerId: container.id, memberIds: ids }),
      payload: (container, ids) => ({ container_id: container.id, member_ids: ids }), describe: describeGroupMembers },
    create_ledger_entry: { tool: tool('create_ledger_entry'), field: 'selected_container_id', key: 'ledgerSelection', autoBind: true,
      search: containerSearch,
      select: (context, c) => selectLedgerContainer({ context, containerId: c.id }), payload: (c) => c.id, describe: describeContainer },
  };
}

// Best effort: names make same-titled records distinguishable in a picker.
async function containerNames(context, ids) {
  const containers = require('../../services/container.service');
  const names = new Map();
  await Promise.all([...new Set(ids.filter(Boolean))].map(async (id) => {
    try {
      const { container } = await containers.getContainer({ workspaceId: context.workspace.id, containerId: id,
        callerMemberId: context.member.id, metadataOnly: true });
      names.set(id, container?.name ?? null);
    } catch { names.set(id, null); }
  }));
  return names;
}


const COMPOUND_PARTS = 3;

/**
 * Container plus member. Every container-and-member pair is validated by the same
 * composed selector a client selection uses, so the pair as a whole is eligible.
 */
async function resolveCompound({ context, purpose, config, query, memberQuery }) {
  if (!query || (config.secondaryRequired && !memberQuery)) return { kind: 'needs_details' };
  const [containers, members] = await Promise.all([
    config.primary({ context, query }),
    memberQuery ? config.secondary({ context, query: memberQuery }) : { candidates: [null], has_more: false },
  ]);
  const parts = config.parts ?? COMPOUND_PARTS;
  const primaries = containers.candidates.slice(0, parts);
  const secondaries = members.candidates.slice(0, COMPOUND_PARTS);
  const pairs = primaries.flatMap((primary, primaryIndex) => secondaries.map((secondary, secondaryIndex) => ({
    primary, secondary, primaryIndex, secondaryIndex })));
  const outcomes = await Promise.allSettled(pairs.map(({ primary, secondary }) => config.select(context, primary, secondary)));
  const eligible = [];
  let ineligible = 0;
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === 'fulfilled') eligible.push({ ...pairs[index], selection: outcome.value });
    else if (isIneligible(outcome.reason)) ineligible += 1;
    else throw outcome.reason;
  }
  if (eligible.length === 0) {
    return { kind: 'not_found', ineligible_matches: ineligible,
      ...(containers.candidates.length === 0 ? { missing: config.primaryLabel } : secondaries.length === 0 ? { missing: 'member' } : {}) };
  }
  const [top] = eligible;
  const strong = (candidate) => candidate === null || STRONG.includes(candidate.match_type);
  const truncated = containers.candidates.length > parts || members.candidates.length > COMPOUND_PARTS;
  if (config.autoBind && eligible.length === 1 && top.primaryIndex === 0 && top.secondaryIndex === 0
      && !containers.has_more && !members.has_more && !truncated && strong(top.primary) && strong(top.secondary)) {
    return { kind: 'bound', purpose, tool: config.tool.name, selectionKey: config.key, selection: top.selection,
      label: config.describe(top) };
  }
  const shown = eligible.slice(0, PICKER_MAX);
  const request = selectionRequestSchema.parse({
    purpose, selected_field: config.field, query, status: shown.length === 1 ? 'single_match' : 'ambiguous',
    candidates: shown.map((pair) => ({ selection: config.payload(pair.primary, pair.secondary, pair.selection), ...config.describe(pair) })),
    has_more: Boolean(containers.has_more || members.has_more) || truncated || eligible.length > PICKER_MAX,
  });
  return { kind: 'choose', request };
}

const isIneligible = (err) => Number.isInteger(err?.statusCode) && err.statusCode < 500;

/**
 * Turn the user's description into a server-validated target. The model never
 * supplies an ID; every candidate passes the same selector a client selection
 * would. Results:
 *  - bound:         one clear, eligible, top-ranked match on a Tier 2/3 tool
 *  - choose:        a picker the client renders (the user's tap is the selection)
 *  - needs_details: nothing to search or list yet
 *  - not_found:     nothing the user may act on matched
 *  - unavailable:   the user's role cannot use the tool
 */
const NAME_SPLIT = /\s*(?:,|;|&|\band\b)\s*/i;
function parseNames(text) {
  const seen = new Set();
  const names = [];
  for (const raw of String(text ?? '').split(NAME_SPLIT)) {
    const name = raw.trim();
    if (name.length >= 2 && !seen.has(name.toLowerCase())) { seen.add(name.toLowerCase()); names.push(name); }
  }
  return names;
}

/** One member per name: an exact match, or the only strong match. Anything else is a question for the user. */
function pickMember(name, found) {
  const { candidates } = found;
  if (candidates.length === 0) return { problem: { kind: 'not_found', ineligible_matches: 0, missing: 'member', name } };
  const exact = candidates.filter((candidate) => candidate.match_type === 'exact');
  if (exact.length === 1) return { member: exact[0] };
  if (exact.length === 0 && candidates.length === 1 && STRONG.includes(candidates[0].match_type)) return { member: candidates[0] };
  return { problem: { kind: 'needs_details', ambiguous_member: name, options: candidates.slice(0, PICKER_MAX).map((candidate) => candidate.display_name) } };
}

async function resolveMemberList({ context, purpose, config, query, memberQuery }) {
  const { required, max } = config.members;
  if (config.primary && !query) return { kind: 'needs_details' };
  const names = parseNames(memberQuery);
  if (names.length === 0 && required) return { kind: 'needs_details' };
  if (names.length > max) return { kind: 'needs_details', max_members: max };
  const found = await Promise.all(names.map((name) => config.memberSearch({ context, query: name })));
  const members = [];
  for (const [index, result] of found.entries()) {
    const picked = pickMember(names[index], result);
    if (picked.problem) return picked.problem;
    if (!members.some((member) => member.id === picked.member.id)) members.push(picked.member);
  }
  const ids = members.map((member) => member.id);
  const primaries = config.primary ? await config.primary({ context, query }) : { candidates: [null], has_more: false };
  const parts = primaries.candidates.slice(0, COMPOUND_PARTS);
  const outcomes = await Promise.allSettled(parts.map((primary) => config.select(context, primary, ids)));
  const eligible = [];
  let ineligible = 0;
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === 'fulfilled') eligible.push({ primary: parts[index], members });
    else if (isIneligible(outcome.reason)) ineligible += 1;
    else throw outcome.reason;
  }
  if (eligible.length === 0) {
    return { kind: 'not_found', ineligible_matches: ineligible, ...(primaries.candidates.length === 0 ? { missing: config.primaryLabel } : {}) };
  }
  const shown = eligible.slice(0, PICKER_MAX);
  const request = selectionRequestSchema.parse({
    purpose, selected_field: config.field, query: clip(query ?? memberQuery, 200) || null,
    status: shown.length === 1 ? 'single_match' : 'ambiguous',
    candidates: shown.map((pair) => ({ selection: config.payload(pair.primary, ids), ...config.describe(pair) })),
    has_more: Boolean(primaries.has_more) || primaries.candidates.length > COMPOUND_PARTS || eligible.length > PICKER_MAX,
  });
  return { kind: 'choose', request };
}

async function resolveTarget({ context, purpose, query, memberQuery }) {
  assertAgentContext(context);
  const config = TARGET_PURPOSES.includes(purpose) ? table()[purpose] : undefined;
  if (!config?.tool) throw new ValidationError('Unsupported target purpose');
  if (config.tool.minRole === 'admin' && context.member.role !== 'admin') return { kind: 'unavailable', reason: 'admin_required' };
  if (COMPOUND_PURPOSES.includes(purpose)) return resolveCompound({ context, purpose, config, query, memberQuery });
  if (MEMBER_LIST_PURPOSES.includes(purpose)) return resolveMemberList({ context, purpose, config, query, memberQuery });
  if (memberQuery) throw new ValidationError('member_query only applies to purposes that name members');
  if (!query && !config.list) return { kind: 'needs_details' };

  const found = await config.search({ context, query });
  const outcomes = await Promise.allSettled(found.candidates.map((candidate) => config.select(context, candidate)));
  const eligible = [];
  let ineligible = 0;
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === 'fulfilled') eligible.push({ index, candidate: found.candidates[index], selection: outcome.value });
    else if (isIneligible(outcome.reason)) ineligible += 1;
    else throw outcome.reason;
  }
  if (eligible.length === 0) return { kind: 'not_found', ineligible_matches: ineligible };

  const [top] = eligible;
  const strong = config.strong || STRONG;
  const onlyRecord = config.bindSingle && found.candidates.length === 1 && !found.has_more;
  if (config.autoBind && eligible.length === 1 && top.index === 0 && !found.has_more
      && ((query && strong.includes(top.candidate.match_type)) || onlyRecord)) {
    return { kind: 'bound', purpose, tool: config.tool.name, selectionKey: config.key, selection: top.selection,
      label: config.describe(top.candidate, await containerNames(context, [top.candidate.container_id])) };
  }
  const shown = eligible.slice(0, PICKER_MAX);
  const names = await containerNames(context, shown.map(({ candidate }) => candidate.container_id));
  const request = selectionRequestSchema.parse({
    purpose, selected_field: config.field, query: query ?? null,
    status: found.listing ? 'listing' : shown.length === 1 ? 'single_match' : 'ambiguous',
    candidates: shown.map(({ candidate }) => ({ selection: config.payload(candidate), ...config.describe(candidate, names) })),
    has_more: Boolean(found.has_more) || eligible.length > PICKER_MAX,
  });
  return { kind: 'choose', request };
}

module.exports = { resolveTarget, CANDIDATE_LIMIT, PICKER_MAX };
