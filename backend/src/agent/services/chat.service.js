const { assertAgentContext } = require('./context.service');
const { ValidationError } = require('../../utils/errors');
const { chatInputSchema } = require('../validators/read-turn.validator');
const { runReadTurn, runReadTurnWithHistory } = require('./read-loop.service');
const { runConversationTurn } = require('./conversation.service');
const { createAgentProvider } = require('../providers');
const { createAgentBudget } = require('./usage.service');
const {
  selectNotification, markNotificationReadDefinition, markAllNotificationsReadDefinition,
} = require('./notification-proposal.service');
const { updateMyProfileDefinition } = require('./profile-proposal.service');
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
const { createContainerDefinition } = require('./container-creation-proposal.service');
const { createMemberDefinition } = require('./member-creation-proposal.service');
const { selectParticipantAddition, addParticipantsDefinition } = require('./participant-addition-proposal.service');
const { selectParticipantBatch, addParticipantsBatchDefinition } = require('./participant-batch-proposal.service');
const { selectParticipantUpdate, updateParticipantDefinition } = require('./participant-update-proposal.service');
const { selectTargetSet, setTargetDefinition } = require('./participant-target-proposal.service');
const { selectCycleOverride, overrideCycleDefinition } = require('./cycle-override-proposal.service');
const { createProposal, getProposalReceipts } = require('./proposal.service');
const reviewedActions = require('./action-proposal.service');
const { byName: actionsByName } = require('../actions');
const { resolveTarget } = require('./target-resolution.service');
const { getDefinition } = require('./proposal-registry.service');
const { extractProposalReferences } = require('./proposal-history.service');

/** Compose the read loop with server-owned provider configuration per turn. */
async function runChatTurn({ data, context, onEvent, signal, actorCtx } = {}) {
  assertAgentContext(context);
  const input = chatInputSchema.safeParse(data);
  if (!input.success) throw new ValidationError('Invalid agent message', null, input.error.issues);
  // Freeze identity before awaiting Redis, not only when the model loop starts.
  const actorContext = Object.freeze({
    userId: context.userId, requestId: context.requestId,
    member: Object.freeze({ ...context.member }), workspace: Object.freeze({ ...context.workspace }),
  });
  // Initialize lazily: an unconfigured provider must not prevent API startup.
  const budget = createAgentBudget(actorContext);
  const provider = createAgentProvider({ budget });
  const turnData = { message: input.data.message };
  // Selection is explicit client input, validated through domain services. It
  // is scoped to this request and never restored from conversation history.
  async function buildProposalSupport() {
    const selection = input.data.selected_notification_id === undefined ? undefined
      : await selectNotification({ context: actorContext, notificationId: input.data.selected_notification_id });
    const contactSelection = input.data.selected_contact_id === undefined ? undefined
      : await selectContact({ context: actorContext, contactId: input.data.selected_contact_id });
    const taskSelection = input.data.selected_task === undefined ? undefined
      : await selectTask({ context: actorContext,
        containerId: input.data.selected_task.container_id, taskId: input.data.selected_task.task_id });
    const taskConfirmationSelection = input.data.selected_task_confirmation === undefined ? undefined
      : await selectTaskConfirmation({ context: actorContext,
        containerId: input.data.selected_task_confirmation.container_id, taskId: input.data.selected_task_confirmation.task_id });
    const taskCreationSelection = input.data.selected_task_creation === undefined ? undefined
      : await selectTaskCreation({ context: actorContext,
        containerId: input.data.selected_task_creation.container_id, assigneeId: input.data.selected_task_creation.assignee_id });
    const participantAdditionSelection = input.data.selected_participant_addition === undefined ? undefined
      : await selectParticipantAddition({ context: actorContext,
        containerId: input.data.selected_participant_addition.container_id, memberId: input.data.selected_participant_addition.member_id });
  const participantBatchSelection = input.data.selected_participant_additions === undefined ? undefined
    : await selectParticipantBatch({ context: actorContext,
      containerId: input.data.selected_participant_additions.container_id, memberIds: input.data.selected_participant_additions.member_ids });
  const participantUpdateSelection = input.data.selected_participant_update === undefined ? undefined
    : await selectParticipantUpdate({ context: actorContext,
      containerId: input.data.selected_participant_update.container_id, participantId: input.data.selected_participant_update.participant_id });
  const targetSetSelection = input.data.selected_participant_target === undefined ? undefined
    : await selectTargetSet({ context: actorContext,
      containerId: input.data.selected_participant_target.container_id, participantId: input.data.selected_participant_target.participant_id });
  const cycleOverrideSelection = input.data.selected_cycle_override === undefined ? undefined
    : await selectCycleOverride({ context: actorContext, containerId: input.data.selected_cycle_override.container_id,
      cycleId: input.data.selected_cycle_override.cycle_id, participantId: input.data.selected_cycle_override.participant_id });
  // A cycle is only meaningful together with its container selection.
  if (input.data.selected_cycle_id !== undefined && input.data.selected_container_id === undefined) {
    throw new ValidationError('A selected cycle requires a selected container');
  }
    const ledgerSelection = input.data.selected_container_id === undefined ? undefined
    : await selectLedgerContainer({ context: actorContext, containerId: input.data.selected_container_id,
      cycleId: input.data.selected_cycle_id });
    const ledgerEntrySelection = input.data.selected_ledger_entry === undefined ? undefined
      : await selectLedgerEntry({ context: actorContext,
        containerId: input.data.selected_ledger_entry.container_id, entryId: input.data.selected_ledger_entry.entry_id });
  const correctionSelection = input.data.selected_ledger_correction === undefined ? undefined
    : await selectCorrection({ context: actorContext,
      containerId: input.data.selected_ledger_correction.container_id, entryId: input.data.selected_ledger_correction.entry_id });
  const deletionSelection = input.data.selected_ledger_deletion === undefined ? undefined
    : await selectLedgerDeletion({ context: actorContext,
      containerId: input.data.selected_ledger_deletion.container_id, entryId: input.data.selected_ledger_deletion.entry_id });
  const proofSelection = input.data.selected_ledger_proof === undefined ? undefined
    : await selectLedgerProof({ context: actorContext,
      containerId: input.data.selected_ledger_proof.container_id, entryId: input.data.selected_ledger_proof.entry_id,
      proofIndex: input.data.selected_ledger_proof.proof_index });
  const groupSelections = {
    ...(input.data.selected_group_creation === undefined ? {} : { create_group: await groupProposals.selectGroupCreation({
      context: actorContext, memberIds: input.data.selected_group_creation.member_ids }) }),
    ...(input.data.selected_group === undefined ? {} : { update_group: await groupProposals.selectGroup({
      context: actorContext, groupId: input.data.selected_group.group_id }) }),
    ...(input.data.selected_group_members === undefined ? {} : { add_group_members: await groupProposals.selectGroupMembers({
      context: actorContext, groupId: input.data.selected_group_members.group_id,
      memberIds: input.data.selected_group_members.member_ids }) }),
  };
  const inviteSelection = input.data.selected_invite === undefined ? undefined
    : await selectInviteRevocation({ context: actorContext, inviteId: input.data.selected_invite.invite_id });
  const groupDeletionSelection = input.data.selected_group_deletion === undefined ? undefined
    : await selectGroupDeletion({ context: actorContext, groupId: input.data.selected_group_deletion.group_id });
  const onBehalfSelection = input.data.selected_ledger_on_behalf === undefined ? undefined
    : await selectOnBehalf({ context: actorContext, containerId: input.data.selected_ledger_on_behalf.container_id,
      contributorId: input.data.selected_ledger_on_behalf.contributor_id });
  const inviteCreationSelection = input.data.selected_invite_creation === undefined ? undefined
    : await selectInviteCreation({ context: actorContext, target: input.data.selected_invite_creation });
    const disputeSelection = input.data.selected_dispute_entry === undefined ? undefined
      : await selectDisputeContribution({ context: actorContext,
        containerId: input.data.selected_dispute_entry.container_id, entryId: input.data.selected_dispute_entry.entry_id });
    const disputeResolutionSelection = input.data.selected_dispute_resolution === undefined ? undefined
      : await selectDisputeResolution({ context: actorContext, disputeId: input.data.selected_dispute_resolution.dispute_id });
    const disputeNoteSelection = input.data.selected_dispute_note === undefined ? undefined
      : await selectDisputeNote({ context: actorContext, disputeId: input.data.selected_dispute_note.dispute_id });
    const containerArchiveSelection = input.data.selected_container_archive === undefined ? undefined
      : await selectContainerArchive({ context: actorContext, containerId: input.data.selected_container_archive.container_id });
  const memberUpdateSelection = input.data.selected_member_update === undefined ? undefined
    : await selectMemberUpdate({ context: actorContext, memberId: input.data.selected_member_update.member_id });
  const containerUpdateSelection = input.data.selected_container_update === undefined ? undefined
    : await selectContainerUpdate({ context: actorContext, containerId: input.data.selected_container_update.container_id });
    const taskReassignmentSelection = input.data.selected_task_reassignment === undefined ? undefined
      : await selectTaskReassignment({ context: actorContext, containerId: input.data.selected_task_reassignment.container_id,
        taskId: input.data.selected_task_reassignment.task_id, assigneeId: input.data.selected_task_reassignment.assignee_id });
  const taskBulkCreationSelection = input.data.selected_task_bulk_creation === undefined ? undefined
    : await selectTaskBulkCreation({ context: actorContext, containerId: input.data.selected_task_bulk_creation.container_id,
      assigneeIds: input.data.selected_task_bulk_creation.assignee_ids });
  const taskStatusOverrideSelection = input.data.selected_task_status_override === undefined ? undefined
    : await selectTaskStatusOverride({ context: actorContext, containerId: input.data.selected_task_status_override.container_id,
      taskId: input.data.selected_task_status_override.task_id });
  const containerCompletionSelection = input.data.selected_container_completion === undefined ? undefined
    : await selectContainerCompletion({ context: actorContext, containerId: input.data.selected_container_completion.container_id });
  const containerDeletionSelection = input.data.selected_container_deletion === undefined ? undefined
    : await selectContainerDeletion({ context: actorContext, containerId: input.data.selected_container_deletion.container_id });
  const participantRemovalSelection = input.data.selected_participant_removal === undefined ? undefined
    : await selectParticipantRemoval({ context: actorContext, containerId: input.data.selected_participant_removal.container_id,
      participantId: input.data.selected_participant_removal.participant_id });
  const memberDeletionSelection = input.data.selected_member_deletion === undefined ? undefined
    : await selectMemberDeletion({ context: actorContext, memberId: input.data.selected_member_deletion.member_id });
  const taskDeletionSelection = input.data.selected_task_deletion === undefined ? undefined
    : await selectTaskDeletion({ context: actorContext, containerId: input.data.selected_task_deletion.container_id,
      taskId: input.data.selected_task_deletion.task_id });
  const milestoneDeletionSelection = input.data.selected_milestone_deletion === undefined ? undefined
    : await selectMilestoneDeletion({ context: actorContext, milestoneId: input.data.selected_milestone_deletion.milestone_id });
    const { tool: actionTool, ...actionIds } = input.data.selected_action ?? {};
    const actionSelection = actionTool === undefined ? undefined
      : await reviewedActions.selectAction({ context: actorContext, tool: actionTool, ids: actionIds });
    return {
      definitions: Object.freeze([
        ...(selection ? [markNotificationReadDefinition] : []),
        markAllNotificationsReadDefinition,
        updateMyProfileDefinition,
        ...(contactSelection ? [deleteContactDefinition] : []),
        ...(taskSelection ? [updateTaskDefinition] : []),
        ...(taskConfirmationSelection ? [adminConfirmTaskDefinition] : []),
        ...(taskCreationSelection ? [createTaskDefinition] : []),
        ...(participantAdditionSelection ? [addParticipantsDefinition] : []),
      ...(participantBatchSelection ? [addParticipantsBatchDefinition] : []),
      ...(participantUpdateSelection ? [updateParticipantDefinition] : []),
      ...(targetSetSelection ? [setTargetDefinition] : []),
      ...(cycleOverrideSelection ? [overrideCycleDefinition] : []),
        ...(ledgerSelection ? [createLedgerEntryDefinition] : []),
        ...(ledgerEntrySelection ? [confirmLedgerEntryDefinition] : []),
      ...(correctionSelection ? [addCorrectionDefinition] : []),
      ...(deletionSelection ? [deleteLedgerEntryDefinition] : []),
      ...(proofSelection ? [deleteProofDefinition] : []),
      ...(inviteSelection ? [revokeInviteDefinition] : []),
      ...(onBehalfSelection ? [recordContributionForMemberDefinition] : []),
      ...(inviteCreationSelection ? [createInviteDefinition] : []),
      ...(groupDeletionSelection ? [deleteGroupDefinition] : []),
      ...groupProposals.definitions.filter((definition) => groupSelections[definition.name]),
        ...(disputeSelection ? [raiseDisputeDefinition] : []),
        ...(disputeResolutionSelection ? [resolveDisputeDefinition] : []),
        ...(disputeNoteSelection ? [addDisputeNoteDefinition] : []),
        ...(containerArchiveSelection ? [archiveContainerDefinition] : []),
      ...(containerUpdateSelection ? [updateContainerDefinition] : []),
      ...(memberUpdateSelection ? [updateMemberDefinition] : []),
        ...(taskReassignmentSelection ? [reassignTaskDefinition] : []),
      ...(taskBulkCreationSelection ? [bulkCreateTasksDefinition] : []),
      ...(taskStatusOverrideSelection ? [overrideTaskStatusDefinition] : []),
      ...(containerCompletionSelection ? [completeContainerDefinition] : []),
      ...(containerDeletionSelection ? [deleteContainerDefinition] : []),
      ...(participantRemovalSelection ? [removeParticipantDefinition] : []),
      ...(memberDeletionSelection ? [deleteMemberDefinition] : []),
      ...(taskDeletionSelection ? [deleteTaskDefinition] : []),
      ...(milestoneDeletionSelection ? [deleteMilestoneDefinition] : []),
        createContainerDefinition,
        createMemberDefinition,
        // An action with no target to pick is always offered; the others only once one is selected.
        ...reviewedActions.definitions.filter((definition) => !actionsByName.get(definition.name).ids
          || actionSelection?.tool === definition.name),
      ].filter((definition) => definition.minRole === 'member'
        || (definition.minRole === 'admin' && actorContext.member.role === 'admin'))),
      ...(selection ? { selection } : {}),
      ...(actionSelection ? { actionSelection } : {}),
      ...(contactSelection ? { contactSelection } : {}),
      ...(taskSelection ? { taskSelection } : {}),
      ...(taskConfirmationSelection ? { taskConfirmationSelection } : {}),
      ...(taskCreationSelection ? { taskCreationSelection } : {}),
      ...(participantAdditionSelection ? { participantAdditionSelection } : {}),
    ...(participantBatchSelection ? { participantBatchSelection } : {}),
    ...(participantUpdateSelection ? { participantUpdateSelection } : {}),
    ...(targetSetSelection ? { targetSetSelection } : {}),
    ...(cycleOverrideSelection ? { cycleOverrideSelection } : {}),
      ...(ledgerSelection ? { ledgerSelection } : {}),
      ...(ledgerEntrySelection ? { ledgerEntrySelection } : {}),
    ...(correctionSelection ? { correctionSelection } : {}),
    ...(deletionSelection ? { deletionSelection } : {}),
    ...(proofSelection ? { proofSelection } : {}),
    ...(inviteSelection ? { inviteSelection } : {}),
    ...(onBehalfSelection ? { onBehalfSelection } : {}),
    ...(inviteCreationSelection ? { inviteCreationSelection } : {}),
    ...(groupDeletionSelection ? { groupDeletionSelection } : {}),
    ...(Object.keys(groupSelections).length ? { groupSelections } : {}),
      ...(disputeSelection ? { disputeSelection } : {}),
      ...(disputeResolutionSelection ? { disputeResolutionSelection } : {}),
      ...(disputeNoteSelection ? { disputeNoteSelection } : {}),
      ...(containerArchiveSelection ? { containerArchiveSelection } : {}),
    ...(containerUpdateSelection ? { containerUpdateSelection } : {}),
    ...(memberUpdateSelection ? { memberUpdateSelection } : {}),
      ...(taskReassignmentSelection ? { taskReassignmentSelection } : {}),
    ...(taskBulkCreationSelection ? { taskBulkCreationSelection } : {}),
    ...(taskStatusOverrideSelection ? { taskStatusOverrideSelection } : {}),
    ...(containerCompletionSelection ? { containerCompletionSelection } : {}),
    ...(containerDeletionSelection ? { containerDeletionSelection } : {}),
    ...(participantRemovalSelection ? { participantRemovalSelection } : {}),
    ...(memberDeletionSelection ? { memberDeletionSelection } : {}),
    ...(taskDeletionSelection ? { taskDeletionSelection } : {}),
    ...(milestoneDeletionSelection ? { milestoneDeletionSelection } : {}),
      resolveTarget: ({ purpose, query, member_query: memberQuery }) => resolveTarget({ context: actorContext, purpose, query, memberQuery }),
      create: ({ name, args, turnId, selection: resolved }) => createProposal({
        context: actorContext, tool: name,
        selection: resolved !== undefined ? resolved
          : [createContainerDefinition.name, createMemberDefinition.name].includes(name) ? undefined
          : actionsByName.has(name) ? (actionSelection?.tool === name ? actionSelection : undefined)
          : name === confirmLedgerEntryDefinition.name ? ledgerEntrySelection
        : name === addCorrectionDefinition.name ? correctionSelection
        : name === deleteLedgerEntryDefinition.name ? deletionSelection
        : name === deleteProofDefinition.name ? proofSelection
        : name === revokeInviteDefinition.name ? inviteSelection
        : name === recordContributionForMemberDefinition.name ? onBehalfSelection
        : name === createInviteDefinition.name ? inviteCreationSelection
        : name === deleteGroupDefinition.name ? groupDeletionSelection
        : groupSelections[name] ? groupSelections[name]
          : name === raiseDisputeDefinition.name ? disputeSelection
          : name === resolveDisputeDefinition.name ? disputeResolutionSelection
          : name === addDisputeNoteDefinition.name ? disputeNoteSelection
          : name === archiveContainerDefinition.name ? containerArchiveSelection
        : name === updateContainerDefinition.name ? containerUpdateSelection
        : name === updateMemberDefinition.name ? memberUpdateSelection
          : name === reassignTaskDefinition.name ? taskReassignmentSelection
        : name === bulkCreateTasksDefinition.name ? taskBulkCreationSelection
        : name === overrideTaskStatusDefinition.name ? taskStatusOverrideSelection
        : name === completeContainerDefinition.name ? containerCompletionSelection
        : name === deleteContainerDefinition.name ? containerDeletionSelection
        : name === removeParticipantDefinition.name ? participantRemovalSelection
        : name === deleteMemberDefinition.name ? memberDeletionSelection
        : name === deleteTaskDefinition.name ? taskDeletionSelection
        : name === deleteMilestoneDefinition.name ? milestoneDeletionSelection
          : name === createLedgerEntryDefinition.name ? ledgerSelection
          : name === updateTaskDefinition.name ? taskSelection
          : name === adminConfirmTaskDefinition.name ? taskConfirmationSelection
          : name === createTaskDefinition.name ? taskCreationSelection
          : name === addParticipantsDefinition.name ? participantAdditionSelection
        : name === addParticipantsBatchDefinition.name ? participantBatchSelection
        : name === updateParticipantDefinition.name ? participantUpdateSelection
        : name === setTargetDefinition.name ? targetSetSelection
        : name === overrideCycleDefinition.name ? cycleOverrideSelection
          : name === deleteContactDefinition.name ? contactSelection : selection,
        args, turnId, actorCtx, signal,
      // Every sensitive (tier 4) action records the conversation it came from in its audit trail.
      ...(getDefinition(name)?.tier === 4 ? { conversationId: proposalConversationId } : {}),
      }),
    };
  }
  let proposalConversationId = null;
  const loadActionReceipts = ({ history }) => getProposalReceipts({
    context: actorContext, proposals: extractProposalReferences(history), signal,
  });
  let proposalSupport;
  const prepareProposalSupport = async () => { proposalSupport = await buildProposalSupport(); };
  // A retry of a saved turn must replay it even if its selection no longer
  // resolves, so a retryable turn checks selections only once it is admitted.
  const deferSelections = input.data.conversation_id !== undefined && input.data.client_turn_id !== undefined;
  if (!deferSelections) await prepareProposalSupport();
  if (input.data.conversation_id === undefined) {
    return runReadTurn({ data: turnData, context: actorContext, provider, onEvent, signal, proposalSupport, loadActionReceipts });
  }
  const selectionInput = Object.fromEntries(Object.entries(input.data)
    .filter(([key, value]) => key.startsWith('selected_') && value !== undefined));
  return runConversationTurn({
    context: actorContext, conversationId: input.data.conversation_id,
    clientTurnId: input.data.client_turn_id, message: input.data.message, selectionInput,
    onEvent, signal,
    ...(deferSelections ? { resolveSelections: prepareProposalSupport } : {}),
    runTurn: ({ history, conversationId, turnId }) => {
      proposalConversationId = conversationId;
      return runReadTurnWithHistory({ data: turnData, context: actorContext, provider, history, onEvent, signal, proposalSupport, loadActionReceipts, turnId });
    },
  });
}

module.exports = { runChatTurn };
