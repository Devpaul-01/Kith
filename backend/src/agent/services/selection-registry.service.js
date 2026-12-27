// One row per `selected_*` target: how it is read from the database, which tool it
// unlocks and where it lives for the rest of the turn. Adding a targeted tool
// means adding its schema in validators/selection-fields.js and one row here.
const { ValidationError } = require('../../utils/errors');
const { selectNotification, markNotificationReadDefinition } = require('./notification-proposal.service');
const { selectContact, deleteContactDefinition } = require('./contact-proposal.service');
const { selectTask, updateTaskDefinition } = require('./task-proposal.service');
const { selectTaskConfirmation, adminConfirmTaskDefinition } = require('./task-confirmation-proposal.service');
const { selectTaskCreation, createTaskDefinition } = require('./task-creation-proposal.service');
const { selectLedgerContainer, createLedgerEntryDefinition } = require('./ledger-proposal.service');
const { selectLedgerEntry, confirmLedgerEntryDefinition } = require('./ledger-confirmation-proposal.service');
const { selectCorrection, addCorrectionDefinition } = require('./ledger-correction-proposal.service');
const { selectLedgerDeletion, deleteLedgerEntryDefinition } = require('./ledger-deletion-proposal.service');
const { selectLedgerProof, deleteProofDefinition } = require('./ledger-proof-deletion-proposal.service');
const groupProposals = require('./group-proposal.service');
const { selectInviteRevocation, revokeInviteDefinition } = require('./invite-proposal.service');
const { selectGroupDeletion, deleteGroupDefinition } = require('./group-deletion-proposal.service');
const { selectOnBehalf, recordContributionForMemberDefinition } = require('./ledger-on-behalf-proposal.service');
const { selectInviteCreation, createInviteDefinition } = require('./invite-creation-proposal.service');
const { selectDisputeContribution, raiseDisputeDefinition } = require('./dispute-raise-proposal.service');
const { selectDisputeResolution, resolveDisputeDefinition } = require('./dispute-resolve-proposal.service');
const { selectDisputeNote, addDisputeNoteDefinition } = require('./dispute-note-proposal.service');
const { selectContainerArchive, archiveContainerDefinition } = require('./container-archive-proposal.service');
const { selectContainerUpdate, updateContainerDefinition } = require('./container-update-proposal.service');
const { selectMemberUpdate, updateMemberDefinition } = require('./member-update-proposal.service');
const { selectTaskReassignment, reassignTaskDefinition } = require('./task-reassign-proposal.service');
const { selectTaskBulkCreation, bulkCreateTasksDefinition } = require('./task-bulk-creation-proposal.service');
const { selectTaskStatusOverride, overrideTaskStatusDefinition } = require('./task-status-override-proposal.service');
const { selectContainerCompletion, completeContainerDefinition } = require('./container-completion-proposal.service');
const { selectContainerDeletion, deleteContainerDefinition } = require('./container-deletion-proposal.service');
const { selectParticipantRemoval, removeParticipantDefinition } = require('./participant-removal-proposal.service');
const { selectMemberDeletion, deleteMemberDefinition } = require('./member-deletion-proposal.service');
const { selectTaskDeletion, deleteTaskDefinition } = require('./task-deletion-proposal.service');
const { selectMilestoneDeletion, deleteMilestoneDefinition } = require('./milestone-deletion-proposal.service');
const { selectParticipantAddition, addParticipantsDefinition } = require('./participant-addition-proposal.service');
const { selectParticipantBatch, addParticipantsBatchDefinition } = require('./participant-batch-proposal.service');
const { selectParticipantUpdate, updateParticipantDefinition } = require('./participant-update-proposal.service');
const { selectTargetSet, setTargetDefinition } = require('./participant-target-proposal.service');
const { selectCycleOverride, overrideCycleDefinition } = require('./cycle-override-proposal.service');
const reviewedActions = require('./action-proposal.service');

const row = (field, key, definition, select, bootstrapKey = field) => Object.freeze({ field, key, definition, select, bootstrapKey });
// The three group tools keep their selections together, keyed by tool name.
const groupRow = (field, tool, select) => Object.freeze({
  field, group: tool, key: 'groupSelections', bootstrapKey: field,
  definition: groupProposals.definitions.find((definition) => definition.name === tool), select,
});

const containerOf = (context, value) => ({ context, containerId: value.container_id });
const entryOf = (context, value) => ({ ...containerOf(context, value), entryId: value.entry_id });
const taskOf = (context, value) => ({ ...containerOf(context, value), taskId: value.task_id });
const participantOf = (context, value) => ({ ...containerOf(context, value), participantId: value.participant_id });

// Row order is the order targets are read and tools are offered.
const SELECTIONS = Object.freeze([
  row('selected_notification_id', 'selection', markNotificationReadDefinition,
    (context, value) => selectNotification({ context, notificationId: value }), 'selected_notification'),
  row('selected_contact_id', 'contactSelection', deleteContactDefinition,
    (context, value) => selectContact({ context, contactId: value }), 'selected_contact'),
  row('selected_task', 'taskSelection', updateTaskDefinition, (context, value) => selectTask(taskOf(context, value))),
  row('selected_task_confirmation', 'taskConfirmationSelection', adminConfirmTaskDefinition,
    (context, value) => selectTaskConfirmation(taskOf(context, value))),
  row('selected_task_creation', 'taskCreationSelection', createTaskDefinition,
    (context, value) => selectTaskCreation({ ...containerOf(context, value), assigneeId: value.assignee_id })),
  row('selected_participant_addition', 'participantAdditionSelection', addParticipantsDefinition,
    (context, value) => selectParticipantAddition({ ...containerOf(context, value), memberId: value.member_id })),
  row('selected_participant_additions', 'participantBatchSelection', addParticipantsBatchDefinition,
    (context, value) => selectParticipantBatch({ ...containerOf(context, value), memberIds: value.member_ids })),
  row('selected_participant_update', 'participantUpdateSelection', updateParticipantDefinition,
    (context, value) => selectParticipantUpdate(participantOf(context, value))),
  row('selected_participant_target', 'targetSetSelection', setTargetDefinition,
    (context, value) => selectTargetSet(participantOf(context, value))),
  row('selected_cycle_override', 'cycleOverrideSelection', overrideCycleDefinition,
    (context, value) => selectCycleOverride({ ...participantOf(context, value), cycleId: value.cycle_id })),
  // The cycle of a recurring pool travels with its container.
  row('selected_container_id', 'ledgerSelection', createLedgerEntryDefinition,
    (context, value, input) => selectLedgerContainer({ context, containerId: value, cycleId: input.selected_cycle_id }),
    'selected_ledger_container'),
  row('selected_ledger_entry', 'ledgerEntrySelection', confirmLedgerEntryDefinition,
    (context, value) => selectLedgerEntry(entryOf(context, value))),
  row('selected_ledger_correction', 'correctionSelection', addCorrectionDefinition,
    (context, value) => selectCorrection(entryOf(context, value))),
  row('selected_ledger_deletion', 'deletionSelection', deleteLedgerEntryDefinition,
    (context, value) => selectLedgerDeletion(entryOf(context, value))),
  row('selected_ledger_proof', 'proofSelection', deleteProofDefinition,
    (context, value) => selectLedgerProof({ ...entryOf(context, value), proofIndex: value.proof_index })),
  row('selected_invite', 'inviteSelection', revokeInviteDefinition,
    (context, value) => selectInviteRevocation({ context, inviteId: value.invite_id })),
  row('selected_ledger_on_behalf', 'onBehalfSelection', recordContributionForMemberDefinition,
    (context, value) => selectOnBehalf({ ...containerOf(context, value), contributorId: value.contributor_id })),
  row('selected_invite_creation', 'inviteCreationSelection', createInviteDefinition,
    (context, value) => selectInviteCreation({ context, target: value })),
  row('selected_group_deletion', 'groupDeletionSelection', deleteGroupDefinition,
    (context, value) => selectGroupDeletion({ context, groupId: value.group_id })),
  groupRow('selected_group_creation', 'create_group',
    (context, value) => groupProposals.selectGroupCreation({ context, memberIds: value.member_ids })),
  groupRow('selected_group', 'update_group',
    (context, value) => groupProposals.selectGroup({ context, groupId: value.group_id })),
  groupRow('selected_group_members', 'add_group_members',
    (context, value) => groupProposals.selectGroupMembers({ context, groupId: value.group_id, memberIds: value.member_ids })),
  row('selected_dispute_entry', 'disputeSelection', raiseDisputeDefinition,
    (context, value) => selectDisputeContribution(entryOf(context, value))),
  row('selected_dispute_resolution', 'disputeResolutionSelection', resolveDisputeDefinition,
    (context, value) => selectDisputeResolution({ context, disputeId: value.dispute_id })),
  row('selected_dispute_note', 'disputeNoteSelection', addDisputeNoteDefinition,
    (context, value) => selectDisputeNote({ context, disputeId: value.dispute_id })),
  row('selected_container_archive', 'containerArchiveSelection', archiveContainerDefinition,
    (context, value) => selectContainerArchive(containerOf(context, value))),
  row('selected_container_update', 'containerUpdateSelection', updateContainerDefinition,
    (context, value) => selectContainerUpdate(containerOf(context, value))),
  row('selected_member_update', 'memberUpdateSelection', updateMemberDefinition,
    (context, value) => selectMemberUpdate({ context, memberId: value.member_id })),
  row('selected_task_reassignment', 'taskReassignmentSelection', reassignTaskDefinition,
    (context, value) => selectTaskReassignment({ ...taskOf(context, value), assigneeId: value.assignee_id })),
  row('selected_task_bulk_creation', 'taskBulkCreationSelection', bulkCreateTasksDefinition,
    (context, value) => selectTaskBulkCreation({ ...containerOf(context, value), assigneeIds: value.assignee_ids })),
  row('selected_task_status_override', 'taskStatusOverrideSelection', overrideTaskStatusDefinition,
    (context, value) => selectTaskStatusOverride(taskOf(context, value))),
  row('selected_container_completion', 'containerCompletionSelection', completeContainerDefinition,
    (context, value) => selectContainerCompletion(containerOf(context, value))),
  row('selected_container_deletion', 'containerDeletionSelection', deleteContainerDefinition,
    (context, value) => selectContainerDeletion(containerOf(context, value))),
  row('selected_participant_removal', 'participantRemovalSelection', removeParticipantDefinition,
    (context, value) => selectParticipantRemoval(participantOf(context, value))),
  row('selected_member_deletion', 'memberDeletionSelection', deleteMemberDefinition,
    (context, value) => selectMemberDeletion({ context, memberId: value.member_id })),
  row('selected_task_deletion', 'taskDeletionSelection', deleteTaskDefinition,
    (context, value) => selectTaskDeletion(taskOf(context, value))),
  row('selected_milestone_deletion', 'milestoneDeletionSelection', deleteMilestoneDefinition,
    (context, value) => selectMilestoneDeletion({ context, milestoneId: value.milestone_id })),
  // Reviewed admin actions name their tool inside the target.
  row('selected_action', 'actionSelection', null, (context, value) => {
    const { tool, ...ids } = value;
    return reviewedActions.selectAction({ context, tool, ids });
  }),
]);

/** Read every target the client sent. Returns the parts of proposal support they fill. */
async function loadSelections({ context, input }) {
  // A cycle is only meaningful together with its container selection.
  if (input.selected_cycle_id !== undefined && input.selected_container_id === undefined) {
    throw new ValidationError('A selected cycle requires a selected container');
  }
  const loaded = {};
  for (const selection of SELECTIONS) {
    if (input[selection.field] === undefined) continue;
    const value = await selection.select(context, input[selection.field], input);
    if (selection.group) loaded[selection.key] = { ...loaded[selection.key], [selection.group]: value };
    else loaded[selection.key] = value;
  }
  return loaded;
}

const readSelection = (support, selection) => (selection.group
  ? support?.[selection.key]?.[selection.group] : support?.[selection.key]);

/** The loaded targets as the model sees them in get_my_context. */
function selectionContext(support) {
  return Object.fromEntries(SELECTIONS.map((selection) => [selection.bootstrapKey, readSelection(support, selection)])
    .filter(([, value]) => value));
}

/** The loaded target a proposal tool acts on, or undefined. */
function selectionFor(support, tool) {
  const selection = SELECTIONS.find((candidate) => candidate.definition?.name === tool);
  return selection ? readSelection(support, selection) : undefined;
}

module.exports = { SELECTIONS, loadSelections, selectionContext, selectionFor, readSelection };
