// Every `selected_*` target a client may send, with its schema. The chat input
// schema, the tool loop and the selection registry are all derived from this table.
const { z } = require('zod');
const { actionTargetSchema } = require('./action.validator');
const { taskTargetSchema, ledgerConfirmationTargetSchema, participantAdditionTargetSchema, participantBatchTargetSchema, participantUpdateTargetSchema, targetSetSelectionSchema, cycleOverrideSelectionSchema, taskStatusOverrideSelectionSchema, containerCompletionTargetSchema, containerDeletionTargetSchema, participantRemovalTargetSchema, memberDeletionTargetSchema, taskDeletionTargetSchema, milestoneDeletionTargetSchema, taskCreationTargetSchema, raiseDisputeTargetSchema, resolveDisputeTargetSchema, disputeNoteTargetSchema, containerArchiveTargetSchema, containerUpdateTargetSchema, memberUpdateTargetSchema, taskReassignTargetSchema, taskBulkTargetSchema, correctionTargetSchema, deletionTargetSchema, proofDeletionTargetSchema, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema, inviteTargetSchema, onBehalfTargetSchema, inviteCreationTargetSchema } = require('./proposal.validator');

const id = z.string().uuid().transform((value) => value.toLowerCase());

const SELECTION_SCHEMAS = Object.freeze({
  selected_notification_id: id.optional(),
  selected_contact_id: id.optional(),
  selected_task: taskTargetSchema.optional(),
  selected_task_confirmation: taskTargetSchema.optional(),
  selected_task_creation: taskCreationTargetSchema.optional(),
  selected_participant_addition: participantAdditionTargetSchema.optional(),
  selected_participant_additions: participantBatchTargetSchema.optional(),
  selected_participant_update: participantUpdateTargetSchema.optional(),
  selected_participant_target: targetSetSelectionSchema.optional(),
  selected_cycle_override: cycleOverrideSelectionSchema.optional(),
  selected_task_status_override: taskStatusOverrideSelectionSchema.optional(),
  selected_action: actionTargetSchema.optional(),
  selected_container_completion: containerCompletionTargetSchema.optional(),
  selected_container_deletion: containerDeletionTargetSchema.optional(),
  selected_participant_removal: participantRemovalTargetSchema.optional(),
  selected_member_deletion: memberDeletionTargetSchema.optional(),
  selected_task_deletion: taskDeletionTargetSchema.optional(),
  selected_milestone_deletion: milestoneDeletionTargetSchema.optional(),
  selected_container_id: id.optional(),
  selected_cycle_id: id.optional(),
  selected_ledger_entry: ledgerConfirmationTargetSchema.optional(),
  selected_dispute_entry: raiseDisputeTargetSchema.optional(),
  selected_dispute_resolution: resolveDisputeTargetSchema.optional(),
  selected_ledger_correction: correctionTargetSchema.optional(),
  selected_ledger_deletion: deletionTargetSchema.optional(),
  selected_ledger_proof: proofDeletionTargetSchema.optional(),
  selected_group_creation: groupCreationTargetSchema.optional(),
  selected_group: groupTargetSchema.optional(),
  selected_group_members: groupMembersTargetSchema.optional(),
  selected_group_deletion: groupTargetSchema.optional(),
  selected_invite: inviteTargetSchema.optional(),
  selected_invite_creation: inviteCreationTargetSchema.optional(),
  selected_ledger_on_behalf: onBehalfTargetSchema.optional(),
  selected_dispute_note: disputeNoteTargetSchema.optional(),
  selected_container_archive: containerArchiveTargetSchema.optional(),
  selected_container_update: containerUpdateTargetSchema.optional(),
  selected_member_update: memberUpdateTargetSchema.optional(),
  selected_task_reassignment: taskReassignTargetSchema.optional(),
  selected_task_bulk_creation: taskBulkTargetSchema.optional(),
});

module.exports = { SELECTION_SCHEMAS };
