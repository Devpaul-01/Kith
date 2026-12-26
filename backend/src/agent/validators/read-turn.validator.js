const { z } = require('zod');
const { tokenUsageSchema } = require('./provider-metadata.validator');
const { actionTargetSchema } = require('./action.validator');
const { taskTargetSchema, ledgerConfirmationTargetSchema, participantAdditionTargetSchema, participantBatchTargetSchema, participantUpdateTargetSchema, targetSetSelectionSchema, cycleOverrideSelectionSchema, taskStatusOverrideSelectionSchema, containerCompletionTargetSchema, containerDeletionTargetSchema, participantRemovalTargetSchema, memberDeletionTargetSchema, taskDeletionTargetSchema, milestoneDeletionTargetSchema, taskCreationTargetSchema, raiseDisputeTargetSchema, resolveDisputeTargetSchema, disputeNoteTargetSchema, containerArchiveTargetSchema, containerUpdateTargetSchema, memberUpdateTargetSchema, taskReassignTargetSchema, taskBulkTargetSchema, correctionTargetSchema, deletionTargetSchema, proofDeletionTargetSchema, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema, inviteTargetSchema, onBehalfTargetSchema, inviteCreationTargetSchema } = require('./proposal.validator');

const READ_TURN_LIMITS = Object.freeze({
  modelCalls: 8,
  toolCalls: 16, // Includes the initial get_my_context read.
  messageChars: 8000,
  replyChars: 16000,
  argumentChars: 8000,
  toolResultBytes: 64 * 1024,
  conversationBytes: 192 * 1024,
  // Provider message cap. Older whole turns are evicted before it is reached.
  providerMessages: 160,
});

// Client text and structured IDs are untrusted. Auth identity and provider
// configuration are server-owned, and no client field supplies action selection
// except the explicit selected_* targets validated below.
const readTurnInputSchema = z.object({
  message: z.string().max(READ_TURN_LIMITS.messageChars).trim().min(1),
}).strict();

// Omit for a stateless turn; null starts a conversation; a UUID resumes it.
// The client never supplies the stored messages or the conversation's owner.
const chatInputSchema = readTurnInputSchema.extend({
  conversation_id: z.string().uuid().transform((id) => id.toLowerCase()).nullable().optional(),
  // Client-generated per send attempt. A retry with the same value replays the
  // saved reply instead of running (and charging) the turn twice.
  client_turn_id: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
  selected_notification_id: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
  selected_contact_id: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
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
  selected_container_id: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
  selected_cycle_id: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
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
}).refine((input) => input.client_turn_id === undefined || input.conversation_id !== undefined, {
  message: 'client_turn_id requires conversation_id (null starts a conversation)', path: ['client_turn_id'],
});

const providerToolCallSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/),
  arguments: z.string().max(READ_TURN_LIMITS.argumentChars),
}).strict();

// The provider adapter normalizes its response into this contract.
const readProviderReplySchema = z.object({
  text: z.string().max(READ_TURN_LIMITS.replyChars).nullable().default(null),
  toolCalls: z.array(providerToolCallSchema).max(READ_TURN_LIMITS.toolCalls).default([]),
  usage: tokenUsageSchema.nullable().optional(),
}).strict().refine((reply) => reply.toolCalls.length > 0 || Boolean(reply.text?.trim()), {
  message: 'A provider reply must contain text or tool calls',
});

module.exports = { READ_TURN_LIMITS, readTurnInputSchema, chatInputSchema, readProviderReplySchema, providerToolCallSchema };
