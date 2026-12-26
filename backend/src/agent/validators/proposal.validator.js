const { z } = require('zod');
const { ACTION_NAMES, actionProposalSchema, actionResultSchema } = require('./action.validator');
const {
  raiseDisputeTargetSchema, raiseDisputeDataSchema, raiseDisputeContextSchema,
  raisedDisputeStateSchema, disputedEntrySchema, raiseDisputeResultSchema,
  plannedDisputeState,
  disputeScopeConsistent,
} = require('../../validators/dispute-raise.validator');
const {
  resolveDisputeTargetSchema, resolveDisputeDataSchema, resolveDisputeContextSchema,
  resolvedDisputeStateSchema, resolvedDisputeEntrySchema, resolveDisputeResultSchema,
  resolutionContextMatches, plannedResolvedDisputeState,
} = require('../../validators/dispute-resolve.validator');
const {
  taskReassignTargetSchema, taskReassignContextSchema, taskReassignResultSchema,
} = require('../../validators/task-reassign.validator');
const {
  containerArchiveTargetSchema, containerArchiveContextSchema, containerArchiveResultSchema,
} = require('../../validators/container-archive.validator');
const {
  participantUpdateTargetSchema, participantUpdateContextSchema, participantUpdateArgumentsSchema,
  participantUpdateParametersSchema, participantUpdateAfterSchema, participantUpdateResultSchema,
  participantUpdateParametersFromArgs, participantUpdateAfter, participantUpdateResultMatches, PARTICIPANT_UPDATE_SUMMARY,
} = require('../../validators/participant-update.validator');
const {
  targetSetSelectionSchema, targetSetContextSchema, targetSetArgumentsSchema, targetSetParametersSchema,
  targetSetAfterSchema, targetSetResultSchema, targetSetParametersFromArgs, targetSetAfter, targetSetResultMatches, TARGET_SET_SUMMARY,
} = require('../../validators/participant-target.validator');
const {
  cycleOverrideSelectionSchema, cycleOverrideContextSchema, cycleOverrideArgumentsSchema, cycleOverrideParametersSchema,
  cycleOverrideAfterSchema, cycleOverrideResultSchema, cycleOverrideParametersFromArgs, cycleOverrideAfter, cycleOverrideResultMatches,
  CYCLE_OVERRIDE_SUMMARY,
} = require('../../validators/cycle-override.validator');
const {
  participantBatchTargetSchema, participantBatchContextSchema, participantBatchArgumentsSchema,
  participantBatchParametersSchema, participantBatchAfterSchema, participantBatchResultSchema,
  participantBatchParametersFromArgs, participantBatchAfter, participantBatchResultMatches, PARTICIPANT_BATCH_SUMMARY,
} = require('../../validators/participant-batch.validator');
const {
  taskStatusOverrideSelectionSchema, taskStatusOverrideContextSchema, taskStatusOverrideArgumentsSchema, taskStatusOverrideParametersSchema,
  taskStatusOverrideAfterSchema, taskStatusOverrideResultSchema, taskStatusOverrideParametersFromArgs, taskStatusOverrideAfter,
  taskStatusOverrideResultMatches, TASK_STATUS_OVERRIDE_SUMMARY,
} = require('../../validators/task-status-override.validator');
const {
  containerCompletionTargetSchema, containerCompletionContextSchema, containerCompletionArgumentsSchema, containerCompletionParametersSchema,
  containerCompletionAfterSchema, containerCompletionResultSchema, containerCompletionParametersFromArgs, containerCompletionAfter,
  containerCompletionResultMatches, CONTAINER_COMPLETION_SUMMARY,
} = require('../../validators/container-completion.validator');
const {
  containerDeletionTargetSchema, containerDeletionContextSchema, containerDeletionArgumentsSchema, containerDeletionParametersSchema,
  containerDeletionAfterSchema, containerDeletionResultSchema, containerDeletionParametersFromArgs, containerDeletionAfter,
  containerDeletionResultMatches, CONTAINER_DELETION_SUMMARY,
} = require('../../validators/container-deletion.validator');
const {
  participantRemovalTargetSchema, participantRemovalContextSchema, participantRemovalArgumentsSchema, participantRemovalParametersSchema,
  participantRemovalAfterSchema, participantRemovalResultSchema, participantRemovalParametersFromArgs, participantRemovalAfter,
  participantRemovalResultMatches, PARTICIPANT_REMOVAL_SUMMARY,
} = require('../../validators/participant-removal.validator');
const {
  memberDeletionTargetSchema, memberDeletionContextSchema, memberDeletionArgumentsSchema, memberDeletionParametersSchema,
  memberDeletionAfterSchema, memberDeletionResultSchema, memberDeletionParametersFromArgs, memberDeletionAfter,
  memberDeletionResultMatches, MEMBER_DELETION_SUMMARY,
} = require('../../validators/member-deletion.validator');
const {
  taskDeletionTargetSchema, taskDeletionContextSchema, taskDeletionArgumentsSchema, taskDeletionParametersSchema,
  taskDeletionAfterSchema, taskDeletionResultSchema, taskDeletionParametersFromArgs, taskDeletionAfter,
  taskDeletionResultMatches, TASK_DELETION_SUMMARY,
} = require('../../validators/task-deletion.validator');
const {
  milestoneDeletionTargetSchema, milestoneDeletionContextSchema, milestoneDeletionArgumentsSchema, milestoneDeletionParametersSchema,
  milestoneDeletionAfterSchema, milestoneDeletionResultSchema, milestoneDeletionParametersFromArgs, milestoneDeletionAfter,
  milestoneDeletionResultMatches, MILESTONE_DELETION_SUMMARY,
} = require('../../validators/milestone-deletion.validator');
const {
  taskBulkTargetSchema, taskBulkContextSchema, taskBulkArgumentsSchema, taskBulkParametersSchema,
  taskBulkAfterSchema, taskBulkResultSchema, taskBulkId, taskBulkParametersFromArgs, taskBulkAfter,
  taskBulkResultMatches, TASK_BULK_SUMMARY, TASK_BULK_MAX,
} = require('../../validators/task-bulk-creation.validator');
const {
  memberUpdateTargetSchema, memberUpdateContextSchema, memberUpdateArgumentsSchema,
  memberUpdateParametersSchema, memberUpdateAfterSchema, memberUpdateResultSchema,
  memberUpdateParametersFromArgs, memberUpdateAfter, memberUpdateResultMatches, MEMBER_UPDATE_SUMMARY,
} = require('../../validators/member-update.validator');
const {
  containerUpdateTargetSchema, containerUpdateContextSchema, containerUpdateArgumentsSchema,
  containerUpdateParametersSchema, containerUpdateAfterSchema, containerUpdateResultSchema,
  containerUpdateParametersFromArgs, containerUpdateAfter, containerUpdateResultMatches, CONTAINER_UPDATE_SUMMARY,
} = require('../../validators/container-update.validator');
const {
  disputeNoteTargetSchema, disputeNoteDataSchema, disputeNoteContextSchema, disputeNoteResultSchema,
} = require('../../validators/dispute-note.validator');
const {
  taskCreationTargetSchema, taskCreationDataSchema, taskCreationContextSchema,
  taskCreationStateSchema, taskCreationResultSchema, buildTaskCreationState,
} = require('../../validators/task-creation.validator');
const {
  participantAdditionTargetSchema, participantAdditionDataSchema, participantAdditionContextSchema,
  participantAdditionStateSchema, participantAdditionRowSchema, buildParticipantAdditionState,
} = require('../../validators/participant-addition.validator');
const {
  taskConfirmationStateSchema, taskConfirmationSnapshotSchema, taskConfirmationContextSchema,
} = require('../../validators/task-confirmation.validator');
const { updateProfileSchema, profileSnapshotFieldsSchema, contactSnapshotSchema } = require('../../validators/auth.validator');
const {
  eventContainerCreationDataSchema, containerCreationContextSchema,
  eventContainerCreationStateSchema, buildEventContainerCreationState,
  recurringContainerCreationDataSchema, recurringContainerCreationStateObjectSchema,
  refineRecurringContainerState, containerCreationDataSchema, buildContainerCreationState,
} = require('../../validators/workspace.validator');
const {
  memberCreationDataSchema, memberCreationContextSchema,
  memberCreationStateSchema, buildMemberCreationState,
} = require('../../validators/member-creation.validator');
const {
  createTaskSchema, updateTaskSchema, selfLedgerAmountSchema,
  selfLedgerContextSchema, selfLedgerSubmissionDataSchema,
  selfLedgerRecurringContextSchema, selfLedgerRecurringSubmissionDataSchema, selfLedgerAnyContextSchema,
  entryConfirmationSnapshotSchema, entryConfirmationContextSchema, entryConfirmationExtendedContextSchema,
  entryConfirmationExtendedSnapshotSchema, entryConfirmationAnyContextSchema, entryConfirmationExtendedConsistent,
} = require('../../validators/ledger.validator');
const {
  correctionTargetSchema, correctionDataSchema, correctionContextSchema, correctionPlanSchema,
  correctionStateSchema, correctionParametersSchema, correctionContextMatches,
  correctionParametersFromArgs, correctionPlan, correctionResultMatches,
} = require('../../validators/ledger-correction.validator');
const {
  deletionTargetSchema, deletionArgumentsSchema, deletionContextSchema, deletionPlanSchema,
  deletionResultSchema, deletionContextMatches, deletionParametersFromSelection, deletionPlan,
  deletionResultMatches,
} = require('../../validators/ledger-deletion.validator');
const {
  proofDeletionTargetSchema, proofDeletionArgumentsSchema, proofDeletionContextSchema, proofDeletionPlanSchema,
  proofDeletionResultSchema, proofDeletionContextMatches, proofDeletionParametersFromSelection, proofDeletionPlan,
  proofDeletionResultMatches,
} = require('../../validators/ledger-proof-deletion.validator');
const {
  GROUP_MEMBER_LIMIT, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema,
  createGroupArgumentsSchema, updateGroupArgumentsSchema, addGroupMembersArgumentsSchema,
  groupCreationContextSchema, groupContextSchema, groupMembersContextSchema, groupCreationPlanSchema,
  groupCreationResultSchema, groupCreationParameters, groupCreationPlan, groupCreationContextMatches,
  groupCreationResultMatches, groupUpdateParametersSchema, groupUpdatePlanSchema, groupUpdateResultSchema,
  groupUpdatePlan, groupUpdateResultMatches, groupMembersPlanSchema, groupMembersResultSchema,
  groupMembersParameters, groupMembersContextMatches, groupMembersPlan, groupMembersResultMatches,
} = require('../../validators/group.validator');
const {
  groupDeletionPlanSchema, groupDeletionResultSchema, groupDeletionPlan, groupDeletionParametersFromSelection,
  groupDeletionResultMatches,
} = require('../../validators/group.validator');
const {
  inviteTargetSchema, inviteRevocationArgumentsSchema, inviteRevocationContextSchema, inviteRevocationPlanSchema,
  inviteRevocationResultSchema, inviteRevocationParametersFromSelection, inviteRevocationPlan,
  inviteRevocationContextMatches, inviteRevocationResultMatches,
} = require('../../validators/invite.validator');
const {
  onBehalfTargetSchema, onBehalfArgumentsSchema, onBehalfContextSchema, onBehalfParametersSchema, onBehalfPlanSchema,
  onBehalfResultSchema, onBehalfContextMatches, onBehalfParametersFromArgs, onBehalfPlan, onBehalfResultMatches,
} = require('../../validators/ledger-on-behalf.validator');
const {
  inviteCreationTargetSchema, inviteCreationArgumentsSchema, inviteCreationContextSchema, inviteCreationPlanSchema,
  inviteCreationResultSchema, inviteCreationPlan, inviteCreationResultMatches,
} = require('../../validators/invite.validator');

const MAX_BULK_NOTIFICATION_IDS = 100;
const PROPOSAL_LIMITS = Object.freeze({
  expiryMs: 15 * 60 * 1000,
  // Receipts stay readable for saved conversations long after a card expires.
  retentionSeconds: 7 * 24 * 60 * 60,
  redisTimeoutMs: 1000,
  recordBytes: 16 * 1024,
  receiptBatch: 12, // At least CONVERSATION_LIMITS.turns: one proposal per saved turn.
  bulkNotificationIds: MAX_BULK_NOTIFICATION_IDS,
});

const notificationSnapshotSchema = z.object({
  id: z.string().uuid(), type: z.string().min(1).max(100), title: z.string().max(1000),
  is_read: z.boolean(), read_at: z.string().datetime({ offset: true }).nullable(),
  created_at: z.string().datetime({ offset: true }),
}).strict();
const notificationRowSchema = notificationSnapshotSchema.extend({ workspace_id: z.string().uuid(), recipient_id: z.string().uuid() });
const notificationReadResultSchema = z.object({
  notification_id: z.string().uuid(), is_read: z.literal(true), read_at: z.string().datetime({ offset: true }),
}).strict();
const notificationIdsSchema = z.array(z.string().uuid()).min(1).max(MAX_BULK_NOTIFICATION_IDS)
  .refine((ids) => new Set(ids).size === ids.length, 'Notification IDs must be unique');
const notificationBulkSelectionSchema = z.object({
  notification_ids: notificationIdsSchema,
  count: z.number().int().positive().max(MAX_BULK_NOTIFICATION_IDS),
}).strict().refine((value) => value.notification_ids.length === value.count);
const notificationBulkReadResultSchema = z.object({
  notification_count: z.number().int().positive().max(MAX_BULK_NOTIFICATION_IDS),
  updated_count: z.number().int().min(0).max(MAX_BULK_NOTIFICATION_IDS),
}).strict().refine((value) => value.updated_count <= value.notification_count);

const PROFILE_UPDATE_FIELDS = Object.freeze([
  'full_name', 'bio', 'country_of_residence', 'timezone',
  'preferred_language', 'push_enabled', 'email_digest_enabled',
]);
const PROFILE_FIELD_LABELS = Object.freeze({
  full_name: 'full name',
  bio: 'bio',
  country_of_residence: 'country of residence',
  timezone: 'timezone',
  preferred_language: 'preferred language',
  push_enabled: 'push notifications',
  email_digest_enabled: 'email digests',
});
const profileFieldSchema = z.enum(PROFILE_UPDATE_FIELDS);
const profileUpdateParametersSchema = updateProfileSchema
  .pick(Object.fromEntries(PROFILE_UPDATE_FIELDS.map((field) => [field, true]))).strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one profile field is required');
const profileBeforeSchema = profileSnapshotFieldsSchema.partial().extend({
  updated_at: z.string().datetime({ offset: true }),
}).strict();
const profileUpdateResultSchema = z.object({
  changes: profileUpdateParametersSchema,
  updated_at: z.string().datetime({ offset: true }),
}).strict();
const contactDeletionResultSchema = z.object({
  contact_id: z.string().uuid(), deleted: z.literal(true),
}).strict();

const taskTargetSchema = z.object({
  container_id: z.string().uuid().transform((id) => id.toLowerCase()),
  task_id: z.string().uuid().transform((id) => id.toLowerCase()),
}).strict();
const taskCompletionNoteSchema = updateTaskSchema.shape.completion_note.unwrap().unwrap().nullable();
const taskSnapshotSchema = z.object({
  id: z.string().uuid(), container_id: z.string().uuid(),
  title: createTaskSchema.shape.title,
  assigned_to: z.string().uuid(),
  status: updateTaskSchema.shape.status.unwrap(),
  completion_note: taskCompletionNoteSchema,
  completed_at: z.string().datetime({ offset: true }).nullable(),
  completed_by: z.string().uuid().nullable(),
  admin_confirmed_at: z.string().datetime({ offset: true }).nullable(),
  updated_at: z.string().datetime({ offset: true }),
}).strict();
const taskProgressSnapshotSchema = taskSnapshotSchema.extend({
  status: z.enum(['pending', 'in_progress', 'overdue']),
  admin_confirmed_at: z.null(),
});
const taskProgressParametersSchema = updateTaskSchema.pick({ status: true, completion_note: true }).extend({
  status: z.enum(['in_progress', 'completed']),
}).strict();
const taskProgressAfterSchema = taskProgressParametersSchema.extend({
  completion_note: taskCompletionNoteSchema,
});
const taskProgressResultSchema = z.object({
  task_id: z.string().uuid(), container_id: z.string().uuid(),
  status: taskProgressParametersSchema.shape.status,
  completion_note: taskCompletionNoteSchema,
  completed_at: z.string().datetime({ offset: true }).nullable(),
  updated_at: z.string().datetime({ offset: true }),
}).strict().refine((value) => value.status !== 'completed' || value.completed_at !== null,
  'Completed tasks must have a completion timestamp');

function taskProposalSummary(parameters) {
  return parameters.status === 'completed'
    ? 'Mark the selected task as completed.'
    : 'Set the selected task to in progress.';
}

const taskConfirmationArgumentsSchema = z.object({}).strict();
const taskConfirmationAfterSchema = taskConfirmationSnapshotSchema.extend({
  admin_confirmed_at: z.literal('on_approval'), admin_confirmed_by: z.string().uuid(),
  updated_at: z.literal('on_approval'),
});
const taskConfirmationResultSchema = taskConfirmationStateSchema.extend({
  admin_confirmed_at: z.string().max(35).datetime({ offset: true }), admin_confirmed_by: z.string().uuid(),
});
const TASK_CONFIRMATION_SUMMARY = 'Confirm completion of the selected task.';

function taskConfirmationAfter(selection) {
  const selected = taskConfirmationContextSchema.parse(selection);
  const snapshot = Object.fromEntries(Object.keys(taskConfirmationSnapshotSchema.shape)
    .map((field) => [field, selected[field]]));
  return taskConfirmationAfterSchema.parse({
    ...snapshot, admin_confirmed_at: 'on_approval', admin_confirmed_by: selected.actor_member_id,
    updated_at: 'on_approval',
  });
}

function taskConfirmationResultMatches(proposal, result) {
  const parsed = taskConfirmationResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(taskConfirmationAfterSchema.parse({
    ...parsed.data, admin_confirmed_at: 'on_approval', updated_at: 'on_approval',
  })) === JSON.stringify(proposal.after);
}

const taskCreationArgumentsSchema = taskCreationDataSchema.omit({ assigned_to: true });
const taskCreationParametersSchema = taskCreationDataSchema.extend({ container_id: z.string().uuid() });
const taskCreationAfterSchema = taskCreationStateSchema.extend({
  created_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
});
const TASK_CREATION_SUMMARY = 'Create a task in the selected container.';

function taskCreationParametersFromArgs(selection, args) {
  const selected = taskCreationContextSchema.parse(selection);
  return taskCreationParametersSchema.parse({
    ...taskCreationArgumentsSchema.parse(args), container_id: selected.container_id,
    assigned_to: selected.assignee?.member_id ?? null,
  });
}
function taskCreationAfter(selection, parameters, taskId) {
  const selected = taskCreationContextSchema.parse(selection);
  const { container_id, ...data } = taskCreationParametersSchema.parse(parameters);
  return taskCreationAfterSchema.parse({
    ...buildTaskCreationState({ data, containerId: container_id, taskId, actorMemberId: selected.actor_member_id }),
    created_at: 'on_approval', updated_at: 'on_approval',
  });
}
function taskCreationResultMatches(proposal, result) {
  const parsed = taskCreationResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(taskCreationAfterSchema.parse({
    ...parsed.data, created_at: 'on_approval', updated_at: 'on_approval',
  })) === JSON.stringify(proposal.after);
}

const participantAdditionArgumentsSchema = participantAdditionDataSchema.omit({ workspace_member_id: true });
const participantAdditionParametersSchema = participantAdditionDataSchema.extend({ container_id: z.string().uuid() });
const participantAdditionAfterSchema = participantAdditionStateSchema.extend({ added_at: z.literal('on_approval') });
const PARTICIPANT_ADDITION_SUMMARY = 'Add the selected member to the selected event container.';

function participantAdditionParametersFromArgs(selection, args) {
  const selected = participantAdditionContextSchema.parse(selection);
  return participantAdditionParametersSchema.parse({
    ...participantAdditionArgumentsSchema.parse(args), container_id: selected.container_id,
    workspace_member_id: selected.workspace_member_id,
  });
}
function participantAdditionAfter(selection, parameters, participantId) {
  const selected = participantAdditionContextSchema.parse(selection);
  const { container_id, ...data } = participantAdditionParametersSchema.parse(parameters);
  return participantAdditionAfterSchema.parse({
    ...buildParticipantAdditionState({ data, containerId: container_id,
      participantId, actorMemberId: selected.actor_member_id }), added_at: 'on_approval',
  });
}
function participantAdditionResultMatches(proposal, result) {
  const parsed = participantAdditionRowSchema.safeParse(result);
  return parsed.success && JSON.stringify(participantAdditionAfterSchema.parse({
    ...parsed.data, added_at: 'on_approval',
  })) === JSON.stringify(proposal.after);
}

const selfLedgerArgumentsSchema = z.object({
  amount: selfLedgerAmountSchema,
  currency: selfLedgerSubmissionDataSchema.shape.original_currency,
  payment_method: selfLedgerSubmissionDataSchema.shape.payment_method.removeDefault().optional(),
  note: selfLedgerSubmissionDataSchema.shape.note.removeDefault().optional(),
}).strict();
const selfLedgerParametersSchema = selfLedgerSubmissionDataSchema.extend({ container_id: z.string().uuid() });
const selfLedgerAfterSchema = selfLedgerParametersSchema.extend({
  payment_method: selfLedgerSubmissionDataSchema.shape.payment_method.removeDefault(),
  note: selfLedgerSubmissionDataSchema.shape.note.removeDefault(),
  cycle_id: z.null(), is_crypto: z.literal(false),
  status: z.literal('pending'), confirmed_at: z.null(), confirmed_by: z.null(),
});
const selfLedgerEventResultSchema = selfLedgerAfterSchema.extend({
  entry_id: z.string().uuid(), recorded_at: z.string().datetime({ offset: true }),
});
// Recurring variant: the server-bound open cycle is part of every projection.
const selfLedgerRecurringParametersSchema = selfLedgerRecurringSubmissionDataSchema.extend({ container_id: z.string().uuid() });
const selfLedgerRecurringAfterSchema = selfLedgerRecurringParametersSchema.extend({
  payment_method: selfLedgerSubmissionDataSchema.shape.payment_method.removeDefault(),
  note: selfLedgerSubmissionDataSchema.shape.note.removeDefault(),
  is_crypto: z.literal(false),
  status: z.literal('pending'), confirmed_at: z.null(), confirmed_by: z.null(),
});
const selfLedgerRecurringResultSchema = selfLedgerRecurringAfterSchema.extend({
  entry_id: z.string().uuid(), recorded_at: z.string().datetime({ offset: true }),
});
const selfLedgerResultSchema = z.union([selfLedgerEventResultSchema, selfLedgerRecurringResultSchema]);
const SELF_LEDGER_SUMMARY = 'Submit your contribution to the selected container for admin review.';
const SELF_LEDGER_RECURRING_SUMMARY = 'Submit your contribution to the selected cycle for admin review.';

function selfLedgerParametersFromArgs(selection, args) {
  if (selection?.container_type === 'recurring') {
    const selected = selfLedgerRecurringContextSchema.parse(selection);
    const requested = selfLedgerArgumentsSchema.parse(args);
    return selfLedgerRecurringParametersSchema.parse({
      container_id: selected.container_id, contributor_id: selected.contributor_id,
      entry_type: 'contribution', original_amount: requested.amount, base_amount: requested.amount,
      original_currency: requested.currency, payment_method: requested.payment_method ?? null,
      note: requested.note ?? null, cycle_id: selected.cycle_id, is_crypto: false,
    });
  }
  const selected = selfLedgerContextSchema.parse(selection);
  const requested = selfLedgerArgumentsSchema.parse(args);
  return selfLedgerParametersSchema.parse({
    container_id: selected.container_id, contributor_id: selected.contributor_id,
    entry_type: 'contribution', original_amount: requested.amount, base_amount: requested.amount,
    original_currency: requested.currency, payment_method: requested.payment_method ?? null,
    note: requested.note ?? null, cycle_id: null, is_crypto: false,
  });
}

function selfLedgerAfter(parameters) {
  if (parameters?.cycle_id) {
    return selfLedgerRecurringAfterSchema.parse({ ...parameters, status: 'pending', confirmed_at: null, confirmed_by: null });
  }
  return selfLedgerAfterSchema.parse({ ...parameters, status: 'pending', confirmed_at: null, confirmed_by: null });
}

const ledgerConfirmationTargetSchema = z.object({
  container_id: z.string().uuid().transform((id) => id.toLowerCase()),
  entry_id: z.string().uuid().transform((id) => id.toLowerCase()),
}).strict();
const ledgerConfirmationArgumentsSchema = z.object({}).strict();
const ledgerConfirmationAfterSchema = entryConfirmationSnapshotSchema.extend({
  status: z.literal('confirmed'), confirmed_by: z.string().uuid(),
  confirmed_at: z.literal('on_approval'),
});
const ledgerConfirmationLegacyResultSchema = ledgerConfirmationAfterSchema.extend({
  confirmed_at: z.string().datetime({ offset: true }),
});
// Extended: attached proof records (path-free) and/or a recurring cycle.
const ledgerConfirmationExtendedAfterSchema = entryConfirmationExtendedSnapshotSchema.extend({
  status: z.literal('confirmed'), confirmed_by: z.string().uuid(),
  confirmed_at: z.literal('on_approval'),
});
const ledgerConfirmationExtendedResultSchema = ledgerConfirmationExtendedAfterSchema.extend({
  confirmed_at: z.string().datetime({ offset: true }),
});
const ledgerConfirmationResultSchema = z.union([ledgerConfirmationLegacyResultSchema, ledgerConfirmationExtendedResultSchema]);
const LEDGER_CONFIRMATION_SUMMARY = 'Confirm the selected contribution and lock its financial details.';
const LEDGER_CONFIRMATION_EXTENDED_SUMMARY = 'Confirm the selected contribution as shown, including any attached proof records and cycle, and lock its financial details.';

const isExtendedConfirmation = (value) => value?.proofs_digest !== undefined;

function ledgerConfirmationAfter(selection) {
  if (isExtendedConfirmation(selection)) {
    const selected = entryConfirmationAnyContextSchema.parse(selection);
    const snapshot = Object.fromEntries(Object.keys(entryConfirmationExtendedSnapshotSchema.shape)
      .map((field) => [field, selected[field]]));
    return ledgerConfirmationExtendedAfterSchema.parse({
      ...snapshot, status: 'confirmed', confirmed_by: selected.actor_member_id,
      confirmed_at: 'on_approval',
    });
  }
  const selected = entryConfirmationContextSchema.parse(selection);
  const snapshot = Object.fromEntries(Object.keys(entryConfirmationSnapshotSchema.shape)
    .map((field) => [field, selected[field]]));
  return ledgerConfirmationAfterSchema.parse({
    ...snapshot, status: 'confirmed', confirmed_by: selected.actor_member_id,
    confirmed_at: 'on_approval',
  });
}

function ledgerConfirmationResultMatches(proposal, result) {
  const parsed = ledgerConfirmationResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const afterSchema = isExtendedConfirmation(proposal.after) ? ledgerConfirmationExtendedAfterSchema : ledgerConfirmationAfterSchema;
  const projected = afterSchema.safeParse({ ...parsed.data, confirmed_at: 'on_approval' });
  return projected.success && JSON.stringify(projected.data) === JSON.stringify(proposal.after);
}

const raiseDisputeArgumentsSchema = raiseDisputeDataSchema;
const raiseDisputeParametersSchema = raiseDisputeDataSchema.extend({ container_id: z.string().uuid(), entry_id: z.string().uuid() });
const raiseDisputeAfterSchema = z.object({
  dispute: raisedDisputeStateSchema.extend({ dispute_id: z.literal('on_confirmation'), raised_at: z.literal('on_confirmation') }),
  entry: disputedEntrySchema,
}).strict();
const DISPUTE_RAISE_SUMMARY = 'Open a dispute on your selected confirmed contribution.';
const SECONDARY_CONFIRMATION = Object.freeze({ method: 'typed', phrase: 'confirm' });
const secondaryConfirmationRequirementSchema = z.object({ method: z.literal('typed'), phrase: z.literal('confirm') }).strict();

function raiseDisputeParametersFromArgs(selection, args) {
  const selected = raiseDisputeContextSchema.parse(selection);
  return raiseDisputeParametersSchema.parse({ ...raiseDisputeArgumentsSchema.parse(args),
    container_id: selected.container_id, entry_id: selected.entry.entry_id });
}
function raiseDisputeAfter(selection, parameters) {
  const selected = raiseDisputeContextSchema.parse(selection);
  const requested = raiseDisputeParametersSchema.parse(parameters);
  return raiseDisputeAfterSchema.parse({
    dispute: { ...plannedDisputeState({ selection: selected, reason: requested.reason }),
      dispute_id: 'on_confirmation', raised_at: 'on_confirmation' },
    entry: { ...selected.entry, status: 'disputed' },
  });
}
function raiseDisputeResultMatches(proposal, result) {
  const parsed = raiseDisputeResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(raiseDisputeAfterSchema.parse({ ...parsed.data,
    dispute: { ...parsed.data.dispute, dispute_id: 'on_confirmation', raised_at: 'on_confirmation' },
  })) === JSON.stringify(proposal.after);
}

const resolveDisputeArgumentsSchema = resolveDisputeDataSchema;
const resolveDisputeParametersSchema = resolveDisputeDataSchema.extend({
  dispute_id: z.string().uuid(), container_id: z.string().uuid(), entry_id: z.string().uuid(),
});
const resolveDisputeAfterSchema = z.object({
  dispute: resolvedDisputeStateSchema.extend({ resolved_at: z.literal('on_confirmation') }),
  entry: resolvedDisputeEntrySchema,
}).strict();
const DISPUTE_RESOLVE_SUMMARY = 'Resolve the selected dispute and mark its contribution resolved.';

function resolveDisputeParametersFromArgs(selection, args) {
  const selected = resolveDisputeContextSchema.parse(selection);
  return resolveDisputeParametersSchema.parse({ ...resolveDisputeArgumentsSchema.parse(args),
    dispute_id: selected.dispute.dispute_id, container_id: selected.container_id, entry_id: selected.entry.entry_id });
}
function resolveDisputeAfter(selection, parameters) {
  const selected = resolveDisputeContextSchema.parse(selection);
  const requested = resolveDisputeParametersSchema.parse(parameters);
  return resolveDisputeAfterSchema.parse({
    dispute: plannedResolvedDisputeState({ selection: selected, resolutionNote: requested.resolution_note }),
    entry: { ...selected.entry, status: 'resolved' },
  });
}
function resolveDisputeResultMatches(proposal, result) {
  const parsed = resolveDisputeResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(resolveDisputeAfterSchema.parse({ ...parsed.data,
    dispute: { ...parsed.data.dispute, resolved_at: 'on_confirmation' },
  })) === JSON.stringify(proposal.after);
}

const disputeNoteArgumentsSchema = disputeNoteDataSchema;
const disputeNoteParametersSchema = disputeNoteDataSchema.extend({ dispute_id: z.string().uuid() });
const disputeNoteAfterSchema = z.object({
  dispute_id: z.string().uuid(),
  note: z.object({
    author_id: z.string().uuid(), note: disputeNoteDataSchema.shape.note, added_at: z.literal('on_execution'),
  }).strict(),
}).strict();
const DISPUTE_NOTE_SUMMARY = 'Add a note to the selected open dispute.';

function disputeNoteParametersFromArgs(selection, args) {
  const selected = disputeNoteContextSchema.parse(selection);
  return disputeNoteParametersSchema.parse({ ...disputeNoteArgumentsSchema.parse(args),
    dispute_id: selected.dispute.dispute_id });
}
function disputeNoteAfter(selection, parameters) {
  const selected = disputeNoteContextSchema.parse(selection);
  const requested = disputeNoteParametersSchema.parse(parameters);
  return disputeNoteAfterSchema.parse({ dispute_id: selected.dispute.dispute_id,
    note: { author_id: selected.actor_member_id, note: requested.note, added_at: 'on_execution' } });
}
function disputeNoteResultMatches(proposal, result) {
  const parsed = disputeNoteResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(disputeNoteAfterSchema.parse({ ...parsed.data,
    note: { ...parsed.data.note, added_at: 'on_execution' },
  })) === JSON.stringify(proposal.after);
}

const containerArchiveArgumentsSchema = z.object({}).strict();
const containerArchiveParametersSchema = z.object({ container_id: z.string().uuid() }).strict();
const containerArchiveAfterSchema = z.object({ container_id: z.string().uuid(), status: z.literal('archived') }).strict();
const CONTAINER_ARCHIVE_SUMMARY = 'Archive the selected container.';

function containerArchiveAfter(selection) {
  const selected = containerArchiveContextSchema.parse(selection);
  return containerArchiveAfterSchema.parse({ container_id: selected.container.container_id, status: 'archived' });
}
function containerArchiveResultMatches(proposal, result) {
  const parsed = containerArchiveResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(containerArchiveAfterSchema.parse({
    container_id: parsed.data.container_id, status: parsed.data.status })) === JSON.stringify(proposal.after);
}

const taskReassignArgumentsSchema = z.object({}).strict();
const taskReassignParametersSchema = z.object({
  container_id: z.string().uuid(), task_id: z.string().uuid(), assignee_id: z.string().uuid(),
}).strict();
const taskReassignAfterSchema = z.object({ task_id: z.string().uuid(), assigned_to: z.string().uuid() }).strict();
const TASK_REASSIGN_SUMMARY = 'Reassign the selected task to the selected member.';

function taskReassignParametersFromSelection(selection) {
  const selected = taskReassignContextSchema.parse(selection);
  return taskReassignParametersSchema.parse({ container_id: selected.container.container_id,
    task_id: selected.task.task_id, assignee_id: selected.assignee.member_id });
}
function taskReassignAfter(selection) {
  const selected = taskReassignContextSchema.parse(selection);
  return taskReassignAfterSchema.parse({ task_id: selected.task.task_id, assigned_to: selected.assignee.member_id });
}
function taskReassignResultMatches(proposal, result) {
  const parsed = taskReassignResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(taskReassignAfterSchema.parse({
    task_id: parsed.data.task_id, assigned_to: parsed.data.assigned_to })) === JSON.stringify(proposal.after);
}

// One flat object so providers receive a plain JSON-schema object. Event is the
// default type; recurring fields are only valid with container_type 'recurring'.
const recurringCreationFields = recurringContainerCreationDataSchema.innerType().shape;
const definedFields = (value) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
const containerCreationArgumentsSchema = eventContainerCreationDataSchema
  .omit({ container_type: true }).partial({
    subtitle: true, description: true, enable_money: true, enable_tasks: true,
    event_date: true, event_type: true, event_type_category: true,
  }).extend({
    container_type: z.enum(['event', 'recurring']).optional(),
    recurrence_cadence: recurringCreationFields.recurrence_cadence.optional(),
    recurrence_days: recurringCreationFields.recurrence_days.optional(),
    recurrence_start: recurringCreationFields.recurrence_start.optional(),
    recurrence_end: recurringCreationFields.recurrence_end.optional(),
    budget_target: recurringCreationFields.budget_target.optional(),
  }).superRefine((args, ctx) => {
    const { container_type: type = 'event', ...fields } = args;
    const result = (type === 'recurring' ? recurringContainerCreationDataSchema : eventContainerCreationDataSchema)
      .safeParse({ ...definedFields(fields), container_type: type });
    if (!result.success) result.error.issues.forEach((issue) => ctx.addIssue(issue));
  });
const containerCreationBeforeSchema = containerCreationContextSchema.extend({ container: z.null() });
const approvalTimes = { created_at: z.literal('on_approval'), updated_at: z.literal('on_approval') };
const containerCreationAfterSchema = z.union([
  eventContainerCreationStateSchema.extend(approvalTimes),
  recurringContainerCreationStateObjectSchema.extend(approvalTimes).superRefine(refineRecurringContainerState),
]);
const storedTimes = {
  created_at: z.string().max(35).datetime({ offset: true }),
  updated_at: z.string().max(35).datetime({ offset: true }),
};
const sameCreationTime = (value) => Date.parse(value.created_at) === Date.parse(value.updated_at);
const SAME_CREATION_TIME_MESSAGE = 'A new container must use the same creation and update time';
const containerCreationResultSchema = z.union([
  eventContainerCreationStateSchema.extend(storedTimes).refine(sameCreationTime, SAME_CREATION_TIME_MESSAGE),
  recurringContainerCreationStateObjectSchema.extend(storedTimes)
    .superRefine(refineRecurringContainerState).refine(sameCreationTime, SAME_CREATION_TIME_MESSAGE),
]);
const CONTAINER_CREATION_SUMMARY = 'Create a new event container in this workspace.';
const RECURRING_CONTAINER_CREATION_SUMMARY = 'Create a new recurring pool in this workspace. Billing cycles and contribution targets are generated afterwards in the background.';
const containerCreationSummary = (containerType) => (containerType === 'recurring'
  ? RECURRING_CONTAINER_CREATION_SUMMARY : CONTAINER_CREATION_SUMMARY);

function containerCreationParametersFromArgs(args) {
  const { container_type: containerType = 'event', ...fields } = containerCreationArgumentsSchema.parse(args);
  return containerCreationDataSchema.parse({ ...definedFields(fields), container_type: containerType });
}

function containerCreationAfter(context, data, containerId) {
  const current = containerCreationContextSchema.parse(context);
  return containerCreationAfterSchema.parse({
    ...buildContainerCreationState({ data, workspaceId: current.workspace_id, containerId,
      actorMemberId: current.actor_member_id, workspaceBaseCurrency: current.workspace_base_currency }),
    created_at: 'on_approval', updated_at: 'on_approval',
  });
}

function containerCreationResultMatches(proposal, result) {
  const parsed = containerCreationResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(containerCreationAfterSchema.parse({
    ...parsed.data, created_at: 'on_approval', updated_at: 'on_approval',
  })) === JSON.stringify(proposal.after);
}

const memberCreationArgumentsSchema = memberCreationDataSchema.partial({
  is_proxy: true, relationship_to_head: true, relationship_category: true,
  date_of_birth: true, admin_notes: true,
});
const memberCreationBeforeSchema = memberCreationContextSchema.extend({ member: z.null() });
const memberCreationAfterSchema = memberCreationStateSchema.extend({
  joined_at: z.literal('on_approval'),
  created_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
});
const memberCreationResultSchema = memberCreationStateSchema.extend({
  joined_at: z.string().max(35).datetime({ offset: true }),
  created_at: z.string().max(35).datetime({ offset: true }),
  updated_at: z.string().max(35).datetime({ offset: true }),
}).refine((value) => Date.parse(value.joined_at) === Date.parse(value.created_at)
    && Date.parse(value.created_at) === Date.parse(value.updated_at),
  'A new member must use the same joining, creation and update time');
const MEMBER_CREATION_SUMMARY = 'Create a new member in this workspace.';

function memberCreationParametersFromArgs(args) {
  return memberCreationDataSchema.parse(memberCreationArgumentsSchema.parse(args));
}

function memberCreationAfter(context, data, memberId) {
  const current = memberCreationContextSchema.parse(context);
  return memberCreationAfterSchema.parse({
    ...buildMemberCreationState({ data, workspaceId: current.workspace_id,
      memberId, actorMemberId: current.actor_member_id }),
    joined_at: 'on_approval', created_at: 'on_approval', updated_at: 'on_approval',
  });
}

function memberCreationResultMatches(proposal, result) {
  const parsed = memberCreationResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(memberCreationAfterSchema.parse({
    ...parsed.data, joined_at: 'on_approval', created_at: 'on_approval', updated_at: 'on_approval',
  })) === JSON.stringify(proposal.after);
}

function profileProposalSummary(parameters) {
  const labels = PROFILE_UPDATE_FIELDS.filter((field) => Object.hasOwn(parameters, field))
    .map((field) => PROFILE_FIELD_LABELS[field]);
  const joined = labels.length === 1
    ? labels[0]
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
  return `Update your Kith account profile: ${joined}.`;
}

const singleNotificationProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('mark_notification_read'), tier: z.literal(2),
  summary: z.literal('Mark the selected notification as read.'),
  parameters: z.object({ notification_id: z.string().uuid() }).strict(),
  before: notificationSnapshotSchema.extend({ is_read: z.literal(false) }),
  after: z.object({ is_read: z.literal(true) }).strict(),
  expires_at: z.string().datetime(),
}).strict();
const allNotificationsProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('mark_all_notifications_read'), tier: z.literal(2),
  summary: z.string().min(1).max(200),
  parameters: z.object({ notification_ids: notificationIdsSchema }).strict(),
  before: z.object({ unread_count: z.number().int().positive().max(MAX_BULK_NOTIFICATION_IDS) }).strict(),
  after: z.object({ unread_count: z.literal(0) }).strict(),
  expires_at: z.string().datetime(),
}).strict();
const updateProfileProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_my_profile'), tier: z.literal(2),
  summary: z.string().min(1).max(300),
  parameters: profileUpdateParametersSchema,
  before: profileBeforeSchema,
  after: profileUpdateParametersSchema,
  expires_at: z.string().datetime(),
}).strict();
const deleteContactProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_contact'), tier: z.literal(2),
  summary: z.literal('Delete the selected Kith account contact.'),
  parameters: z.object({ contact_id: z.string().uuid() }).strict(),
  before: contactSnapshotSchema,
  after: z.object({ deleted: z.literal(true) }).strict(),
  expires_at: z.string().datetime(),
}).strict();
const updateTaskProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_task'), tier: z.literal(2),
  summary: z.string().min(1).max(200),
  parameters: taskTargetSchema.merge(taskProgressParametersSchema),
  before: taskProgressSnapshotSchema,
  after: taskProgressAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const confirmTaskProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('admin_confirm_task'), tier: z.literal(3),
  summary: z.literal(TASK_CONFIRMATION_SUMMARY), parameters: taskTargetSchema,
  before: taskConfirmationContextSchema, after: taskConfirmationAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const createTaskProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_task'), tier: z.literal(3),
  summary: z.literal(TASK_CREATION_SUMMARY), parameters: taskCreationParametersSchema,
  before: taskCreationContextSchema, after: taskCreationAfterSchema, expires_at: z.string().datetime(),
}).strict();
const raiseDisputeProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('raise_dispute'), tier: z.literal(4),
  summary: z.literal(DISPUTE_RAISE_SUMMARY), parameters: raiseDisputeParametersSchema,
  before: raiseDisputeContextSchema, after: raiseDisputeAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const resolveDisputeProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('resolve_dispute'), tier: z.literal(4),
  summary: z.literal(DISPUTE_RESOLVE_SUMMARY), parameters: resolveDisputeParametersSchema,
  before: resolveDisputeContextSchema, after: resolveDisputeAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const CORRECTION_SUMMARY = 'Add a new positive, confirmed correction linked to the selected confirmed contribution. The original contribution is not changed.';
const addCorrectionProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('add_correction'), tier: z.literal(4),
  summary: z.literal(CORRECTION_SUMMARY), parameters: correctionParametersSchema,
  before: correctionContextSchema, after: correctionPlanSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const DELETE_ENTRY_SUMMARY = 'Permanently delete the selected unconfirmed contribution and its attached proof records. Stored proof files are not deleted by this action.';
const deleteLedgerEntryProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_ledger_entry'), tier: z.literal(4),
  summary: z.literal(DELETE_ENTRY_SUMMARY), parameters: deletionTargetSchema,
  before: deletionContextSchema, after: deletionPlanSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const DELETE_PROOF_SUMMARY = 'Remove the selected attached proof record from the contribution. The stored file is not deleted, and the contribution\'s amount and status do not change.';
const deleteProofProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_proof'), tier: z.literal(4),
  summary: z.literal(DELETE_PROOF_SUMMARY), parameters: proofDeletionTargetSchema,
  before: proofDeletionContextSchema, after: proofDeletionPlanSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const CREATE_GROUP_SUMMARY = 'Create a new group with the selected initial members.';
const UPDATE_GROUP_SUMMARY = 'Update the selected group\'s name or description.';
const ADD_GROUP_MEMBERS_SUMMARY = 'Add the selected members to the selected group. Members already in the group are reported, not added again.';
const createGroupParametersSchema = z.object({
  name: z.string().min(1).max(80), description: z.string().max(300).nullable(),
  member_ids: z.array(z.string().uuid()).max(GROUP_MEMBER_LIMIT),
}).strict();
const addGroupMembersParametersSchema = z.object({
  group_id: z.string().uuid(), member_ids: z.array(z.string().uuid()).min(1).max(GROUP_MEMBER_LIMIT),
}).strict();
const createGroupProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_group'), tier: z.literal(3), summary: z.literal(CREATE_GROUP_SUMMARY),
  parameters: createGroupParametersSchema, before: groupCreationContextSchema, after: groupCreationPlanSchema,
  expires_at: z.string().datetime(),
}).strict();
const updateGroupProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_group'), tier: z.literal(3), summary: z.literal(UPDATE_GROUP_SUMMARY),
  parameters: groupUpdateParametersSchema, before: groupContextSchema, after: groupUpdatePlanSchema,
  expires_at: z.string().datetime(),
}).strict();
const addGroupMembersProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('add_group_members'), tier: z.literal(3), summary: z.literal(ADD_GROUP_MEMBERS_SUMMARY),
  parameters: addGroupMembersParametersSchema, before: groupMembersContextSchema, after: groupMembersPlanSchema,
  expires_at: z.string().datetime(),
}).strict();
const REVOKE_INVITE_SUMMARY = 'Revoke the selected unused invite link so it can no longer be used to join the workspace. The link itself is never shown.';
const DELETE_GROUP_SUMMARY = 'Permanently delete the selected group and its memberships. Members, containers and participants are not changed.';
const revokeInviteProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('revoke_invite'), tier: z.literal(4), summary: z.literal(REVOKE_INVITE_SUMMARY),
  parameters: inviteTargetSchema, before: inviteRevocationContextSchema, after: inviteRevocationPlanSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const deleteGroupProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_group'), tier: z.literal(4), summary: z.literal(DELETE_GROUP_SUMMARY),
  parameters: groupTargetSchema, before: groupContextSchema, after: groupDeletionPlanSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const RECORD_FOR_MEMBER_SUMMARY = 'Record a contribution for the selected member. Recorded by an admin, it is confirmed immediately rather than waiting for review.';
const recordContributionForMemberProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('record_contribution_for_member'), tier: z.literal(4),
  summary: z.literal(RECORD_FOR_MEMBER_SUMMARY), parameters: onBehalfParametersSchema, before: onBehalfContextSchema,
  after: onBehalfPlanSchema, secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const CREATE_INVITE_SUMMARY = 'Create a new invite link valid for 7 days. The link is shown once after approval and cannot be shown again.';
const createInviteProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_invite'), tier: z.literal(3), summary: z.literal(CREATE_INVITE_SUMMARY),
  parameters: inviteCreationTargetSchema, before: inviteCreationContextSchema, after: inviteCreationPlanSchema,
  expires_at: z.string().datetime(),
}).strict();
const addDisputeNoteProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('add_dispute_note'), tier: z.literal(2),
  summary: z.literal(DISPUTE_NOTE_SUMMARY), parameters: disputeNoteParametersSchema,
  before: disputeNoteContextSchema, after: disputeNoteAfterSchema, expires_at: z.string().datetime(),
}).strict();
const archiveContainerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('archive_container'), tier: z.literal(3),
  summary: z.literal(CONTAINER_ARCHIVE_SUMMARY), parameters: containerArchiveParametersSchema,
  before: containerArchiveContextSchema, after: containerArchiveAfterSchema, expires_at: z.string().datetime(),
}).strict();
const updateContainerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_container'), tier: z.literal(3),
  summary: z.literal(CONTAINER_UPDATE_SUMMARY), parameters: containerUpdateParametersSchema,
  before: containerUpdateContextSchema, after: containerUpdateAfterSchema, expires_at: z.string().datetime(),
}).strict();
const updateMemberProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_member'), tier: z.literal(3),
  summary: z.literal(MEMBER_UPDATE_SUMMARY), parameters: memberUpdateParametersSchema,
  before: memberUpdateContextSchema, after: memberUpdateAfterSchema, expires_at: z.string().datetime(),
}).strict();
const reassignTaskProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('reassign_task'), tier: z.literal(3),
  summary: z.literal(TASK_REASSIGN_SUMMARY), parameters: taskReassignParametersSchema,
  before: taskReassignContextSchema, after: taskReassignAfterSchema, expires_at: z.string().datetime(),
}).strict();
const addParticipantProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('add_participants'), tier: z.literal(3),
  summary: z.literal(PARTICIPANT_ADDITION_SUMMARY), parameters: participantAdditionParametersSchema,
  before: participantAdditionContextSchema, after: participantAdditionAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const updateParticipantProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('update_participant'), tier: z.literal(3),
  summary: z.literal(PARTICIPANT_UPDATE_SUMMARY), parameters: participantUpdateParametersSchema,
  before: participantUpdateContextSchema, after: participantUpdateAfterSchema, expires_at: z.string().datetime(),
}).strict();
const setTargetProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('set_target'), tier: z.literal(4),
  summary: z.literal(TARGET_SET_SUMMARY), parameters: targetSetParametersSchema,
  before: targetSetContextSchema, after: targetSetAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const completeContainerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('complete_container'), tier: z.literal(4),
  summary: z.literal(CONTAINER_COMPLETION_SUMMARY), parameters: containerCompletionParametersSchema,
  before: containerCompletionContextSchema, after: containerCompletionAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const deleteContainerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_container'), tier: z.literal(4),
  summary: z.literal(CONTAINER_DELETION_SUMMARY), parameters: containerDeletionParametersSchema,
  before: containerDeletionContextSchema, after: containerDeletionAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const removeParticipantProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('remove_participant'), tier: z.literal(4),
  summary: z.literal(PARTICIPANT_REMOVAL_SUMMARY), parameters: participantRemovalParametersSchema,
  before: participantRemovalContextSchema, after: participantRemovalAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const deleteTaskProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_task'), tier: z.literal(4),
  summary: z.literal(TASK_DELETION_SUMMARY), parameters: taskDeletionParametersSchema,
  before: taskDeletionContextSchema, after: taskDeletionAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const deleteMilestoneProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_milestone'), tier: z.literal(4),
  summary: z.literal(MILESTONE_DELETION_SUMMARY), parameters: milestoneDeletionParametersSchema,
  before: milestoneDeletionContextSchema, after: milestoneDeletionAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const deleteMemberProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('delete_member'), tier: z.literal(4),
  summary: z.literal(MEMBER_DELETION_SUMMARY), parameters: memberDeletionParametersSchema,
  before: memberDeletionContextSchema, after: memberDeletionAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const overrideTaskStatusProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('override_task_status'), tier: z.literal(4),
  summary: z.literal(TASK_STATUS_OVERRIDE_SUMMARY), parameters: taskStatusOverrideParametersSchema,
  before: taskStatusOverrideContextSchema, after: taskStatusOverrideAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const overrideCycleProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('override_cycle'), tier: z.literal(4),
  summary: z.literal(CYCLE_OVERRIDE_SUMMARY), parameters: cycleOverrideParametersSchema,
  before: cycleOverrideContextSchema, after: cycleOverrideAfterSchema,
  secondary_confirmation: secondaryConfirmationRequirementSchema, expires_at: z.string().datetime(),
}).strict();
const addParticipantsBatchProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('add_participants_batch'), tier: z.literal(3),
  summary: z.literal(PARTICIPANT_BATCH_SUMMARY), parameters: participantBatchParametersSchema,
  before: participantBatchContextSchema, after: participantBatchAfterSchema, expires_at: z.string().datetime(),
}).strict();
const bulkCreateTasksProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('bulk_create_tasks'), tier: z.literal(3),
  summary: z.literal(TASK_BULK_SUMMARY), parameters: taskBulkParametersSchema,
  before: taskBulkContextSchema, after: taskBulkAfterSchema, expires_at: z.string().datetime(),
}).strict();
const createSelfLedgerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_ledger_entry'), tier: z.literal(2),
  summary: z.literal(SELF_LEDGER_SUMMARY), parameters: selfLedgerParametersSchema,
  before: selfLedgerContextSchema, after: selfLedgerAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const createRecurringSelfLedgerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_ledger_entry'), tier: z.literal(2),
  summary: z.literal(SELF_LEDGER_RECURRING_SUMMARY), parameters: selfLedgerRecurringParametersSchema,
  before: selfLedgerRecurringContextSchema, after: selfLedgerRecurringAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const confirmLedgerEntryProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('confirm_ledger_entry'), tier: z.literal(3),
  summary: z.literal(LEDGER_CONFIRMATION_SUMMARY), parameters: ledgerConfirmationTargetSchema,
  before: entryConfirmationContextSchema, after: ledgerConfirmationAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const confirmLedgerEntryExtendedProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('confirm_ledger_entry'), tier: z.literal(3),
  summary: z.literal(LEDGER_CONFIRMATION_EXTENDED_SUMMARY), parameters: ledgerConfirmationTargetSchema,
  before: entryConfirmationExtendedContextSchema, after: ledgerConfirmationExtendedAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const createContainerProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_container'), tier: z.literal(3),
  summary: z.enum([CONTAINER_CREATION_SUMMARY, RECURRING_CONTAINER_CREATION_SUMMARY]),
  parameters: containerCreationDataSchema,
  before: containerCreationBeforeSchema, after: containerCreationAfterSchema,
  expires_at: z.string().datetime(),
}).strict();
const createMemberProposalSchema = z.object({
  id: z.string().uuid(), tool: z.literal('create_member'), tier: z.literal(3),
  summary: z.literal(MEMBER_CREATION_SUMMARY), parameters: memberCreationDataSchema,
  before: memberCreationBeforeSchema, after: memberCreationAfterSchema,
  expires_at: z.string().datetime(),
}).strict();

const proposalSchema = z.union([
  actionProposalSchema,
  singleNotificationProposalSchema, allNotificationsProposalSchema, updateProfileProposalSchema, deleteContactProposalSchema,
  updateTaskProposalSchema,
  confirmTaskProposalSchema,
  createTaskProposalSchema,
  raiseDisputeProposalSchema,
  resolveDisputeProposalSchema,
  addCorrectionProposalSchema,
  deleteLedgerEntryProposalSchema,
  deleteProofProposalSchema,
  createGroupProposalSchema,
  updateGroupProposalSchema,
  addGroupMembersProposalSchema,
  revokeInviteProposalSchema,
  deleteGroupProposalSchema,
  recordContributionForMemberProposalSchema,
  createInviteProposalSchema,
  addDisputeNoteProposalSchema,
  archiveContainerProposalSchema,
  updateContainerProposalSchema,
  updateMemberProposalSchema,
  addParticipantsBatchProposalSchema,
  bulkCreateTasksProposalSchema,
  updateParticipantProposalSchema,
  setTargetProposalSchema,
  overrideCycleProposalSchema,
  overrideTaskStatusProposalSchema,
  completeContainerProposalSchema,
  deleteContainerProposalSchema,
  removeParticipantProposalSchema,
  deleteMemberProposalSchema,
  deleteTaskProposalSchema,
  deleteMilestoneProposalSchema,
  reassignTaskProposalSchema,
  addParticipantProposalSchema,
  createSelfLedgerProposalSchema,
  createRecurringSelfLedgerProposalSchema,
  confirmLedgerEntryProposalSchema,
  confirmLedgerEntryExtendedProposalSchema,
  createContainerProposalSchema,
  createMemberProposalSchema,
]).superRefine((value, ctx) => {
  if (value.tool === 'mark_notification_read' && value.parameters.notification_id !== value.before.id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Notification target mismatch' });
  }
  if (value.tool === 'delete_contact' && value.parameters.contact_id !== value.before.id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Contact target mismatch' });
  }
  if (value.tool === 'mark_all_notifications_read') {
    const count = value.parameters.notification_ids.length;
    const expected = `Mark ${count} currently unread notification${count === 1 ? '' : 's'} as read.`;
    if (value.before.unread_count !== count || value.summary !== expected) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Notification set mismatch' });
    }
  }
  if (value.tool === 'update_my_profile') {
    const parameterKeys = PROFILE_UPDATE_FIELDS.filter((field) => Object.hasOwn(value.parameters, field));
    const beforeKeys = PROFILE_UPDATE_FIELDS.filter((field) => Object.hasOwn(value.before, field));
    const afterKeys = PROFILE_UPDATE_FIELDS.filter((field) => Object.hasOwn(value.after, field));
    if (JSON.stringify(beforeKeys) !== JSON.stringify(parameterKeys)
        || JSON.stringify(afterKeys) !== JSON.stringify(parameterKeys)
        || JSON.stringify(value.after) !== JSON.stringify(value.parameters)
        || value.summary !== profileProposalSummary(value.parameters)
        || parameterKeys.some((field) => Object.is(value.before[field], value.after[field]))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Profile change mismatch' });
    }
  }
  if (value.tool === 'update_task') {
    const note = Object.hasOwn(value.parameters, 'completion_note')
      ? value.parameters.completion_note : value.before.completion_note;
    if (value.parameters.task_id !== value.before.id
        || value.parameters.container_id !== value.before.container_id
        || value.after.status !== value.parameters.status
        || value.after.completion_note !== note
        || value.summary !== taskProposalSummary(value.parameters)
        || (value.after.status === value.before.status && value.after.completion_note === value.before.completion_note)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task progress change mismatch' });
    }
  }
  if (value.tool === 'admin_confirm_task'
      && (value.parameters.task_id !== value.before.task_id
        || value.parameters.container_id !== value.before.container_id
        || JSON.stringify(value.after) !== JSON.stringify(taskConfirmationAfter(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task confirmation mismatch' });
  }
  if (value.tool === 'create_task'
      && (value.parameters.container_id !== value.before.container_id
        || value.parameters.assigned_to !== (value.before.assignee?.member_id ?? null)
        || JSON.stringify(value.after) !== JSON.stringify(taskCreationAfter(value.before, value.parameters, value.id)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task creation mismatch' });
  }
  if (value.tool === 'raise_dispute'
      && (!disputeScopeConsistent(value.before)
        || value.parameters.container_id !== value.before.container_id
        || value.parameters.entry_id !== value.before.entry.entry_id
        || value.before.entry.workspace_id !== value.before.workspace_id
        || value.before.entry.container_id !== value.before.container_id
        || value.before.entry.contributor_id !== value.before.actor_member_id
        || value.before.entry.original_currency !== value.before.base_currency
        || value.before.entry.original_amount !== value.before.entry.base_amount
        || JSON.stringify(value.after) !== JSON.stringify(raiseDisputeAfter(value.before, value.parameters)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute creation mismatch' });
  }
  if (value.tool === 'resolve_dispute'
      && (value.parameters.dispute_id !== value.before.dispute.dispute_id
        || value.parameters.container_id !== value.before.container_id
        || value.parameters.entry_id !== value.before.entry.entry_id
        || !resolutionContextMatches(value.before)
        || JSON.stringify(value.after) !== JSON.stringify(resolveDisputeAfter(value.before, value.parameters)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute resolution mismatch' });
  }
  if (value.tool === 'add_correction'
      && (value.parameters.container_id !== value.before.container_id
        || value.parameters.source_entry_id !== value.before.entry_id
        || !correctionContextMatches(value.before)
        || JSON.stringify(value.after) !== JSON.stringify(correctionPlan(value.before, value.parameters)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger correction mismatch' });
  }
  if (value.tool === 'delete_ledger_entry'
      && (value.parameters.container_id !== value.before.container_id
        || value.parameters.entry_id !== value.before.entry_id
        || !deletionContextMatches(value.before)
        || JSON.stringify(value.after) !== JSON.stringify(deletionPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger deletion mismatch' });
  }
  if (value.tool === 'delete_proof'
      && (value.parameters.container_id !== value.before.container_id
        || value.parameters.entry_id !== value.before.entry_id
        || value.parameters.proof_index !== value.before.proof_index
        || !proofDeletionContextMatches(value.before)
        || JSON.stringify(value.after) !== JSON.stringify(proofDeletionPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Proof removal mismatch' });
  }
  if (value.tool === 'create_group'
      && (!groupCreationContextMatches(value.before)
        || JSON.stringify(value.parameters.member_ids) !== JSON.stringify(value.before.members.map((member) => member.id))
        || JSON.stringify(value.after) !== JSON.stringify(groupCreationPlan(value.before, value.parameters)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group creation mismatch' });
  }
  if (value.tool === 'update_group') {
    const plan = (() => { try { return groupUpdatePlan(value.before, value.parameters); } catch { return null; } })();
    const changes = value.parameters.name !== undefined || value.parameters.description !== undefined;
    const real = (value.parameters.name === undefined || value.parameters.name !== value.before.name)
      && (value.parameters.description === undefined || value.parameters.description !== value.before.description);
    if (value.parameters.group_id !== value.before.group_id || !changes || !real || !plan
        || JSON.stringify(value.after) !== JSON.stringify(plan)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group update mismatch' });
    }
  }
  if (value.tool === 'add_group_members'
      && (!groupMembersContextMatches(value.before)
        || JSON.stringify(value.parameters) !== JSON.stringify(groupMembersParameters(value.before))
        || JSON.stringify(value.after) !== JSON.stringify(groupMembersPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group member addition mismatch' });
  }
  if (value.tool === 'revoke_invite'
      && (value.parameters.invite_id !== value.before.invite_id || !inviteRevocationContextMatches(value.before)
        || JSON.stringify(value.after) !== JSON.stringify(inviteRevocationPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invite revocation mismatch' });
  }
  if (value.tool === 'delete_group'
      && (value.parameters.group_id !== value.before.group_id
        || JSON.stringify(value.after) !== JSON.stringify(groupDeletionPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group deletion mismatch' });
  }
  if (value.tool === 'record_contribution_for_member') {
    const plan = (() => { try { return onBehalfPlan(value.before, value.parameters); } catch { return null; } })();
    if (value.parameters.container_id !== value.before.container_id
        || value.parameters.contributor_id !== value.before.contributor_id
        || value.parameters.currency !== value.before.base_currency
        || !onBehalfContextMatches(value.before) || !plan || JSON.stringify(value.after) !== JSON.stringify(plan)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'On-behalf contribution mismatch' });
    }
  }
  if (value.tool === 'create_invite'
      && (JSON.stringify(value.after) !== JSON.stringify(inviteCreationPlan(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invite creation mismatch' });
  }
  if (value.tool === 'add_dispute_note'
      && (value.parameters.dispute_id !== value.before.dispute.dispute_id
        || (value.before.member_role !== 'admin' && value.before.dispute.raised_by !== value.before.actor_member_id)
        || JSON.stringify(value.after) !== JSON.stringify(disputeNoteAfter(value.before, value.parameters)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute note mismatch' });
  }
  if (value.tool === 'reassign_task'
      && (JSON.stringify(value.parameters) !== JSON.stringify(taskReassignParametersFromSelection(value.before))
        || JSON.stringify(value.after) !== JSON.stringify(taskReassignAfter(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task reassignment mismatch' });
  }
  if (value.tool === 'archive_container'
      && (value.parameters.container_id !== value.before.container.container_id
        || JSON.stringify(value.after) !== JSON.stringify(containerArchiveAfter(value.before)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container archive mismatch' });
  }
  if (value.tool === 'update_container') {
    let consistent = false;
    try {
      const { container_id: containerId, ...fields } = value.parameters;
      consistent = containerId === value.before.container.container_id
        && JSON.stringify(value.after) !== undefined
        && JSON.stringify(value.after) === JSON.stringify(containerUpdateAfter(value.before, { container_id: containerId, ...fields }));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container update mismatch' });
  }
  if (value.tool === 'update_member') {
    let consistent = false;
    try {
      const { member_id: memberId, ...fields } = value.parameters;
      consistent = memberId === value.before.member.member_id
        && JSON.stringify(value.after) === JSON.stringify(memberUpdateAfter(value.before, { member_id: memberId, ...fields }));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member update mismatch' });
  }
  if (value.tool === 'add_participants'
      && (value.parameters.container_id !== value.before.container_id
        || value.parameters.workspace_member_id !== value.before.workspace_member_id
        || (value.parameters.money_enabled && !value.before.enable_money)
        || (value.parameters.tasks_enabled && !value.before.enable_tasks)
        || JSON.stringify(value.after) !== JSON.stringify(participantAdditionAfter(value.before, value.parameters, value.id)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant addition mismatch' });
  }
  if (value.tool === 'update_participant') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container_id
        && value.parameters.participant_id === value.before.participant.participant_id
        && JSON.stringify(value.after) === JSON.stringify(participantUpdateAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant update mismatch' });
  }
  if (value.tool === 'set_target') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container_id
        && value.parameters.participant_id === value.before.participant.participant_id
        && JSON.stringify(value.after) === JSON.stringify(targetSetAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Target mismatch' });
  }
  if (value.tool === 'complete_container') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container.container_id
        && JSON.stringify(value.after) === JSON.stringify(containerCompletionAfter(value.before, value.parameters, value.id));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container completion mismatch' });
  }
  if (value.tool === 'delete_container') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container.container_id
        && JSON.stringify(value.after) === JSON.stringify(containerDeletionAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container deletion mismatch' });
  }
  if (value.tool === 'remove_participant') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container.container_id
        && value.parameters.participant_id === value.before.participant.participant_id
        && JSON.stringify(value.after) === JSON.stringify(participantRemovalAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant removal mismatch' });
  }
  if (value.tool === 'delete_member') {
    let consistent = false;
    try {
      consistent = value.parameters.member_id === value.before.member.member_id
        && JSON.stringify(value.after) === JSON.stringify(memberDeletionAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member deletion mismatch' });
  }
  if (value.tool === 'delete_task') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container.container_id
        && value.parameters.task_id === value.before.task.task_id
        && JSON.stringify(value.after) === JSON.stringify(taskDeletionAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task deletion mismatch' });
  }
  if (value.tool === 'delete_milestone') {
    let consistent = false;
    try {
      consistent = value.parameters.milestone_id === value.before.milestone.milestone_id
        && JSON.stringify(value.after) === JSON.stringify(milestoneDeletionAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Milestone deletion mismatch' });
  }
  if (value.tool === 'override_task_status') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container.container_id
        && value.parameters.task_id === value.before.task.task_id
        && JSON.stringify(value.after) === JSON.stringify(taskStatusOverrideAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task status override mismatch' });
  }
  if (value.tool === 'override_cycle') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container_id
        && value.parameters.cycle_id === value.before.cycle.cycle_id
        && value.parameters.participant_id === (value.before.participant?.participant_id ?? null)
        && JSON.stringify(value.after) === JSON.stringify(cycleOverrideAfter(value.before, value.parameters));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cycle override mismatch' });
  }
  if (value.tool === 'add_participants_batch') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container_id
        && JSON.stringify(value.after) === JSON.stringify(participantBatchAfter(value.before, value.parameters, value.id));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant batch addition mismatch' });
  }
  if (value.tool === 'bulk_create_tasks') {
    let consistent = false;
    try {
      consistent = value.parameters.container_id === value.before.container_id
        && JSON.stringify(value.after) === JSON.stringify(taskBulkAfter(value.before, value.parameters, value.id));
    } catch { consistent = false; }
    if (!consistent) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Bulk task creation mismatch' });
  }
  if (value.tool === 'create_ledger_entry') {
    if (value.parameters.container_id !== value.before.container_id
        || value.parameters.contributor_id !== value.before.contributor_id
        || value.parameters.original_currency !== value.before.base_currency
        || value.parameters.original_amount !== value.parameters.base_amount
        || (value.parameters.cycle_id ?? null) !== (value.before.cycle_id ?? null)
        || JSON.stringify(value.after) !== JSON.stringify(selfLedgerAfter(value.parameters))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Self contribution mismatch' });
    }
  }
  if (value.tool === 'confirm_ledger_entry') {
    if (value.parameters.entry_id !== value.before.entry_id
        || value.parameters.container_id !== value.before.container_id
        || value.before.original_currency !== value.before.base_currency
        || value.before.original_amount !== value.before.base_amount
        || (isExtendedConfirmation(value.before) && !entryConfirmationExtendedConsistent(value.before))
        || JSON.stringify(value.after) !== JSON.stringify(ledgerConfirmationAfter(value.before))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger confirmation mismatch' });
    }
  }
  if (value.tool === 'create_container') {
    const { container, ...context } = value.before;
    if (value.after.container_id !== value.id
        || value.summary !== containerCreationSummary(value.parameters.container_type)
        || JSON.stringify(value.after) !== JSON.stringify(containerCreationAfter(context, value.parameters, value.id))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container creation mismatch' });
    }
  }
  if (value.tool === 'create_member') {
    const { member, ...context } = value.before;
    if (value.after.member_id !== value.id
        || JSON.stringify(value.after) !== JSON.stringify(memberCreationAfter(context, value.parameters, value.id))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member creation mismatch' });
    }
  }
});

const proposalResultSchema = z.union([
  actionResultSchema,
  notificationReadResultSchema, notificationBulkReadResultSchema, profileUpdateResultSchema, contactDeletionResultSchema,
  taskProgressResultSchema,
  taskConfirmationResultSchema,
  taskCreationResultSchema,
  raiseDisputeResultSchema,
  resolveDisputeResultSchema,
  correctionStateSchema,
  deletionResultSchema,
  proofDeletionResultSchema,
  groupCreationResultSchema,
  groupUpdateResultSchema,
  groupMembersResultSchema,
  inviteRevocationResultSchema,
  groupDeletionResultSchema,
  onBehalfResultSchema,
  inviteCreationResultSchema,
  disputeNoteResultSchema,
  containerArchiveResultSchema,
  containerUpdateResultSchema,
  memberUpdateResultSchema,
  taskReassignResultSchema,
  taskStatusOverrideResultSchema,
  containerCompletionResultSchema,
  containerDeletionResultSchema,
  participantRemovalResultSchema,
  memberDeletionResultSchema,
  taskDeletionResultSchema,
  milestoneDeletionResultSchema,
  participantAdditionRowSchema,
  participantBatchResultSchema,
  taskBulkResultSchema,
  participantUpdateResultSchema,
  targetSetResultSchema,
  cycleOverrideResultSchema,
  selfLedgerResultSchema,
  ledgerConfirmationResultSchema,
  containerCreationResultSchema,
  memberCreationResultSchema,
]);
const proposalRecordSchema = z.object({
  version: z.literal(1), scope: z.string().regex(/^[a-f0-9]{64}$/), proposal: proposalSchema,
  state: z.enum(['preparing', 'pending', 'approving', 'awaiting_confirmation', 'confirming', 'executing', 'applied', 'executed', 'rejecting', 'rejected', 'failed']),
  turnId: z.string().uuid(),
  auditIds: z.object({ proposed: z.string().uuid(), approved: z.string().uuid(), executed: z.string().uuid(), rejected: z.string().uuid(), failed: z.string().uuid(), confirmed: z.string().uuid().optional() }).strict(),
  conversationId: z.string().uuid().nullable().optional(),
  secondaryConfirmation: z.object({ token: z.string().uuid(), confirmedAt: z.string().datetime().optional() }).strict().optional(),
  result: proposalResultSchema.optional(),
}).strict().superRefine((record, ctx) => {
  const sensitive = record.proposal.tier === 4;
  if (sensitive !== Boolean(record.secondaryConfirmation) || sensitive !== Boolean(record.auditIds.confirmed)
      || sensitive !== Object.hasOwn(record, 'conversationId')
      || (!sensitive && ['awaiting_confirmation', 'confirming'].includes(record.state))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Secondary confirmation record mismatch' });
  }
  if (sensitive && record.secondaryConfirmation) {
    const confirmed = Boolean(record.secondaryConfirmation.confirmedAt);
    if ((['confirming', 'executing', 'applied', 'executed'].includes(record.state) && !confirmed)
        || (['preparing', 'pending', 'approving', 'awaiting_confirmation', 'rejecting', 'rejected'].includes(record.state) && confirmed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Secondary confirmation state mismatch' });
    }
  }
  const completed = ['applied', 'executed'].includes(record.state);
  if (completed !== Boolean(record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Proposal result state mismatch' });
    return;
  }
  if (!record.result) return;
  if (record.proposal.tool === 'mark_notification_read') {
    if (!Object.hasOwn(record.result, 'notification_id')
        || record.result.notification_id !== record.proposal.parameters.notification_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Notification result mismatch' });
    }
  } else if (record.proposal.tool === 'mark_all_notifications_read'
      && (!Object.hasOwn(record.result, 'notification_count')
        || record.result.notification_count !== record.proposal.parameters.notification_ids.length)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Notification set result mismatch' });
  } else if (record.proposal.tool === 'update_my_profile'
      && (!Object.hasOwn(record.result, 'changes')
        || JSON.stringify(record.result.changes) !== JSON.stringify(record.proposal.after))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Profile result mismatch' });
  } else if (record.proposal.tool === 'delete_contact'
      && (!Object.hasOwn(record.result, 'contact_id')
        || record.result.contact_id !== record.proposal.parameters.contact_id)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Contact result mismatch' });
  } else if (record.proposal.tool === 'update_task'
      && (!Object.hasOwn(record.result, 'task_id')
        || record.result.task_id !== record.proposal.parameters.task_id
        || record.result.container_id !== record.proposal.parameters.container_id
        || record.result.status !== record.proposal.after.status
        || record.result.completion_note !== record.proposal.after.completion_note
        || (record.result.status === 'in_progress' && record.result.completed_at !== record.proposal.before.completed_at))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task progress result mismatch' });
  } else if (record.proposal.tool === 'create_ledger_entry') {
    const result = selfLedgerResultSchema.safeParse(record.result);
    if (!result.success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Self contribution result mismatch' });
    } else {
      const { entry_id, recorded_at, ...after } = result.data;
      if (JSON.stringify(after) !== JSON.stringify(record.proposal.after)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Self contribution result mismatch' });
      }
    }
  } else if (record.proposal.tool === 'confirm_ledger_entry'
      && !ledgerConfirmationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger confirmation result mismatch' });
  } else if (record.proposal.tool === 'admin_confirm_task'
      && !taskConfirmationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task confirmation result mismatch' });
  } else if (record.proposal.tool === 'create_task'
      && !taskCreationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task creation result mismatch' });
  } else if (record.proposal.tool === 'raise_dispute'
      && !raiseDisputeResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute creation result mismatch' });
  } else if (record.proposal.tool === 'resolve_dispute'
      && !resolveDisputeResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute resolution result mismatch' });
  } else if (record.proposal.tool === 'add_correction'
      && !correctionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger correction result mismatch' });
  } else if (record.proposal.tool === 'delete_ledger_entry'
      && !deletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ledger deletion result mismatch' });
  } else if (record.proposal.tool === 'create_invite'
      && (!inviteCreationResultMatches(record.proposal, record.result) || record.result.invite_id !== record.proposal.id)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invite creation result mismatch' });
  } else if (record.proposal.tool === 'record_contribution_for_member'
      && (!onBehalfResultMatches(record.proposal, record.result) || record.result.entry_id !== record.proposal.id)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'On-behalf contribution result mismatch' });
  } else if (record.proposal.tool === 'revoke_invite'
      && !inviteRevocationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invite revocation result mismatch' });
  } else if (record.proposal.tool === 'delete_group'
      && !groupDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group deletion result mismatch' });
  } else if (record.proposal.tool === 'create_group'
      && (!groupCreationResultMatches(record.proposal, record.result) || record.result.group_id !== record.proposal.id)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group creation result mismatch' });
  } else if (record.proposal.tool === 'update_group'
      && (!groupUpdateResultMatches(record.proposal, record.result) || record.result.group_id !== record.proposal.parameters.group_id)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group update result mismatch' });
  } else if (record.proposal.tool === 'add_group_members'
      && (!groupMembersResultMatches(record.proposal, record.result))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Group member addition result mismatch' });
  } else if (record.proposal.tool === 'delete_proof'
      && !proofDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Proof removal result mismatch' });
  } else if (record.proposal.tool === 'add_dispute_note'
      && !disputeNoteResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dispute note result mismatch' });
  } else if (record.proposal.tool === 'reassign_task'
      && !taskReassignResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task reassignment result mismatch' });
  } else if (record.proposal.tool === 'archive_container'
      && !containerArchiveResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container archive result mismatch' });
  } else if (record.proposal.tool === 'update_container'
      && !containerUpdateResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container update result mismatch' });
  } else if (record.proposal.tool === 'update_member'
      && !memberUpdateResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member update result mismatch' });
  } else if (record.proposal.tool === 'update_participant'
      && !participantUpdateResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant update result mismatch' });
  } else if (record.proposal.tool === 'set_target'
      && !targetSetResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Target result mismatch' });
  } else if (record.proposal.tool === 'complete_container'
      && !containerCompletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container completion result mismatch' });
  } else if (record.proposal.tool === 'delete_container'
      && !containerDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container deletion result mismatch' });
  } else if (record.proposal.tool === 'remove_participant'
      && !participantRemovalResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant removal result mismatch' });
  } else if (record.proposal.tool === 'delete_member'
      && !memberDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member deletion result mismatch' });
  } else if (record.proposal.tool === 'delete_task'
      && !taskDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task deletion result mismatch' });
  } else if (record.proposal.tool === 'delete_milestone'
      && !milestoneDeletionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Milestone deletion result mismatch' });
  } else if (record.proposal.tool === 'override_task_status'
      && !taskStatusOverrideResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Task status override result mismatch' });
  } else if (record.proposal.tool === 'override_cycle'
      && !cycleOverrideResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cycle override result mismatch' });
  } else if (record.proposal.tool === 'bulk_create_tasks'
      && !taskBulkResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Bulk task creation result mismatch' });
  } else if (record.proposal.tool === 'add_participants_batch'
      && !participantBatchResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant batch result mismatch' });
  } else if (record.proposal.tool === 'add_participants'
      && !participantAdditionResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant addition result mismatch' });
  } else if (record.proposal.tool === 'create_container'
      && !containerCreationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container creation result mismatch' });
  } else if (record.proposal.tool === 'create_member'
      && !memberCreationResultMatches(record.proposal, record.result)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Member creation result mismatch' });
  }
});

const emptyApprovalSchema = z.object({}).strict();
const secondaryConfirmationSchema = z.object({
  confirmation: z.literal('confirm'), confirmation_token: z.string().uuid().transform((id) => id.toLowerCase()),
}).strict();
const secondaryApprovalReplySchema = z.object({
  proposal_id: z.string().uuid(), status: z.literal('awaiting_confirmation'),
  confirmation_token: z.string().uuid(), expires_at: z.string().datetime(),
}).strict();
const proposalIdSchema = z.string().uuid().transform((id) => id.toLowerCase());
const incompleteStatuses = ['pending', 'expired', 'approval_pending', 'indeterminate', 'rejection_pending', 'rejected', 'failed'];

const commonStatusFields = {
  proposal_id: z.string().uuid(), expires_at: z.string().datetime(), checked_at: z.string().datetime(),
};
const singleStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('mark_notification_read'), notification_id: z.string().uuid(),
}).strict();
const bulkStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('mark_all_notifications_read'),
  notification_count: z.number().int().positive().max(MAX_BULK_NOTIFICATION_IDS),
}).strict();
const profileStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('update_my_profile'),
  profile_fields: z.array(profileFieldSchema).min(1).max(PROFILE_UPDATE_FIELDS.length)
    .refine((fields) => new Set(fields).size === fields.length),
}).strict();
const contactStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_contact'), contact_id: z.string().uuid(),
}).strict();
const taskStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('update_task'),
  task_id: z.string().uuid(), container_id: z.string().uuid(),
}).strict();
const taskConfirmationStatusFields = taskStatusFields.extend({ tool: z.literal('admin_confirm_task') });
const taskCreationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('create_task'), task_id: z.string().uuid(),
  container_id: z.string().uuid(), assigned_to: z.string().uuid().nullable(),
}).strict();
const raiseDisputeStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('raise_dispute'), container_id: z.string().uuid(), entry_id: z.string().uuid(),
}).strict();
const resolveDisputeStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('resolve_dispute'), dispute_id: z.string().uuid(),
  container_id: z.string().uuid(), entry_id: z.string().uuid(),
}).strict();
const correctionStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('add_correction'),
  container_id: z.string().uuid(), source_entry_id: z.string().uuid(),
}).strict();
const deletionStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_ledger_entry'),
  container_id: z.string().uuid(), entry_id: z.string().uuid(),
}).strict();
const proofDeletionStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_proof'),
  container_id: z.string().uuid(), entry_id: z.string().uuid(), proof_index: z.number().int().min(0).max(9),
}).strict();
const groupCreationStatusFields = z.object({ ...commonStatusFields, tool: z.literal('create_group'), group_id: z.string().uuid() }).strict();
const groupUpdateStatusFields = z.object({ ...commonStatusFields, tool: z.literal('update_group'), group_id: z.string().uuid() }).strict();
const groupMembersStatusFields = z.object({ ...commonStatusFields, tool: z.literal('add_group_members'), group_id: z.string().uuid() }).strict();
const inviteCreationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('create_invite'), invite_id: z.string().uuid(),
}).strict();
const onBehalfStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('record_contribution_for_member'),
  container_id: z.string().uuid(), contributor_id: z.string().uuid(),
}).strict();
const inviteRevocationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('revoke_invite'), invite_id: z.string().uuid(),
}).strict();
const groupDeletionStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_group'), group_id: z.string().uuid(),
}).strict();
const disputeNoteStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('add_dispute_note'), dispute_id: z.string().uuid(),
}).strict();
const taskReassignStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('reassign_task'), task_id: z.string().uuid(),
}).strict();
const containerArchiveStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('archive_container'), container_id: z.string().uuid(),
}).strict();
const containerUpdateStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('update_container'), container_id: z.string().uuid(),
}).strict();
const memberUpdateStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('update_member'), member_id: z.string().uuid(),
}).strict();
const participantAdditionStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('add_participants'),
  participant_id: z.string().uuid(), container_id: z.string().uuid(), workspace_member_id: z.string().uuid(),
}).strict();
const participantUpdateStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('update_participant'), container_id: z.string().uuid(), participant_id: z.string().uuid(),
}).strict();
const targetSetStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('set_target'), container_id: z.string().uuid(), participant_id: z.string().uuid(),
}).strict();
const completeContainerStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('complete_container'), container_id: z.string().uuid(),
}).strict();
const deleteContainerStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_container'), container_id: z.string().uuid(),
}).strict();
const removeParticipantStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('remove_participant'), container_id: z.string().uuid(), participant_id: z.string().uuid(),
}).strict();
const deleteTaskStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_task'), container_id: z.string().uuid(), task_id: z.string().uuid(),
}).strict();
const deleteMilestoneStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_milestone'), milestone_id: z.string().uuid(),
}).strict();
const deleteMemberStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('delete_member'), member_id: z.string().uuid(),
}).strict();
const overrideTaskStatusStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('override_task_status'), container_id: z.string().uuid(), task_id: z.string().uuid(),
}).strict();
const overrideCycleStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('override_cycle'), container_id: z.string().uuid(), cycle_id: z.string().uuid(),
  participant_id: z.string().uuid().nullable(),
}).strict();
const participantBatchStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('add_participants_batch'), container_id: z.string().uuid(),
  participant_ids: z.array(z.string().uuid()).min(1).max(10), workspace_member_ids: z.array(z.string().uuid()).min(1).max(10),
}).strict();
const taskBulkStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('bulk_create_tasks'), container_id: z.string().uuid(),
  task_ids: z.array(z.string().uuid()).min(1).max(TASK_BULK_MAX),
}).strict();
const selfLedgerStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('create_ledger_entry'),
  container_id: z.string().uuid(), contributor_id: z.string().uuid(),
  cycle_id: z.string().uuid().optional(),
}).strict();
const ledgerConfirmationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('confirm_ledger_entry'),
  container_id: z.string().uuid(), entry_id: z.string().uuid(),
}).strict();
const containerCreationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('create_container'), container_id: z.string().uuid(),
}).strict();
const memberCreationStatusFields = z.object({
  ...commonStatusFields, tool: z.literal('create_member'), member_id: z.string().uuid(),
}).strict();
const actionStatusFields = z.object({
  ...commonStatusFields, tool: z.enum(ACTION_NAMES), target_id: z.string().uuid(),
}).strict();
const proposalStatusSchema = z.union([
  ...incompleteStatuses.map((status) => actionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => actionStatusFields.extend({
    status: z.literal(status), result: actionResultSchema,
  }).refine((value) => value.tool === value.result.action, 'Action receipt mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => resolveDisputeStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => resolveDisputeStatusFields.extend({
    status: z.literal(status), result: resolveDisputeResultSchema,
  }).refine((value) => value.dispute_id === value.result.dispute.dispute_id
      && value.entry_id === value.result.entry.entry_id
      && value.entry_id === value.result.dispute.ledger_entry_id
      && value.container_id === value.result.entry.container_id
      && value.result.dispute.workspace_id === value.result.entry.workspace_id
      && value.result.dispute.raised_by === value.result.entry.contributor_id,
  'Dispute resolution receipt target mismatch')),
  ...incompleteStatuses.map((status) => taskReassignStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => taskReassignStatusFields.extend({
    status: z.literal(status), result: taskReassignResultSchema,
  }).refine((value) => value.task_id === value.result.task_id, 'Task reassignment receipt target mismatch')),
  ...incompleteStatuses.map((status) => containerArchiveStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => containerArchiveStatusFields.extend({
    status: z.literal(status), result: containerArchiveResultSchema,
  }).refine((value) => value.container_id === value.result.container_id, 'Container archive receipt target mismatch')),
  ...incompleteStatuses.map((status) => containerUpdateStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => containerUpdateStatusFields.extend({
    status: z.literal(status), result: containerUpdateResultSchema,
  }).refine((value) => value.container_id === value.result.container_id, 'Container update receipt target mismatch')),
  ...incompleteStatuses.map((status) => memberUpdateStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => memberUpdateStatusFields.extend({
    status: z.literal(status), result: memberUpdateResultSchema,
  }).refine((value) => value.member_id === value.result.member_id, 'Member update receipt target mismatch')),
  ...incompleteStatuses.map((status) => disputeNoteStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => disputeNoteStatusFields.extend({
    status: z.literal(status), result: disputeNoteResultSchema,
  }).refine((value) => value.dispute_id === value.result.dispute_id, 'Dispute note receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => raiseDisputeStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => raiseDisputeStatusFields.extend({
    status: z.literal(status), result: raiseDisputeResultSchema,
  }).refine((value) => value.entry_id === value.result.entry.entry_id
      && value.entry_id === value.result.dispute.ledger_entry_id
      && value.container_id === value.result.entry.container_id
      && value.result.dispute.workspace_id === value.result.entry.workspace_id
      && value.result.dispute.raised_by === value.result.entry.contributor_id,
  'Dispute creation receipt target mismatch')),
  ...incompleteStatuses.map((status) => singleStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => singleStatusFields.extend({ status: z.literal(status), result: notificationReadResultSchema })),
  ...incompleteStatuses.map((status) => bulkStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => bulkStatusFields.extend({ status: z.literal(status), result: notificationBulkReadResultSchema })),
  ...incompleteStatuses.map((status) => profileStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => profileStatusFields.extend({ status: z.literal(status), result: profileUpdateResultSchema })),
  ...incompleteStatuses.map((status) => contactStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => contactStatusFields.extend({ status: z.literal(status), result: contactDeletionResultSchema })),
  ...incompleteStatuses.map((status) => taskStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => taskStatusFields.extend({ status: z.literal(status), result: taskProgressResultSchema })),
  ...incompleteStatuses.map((status) => taskConfirmationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => taskConfirmationStatusFields.extend({
    status: z.literal(status), result: taskConfirmationResultSchema,
  }).refine((value) => value.task_id === value.result.task_id && value.container_id === value.result.container_id,
    'Task confirmation receipt target mismatch')),
  ...incompleteStatuses.map((status) => taskCreationStatusFields.extend({ status: z.literal(status) })
    .refine((value) => value.task_id === value.proposal_id, 'Task creation receipt ID mismatch')),
  ...['audit_pending', 'executed'].map((status) => taskCreationStatusFields.extend({
    status: z.literal(status), result: taskCreationResultSchema,
  }).refine((value) => value.task_id === value.proposal_id && value.task_id === value.result.task_id
      && value.container_id === value.result.container_id && value.assigned_to === value.result.assigned_to,
  'Task creation receipt target mismatch')),
  ...incompleteStatuses.map((status) => participantAdditionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => participantAdditionStatusFields.extend({
    status: z.literal(status), result: participantAdditionRowSchema,
  }).refine((value) => value.participant_id === value.proposal_id && value.participant_id === value.result.participant_id
      && value.container_id === value.result.container_id && value.workspace_member_id === value.result.workspace_member_id,
  'Participant addition receipt target mismatch')),
  ...incompleteStatuses.map((status) => participantUpdateStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => participantUpdateStatusFields.extend({
    status: z.literal(status), result: participantUpdateResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.participant_id === value.result.participant_id,
  'Participant update receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => targetSetStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => targetSetStatusFields.extend({
    status: z.literal(status), result: targetSetResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.participant_id === value.result.participant_id,
  'Target receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => completeContainerStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => completeContainerStatusFields.extend({
    status: z.literal(status), result: containerCompletionResultSchema,
  }).refine((value) => value.container_id === value.result.container_id, 'Container completion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => deleteContainerStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => deleteContainerStatusFields.extend({
    status: z.literal(status), result: containerDeletionResultSchema,
  }).refine((value) => value.container_id === value.result.container_id, 'Container deletion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => removeParticipantStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => removeParticipantStatusFields.extend({
    status: z.literal(status), result: participantRemovalResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.participant_id === value.result.participant_id,
    'Participant removal receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => deleteMemberStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => deleteMemberStatusFields.extend({
    status: z.literal(status), result: memberDeletionResultSchema,
  }).refine((value) => value.member_id === value.result.member_id, 'Member deletion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => deleteTaskStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => deleteTaskStatusFields.extend({
    status: z.literal(status), result: taskDeletionResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.task_id === value.result.task_id,
    'Task deletion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => deleteMilestoneStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => deleteMilestoneStatusFields.extend({
    status: z.literal(status), result: milestoneDeletionResultSchema,
  }).refine((value) => value.milestone_id === value.result.milestone_id, 'Milestone deletion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => overrideTaskStatusStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => overrideTaskStatusStatusFields.extend({
    status: z.literal(status), result: taskStatusOverrideResultSchema,
  }).refine((value) => value.container_id === value.result.task.container_id && value.task_id === value.result.task.task_id,
  'Task status override receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => overrideCycleStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => overrideCycleStatusFields.extend({
    status: z.literal(status), result: cycleOverrideResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.cycle_id === value.result.cycle_id
      && value.participant_id === value.result.participant_id,
  'Cycle override receipt target mismatch')),
  ...incompleteStatuses.map((status) => participantBatchStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => participantBatchStatusFields.extend({
    status: z.literal(status), result: participantBatchResultSchema,
  }).refine((value) => value.participant_ids.every((id, index) => id === value.result.participants[index]?.participant_id)
      && value.workspace_member_ids.every((id, index) => id === value.result.participants[index]?.workspace_member_id)
      && value.participant_ids.length === value.result.participants.length
      && value.workspace_member_ids.length === value.result.participants.length
      && value.result.participants.every((row) => row.container_id === value.container_id),
  'Participant batch receipt target mismatch')),
  ...incompleteStatuses.map((status) => taskBulkStatusFields.extend({ status: z.literal(status) })
    .refine((value) => value.task_ids.every((id, index) => id === taskBulkId(value.proposal_id, index)),
      'Bulk task creation receipt ID mismatch')),
  ...['audit_pending', 'executed'].map((status) => taskBulkStatusFields.extend({
    status: z.literal(status), result: taskBulkResultSchema,
  }).refine((value) => value.task_ids.length === value.result.tasks.length
      && value.task_ids.every((id, index) => id === taskBulkId(value.proposal_id, index) && id === value.result.tasks[index]?.task_id)
      && value.result.tasks.every((row) => row.container_id === value.container_id),
  'Bulk task creation receipt target mismatch')),
  ...incompleteStatuses.map((status) => selfLedgerStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => selfLedgerStatusFields.extend({ status: z.literal(status), result: selfLedgerResultSchema })),
  ...incompleteStatuses.map((status) => ledgerConfirmationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => ledgerConfirmationStatusFields.extend({
    status: z.literal(status), result: ledgerConfirmationResultSchema,
  }).refine((value) => value.entry_id === value.result.entry_id && value.container_id === value.result.container_id,
    'Ledger confirmation receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => correctionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => correctionStatusFields.extend({
    status: z.literal(status), result: correctionStateSchema,
  }).refine((value) => value.source_entry_id === value.result.corrects_entry_id
      && value.container_id === value.result.container_id,
  'Ledger correction receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => deletionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => deletionStatusFields.extend({
    status: z.literal(status), result: deletionResultSchema,
  }).refine((value) => value.entry_id === value.result.entry_id && value.container_id === value.result.container_id,
  'Ledger deletion receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => proofDeletionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => proofDeletionStatusFields.extend({
    status: z.literal(status), result: proofDeletionResultSchema,
  }).refine((value) => value.entry_id === value.result.entry_id && value.container_id === value.result.container_id
      && value.proof_index === value.result.removed_proof_index,
  'Proof removal receipt target mismatch')),
  ...incompleteStatuses.map((status) => inviteCreationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => inviteCreationStatusFields.extend({
    status: z.literal(status), result: inviteCreationResultSchema,
  }).refine((value) => value.invite_id === value.result.invite_id, 'Invite creation receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => onBehalfStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => onBehalfStatusFields.extend({
    status: z.literal(status), result: onBehalfResultSchema,
  }).refine((value) => value.container_id === value.result.container_id && value.contributor_id === value.result.contributor_id,
  'On-behalf contribution receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => inviteRevocationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => inviteRevocationStatusFields.extend({
    status: z.literal(status), result: inviteRevocationResultSchema,
  }).refine((value) => value.invite_id === value.result.invite_id, 'Invite revocation receipt target mismatch')),
  ...[...incompleteStatuses, 'awaiting_confirmation', 'confirmation_pending']
    .map((status) => groupDeletionStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => groupDeletionStatusFields.extend({
    status: z.literal(status), result: groupDeletionResultSchema,
  }).refine((value) => value.group_id === value.result.group_id, 'Group deletion receipt target mismatch')),
  ...incompleteStatuses.map((status) => groupCreationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => groupCreationStatusFields.extend({
    status: z.literal(status), result: groupCreationResultSchema,
  }).refine((value) => value.group_id === value.result.group_id, 'Group creation receipt target mismatch')),
  ...incompleteStatuses.map((status) => groupUpdateStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => groupUpdateStatusFields.extend({
    status: z.literal(status), result: groupUpdateResultSchema,
  }).refine((value) => value.group_id === value.result.group_id, 'Group update receipt target mismatch')),
  ...incompleteStatuses.map((status) => groupMembersStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => groupMembersStatusFields.extend({
    status: z.literal(status), result: groupMembersResultSchema,
  }).refine((value) => value.group_id === value.result.group_id, 'Group member addition receipt target mismatch')),
  ...incompleteStatuses.map((status) => containerCreationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => containerCreationStatusFields.extend({
    status: z.literal(status), result: containerCreationResultSchema,
  }).refine((value) => value.container_id === value.result.container_id,
    'Container creation receipt target mismatch')),
  ...incompleteStatuses.map((status) => memberCreationStatusFields.extend({ status: z.literal(status) })),
  ...['audit_pending', 'executed'].map((status) => memberCreationStatusFields.extend({
    status: z.literal(status), result: memberCreationResultSchema,
  }).refine((value) => value.member_id === value.proposal_id && value.member_id === value.result.member_id,
    'Member creation receipt target mismatch')),
]);

// A missing record never inherits a result or target from historical data.
const unavailableReceiptSchema = z.object({
  proposal_id: z.string().uuid(), status: z.literal('unavailable'), checked_at: z.string().datetime(),
}).strict();
const actionReceiptsSchema = z.array(z.union([proposalStatusSchema, unavailableReceiptSchema]))
  .max(PROPOSAL_LIMITS.receiptBatch).refine((items) => new Set(items.map((item) => item.proposal_id)).size === items.length);
const proposalReferencesSchema = z.array(proposalSchema).max(PROPOSAL_LIMITS.receiptBatch)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length);
const proposedToolResultSchema = z.object({
  kind: z.literal('untrusted_tool_result'),
  data: z.object({ status: z.literal('proposed'), proposal: proposalSchema }).strict(),
}).strict();

module.exports = {
  taskReassignTargetSchema, taskReassignContextSchema, taskReassignArgumentsSchema, taskReassignParametersSchema,
  taskReassignAfterSchema, taskReassignResultSchema, taskReassignParametersFromSelection, taskReassignAfter,
  taskReassignResultMatches, TASK_REASSIGN_SUMMARY,
  containerArchiveTargetSchema, containerArchiveContextSchema, containerArchiveArgumentsSchema,
  containerArchiveParametersSchema, containerArchiveAfterSchema, containerArchiveResultSchema,
  containerArchiveAfter, containerArchiveResultMatches, CONTAINER_ARCHIVE_SUMMARY,
  containerUpdateTargetSchema, containerUpdateContextSchema, containerUpdateArgumentsSchema,
  containerUpdateParametersSchema, containerUpdateAfterSchema, containerUpdateResultSchema,
  containerUpdateParametersFromArgs, containerUpdateAfter, containerUpdateResultMatches, CONTAINER_UPDATE_SUMMARY,
  memberUpdateTargetSchema, memberUpdateContextSchema, memberUpdateArgumentsSchema,
  memberUpdateParametersSchema, memberUpdateAfterSchema, memberUpdateResultSchema,
  memberUpdateParametersFromArgs, memberUpdateAfter, memberUpdateResultMatches, MEMBER_UPDATE_SUMMARY,
  participantBatchTargetSchema, participantBatchContextSchema, participantBatchArgumentsSchema,
  participantBatchParametersSchema, participantBatchAfterSchema, participantBatchResultSchema,
  participantBatchParametersFromArgs, participantBatchAfter, participantBatchResultMatches, PARTICIPANT_BATCH_SUMMARY,
  taskBulkTargetSchema, taskBulkContextSchema, taskBulkArgumentsSchema, taskBulkParametersSchema,
  taskBulkAfterSchema, taskBulkResultSchema, taskBulkParametersFromArgs, taskBulkAfter, taskBulkResultMatches, TASK_BULK_SUMMARY,
  participantUpdateTargetSchema, participantUpdateContextSchema, participantUpdateArgumentsSchema,
  participantUpdateParametersSchema, participantUpdateAfterSchema, participantUpdateResultSchema,
  participantUpdateParametersFromArgs, participantUpdateAfter, participantUpdateResultMatches, PARTICIPANT_UPDATE_SUMMARY,
  targetSetSelectionSchema, targetSetContextSchema, targetSetArgumentsSchema, targetSetParametersSchema,
  targetSetAfterSchema, targetSetResultSchema, targetSetParametersFromArgs, targetSetAfter, targetSetResultMatches, TARGET_SET_SUMMARY,
  cycleOverrideSelectionSchema, cycleOverrideContextSchema, cycleOverrideArgumentsSchema, cycleOverrideParametersSchema,
  cycleOverrideAfterSchema, cycleOverrideResultSchema, cycleOverrideParametersFromArgs, cycleOverrideAfter, cycleOverrideResultMatches,
  CYCLE_OVERRIDE_SUMMARY,
  taskStatusOverrideSelectionSchema, taskStatusOverrideContextSchema, taskStatusOverrideArgumentsSchema, taskStatusOverrideParametersSchema,
  taskStatusOverrideAfterSchema, taskStatusOverrideResultSchema, taskStatusOverrideParametersFromArgs, taskStatusOverrideAfter,
  taskStatusOverrideResultMatches, TASK_STATUS_OVERRIDE_SUMMARY,
  containerCompletionTargetSchema, containerCompletionContextSchema, containerCompletionArgumentsSchema, containerCompletionParametersSchema,
  containerCompletionAfterSchema, containerCompletionResultSchema, containerCompletionParametersFromArgs, containerCompletionAfter,
  containerCompletionResultMatches, CONTAINER_COMPLETION_SUMMARY,
  containerDeletionTargetSchema, containerDeletionContextSchema, containerDeletionArgumentsSchema, containerDeletionParametersSchema,
  containerDeletionAfterSchema, containerDeletionResultSchema, containerDeletionParametersFromArgs, containerDeletionAfter,
  containerDeletionResultMatches, CONTAINER_DELETION_SUMMARY,
  participantRemovalTargetSchema, participantRemovalContextSchema, participantRemovalArgumentsSchema, participantRemovalParametersSchema,
  participantRemovalAfterSchema, participantRemovalResultSchema, participantRemovalParametersFromArgs, participantRemovalAfter,
  participantRemovalResultMatches, PARTICIPANT_REMOVAL_SUMMARY,
  memberDeletionTargetSchema, memberDeletionContextSchema, memberDeletionArgumentsSchema, memberDeletionParametersSchema,
  memberDeletionAfterSchema, memberDeletionResultSchema, memberDeletionParametersFromArgs, memberDeletionAfter,
  memberDeletionResultMatches, MEMBER_DELETION_SUMMARY,
  taskDeletionTargetSchema, taskDeletionContextSchema, taskDeletionArgumentsSchema, taskDeletionParametersSchema,
  taskDeletionAfterSchema, taskDeletionResultSchema, taskDeletionParametersFromArgs, taskDeletionAfter,
  taskDeletionResultMatches, TASK_DELETION_SUMMARY,
  milestoneDeletionTargetSchema, milestoneDeletionContextSchema, milestoneDeletionArgumentsSchema, milestoneDeletionParametersSchema,
  milestoneDeletionAfterSchema, milestoneDeletionResultSchema, milestoneDeletionParametersFromArgs, milestoneDeletionAfter,
  milestoneDeletionResultMatches, MILESTONE_DELETION_SUMMARY,
  disputeNoteTargetSchema, disputeNoteDataSchema, disputeNoteContextSchema,
  disputeNoteArgumentsSchema, disputeNoteParametersSchema, disputeNoteAfterSchema, disputeNoteResultSchema,
  disputeNoteParametersFromArgs, disputeNoteAfter, disputeNoteResultMatches, DISPUTE_NOTE_SUMMARY,
  correctionTargetSchema, correctionDataSchema, correctionContextSchema, correctionPlanSchema,
  correctionStateSchema, correctionParametersSchema, correctionContextMatches,
  correctionParametersFromArgs, correctionPlan, correctionResultMatches, CORRECTION_SUMMARY,
  deletionTargetSchema, deletionArgumentsSchema, deletionContextSchema, deletionPlanSchema,
  deletionResultSchema, deletionContextMatches, deletionParametersFromSelection, deletionPlan,
  deletionResultMatches, DELETE_ENTRY_SUMMARY,
  proofDeletionTargetSchema, proofDeletionArgumentsSchema, proofDeletionContextSchema, proofDeletionPlanSchema,
  proofDeletionResultSchema, proofDeletionContextMatches, proofDeletionParametersFromSelection, proofDeletionPlan,
  proofDeletionResultMatches, DELETE_PROOF_SUMMARY,
  GROUP_MEMBER_LIMIT, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema,
  createGroupArgumentsSchema, updateGroupArgumentsSchema, addGroupMembersArgumentsSchema,
  groupCreationContextSchema, groupContextSchema, groupMembersContextSchema, groupCreationParameters,
  groupCreationContextMatches, groupUpdateParametersSchema, groupMembersParameters, groupMembersContextMatches,
  groupCreationPlan, groupUpdatePlan, groupMembersPlan,
  CREATE_GROUP_SUMMARY, UPDATE_GROUP_SUMMARY, ADD_GROUP_MEMBERS_SUMMARY,
  groupCreationResultSchema, groupUpdateResultSchema, groupMembersResultSchema,
  groupCreationResultMatches, groupUpdateResultMatches, groupMembersResultMatches,
  groupDeletionPlanSchema, groupDeletionResultSchema, groupDeletionPlan, groupDeletionParametersFromSelection,
  groupDeletionResultMatches, DELETE_GROUP_SUMMARY,
  inviteTargetSchema, inviteRevocationArgumentsSchema, inviteRevocationContextSchema, inviteRevocationPlanSchema,
  inviteRevocationResultSchema, inviteRevocationParametersFromSelection, inviteRevocationPlan,
  inviteRevocationContextMatches, inviteRevocationResultMatches, REVOKE_INVITE_SUMMARY,
  onBehalfTargetSchema, onBehalfArgumentsSchema, onBehalfContextSchema, onBehalfParametersSchema, onBehalfPlanSchema,
  onBehalfResultSchema, onBehalfContextMatches, onBehalfParametersFromArgs, onBehalfPlan, onBehalfResultMatches,
  RECORD_FOR_MEMBER_SUMMARY,
  inviteCreationTargetSchema, inviteCreationArgumentsSchema, inviteCreationContextSchema, inviteCreationPlanSchema,
  inviteCreationResultSchema, inviteCreationPlan, inviteCreationResultMatches, CREATE_INVITE_SUMMARY,
  resolveDisputeTargetSchema, resolveDisputeDataSchema, resolveDisputeContextSchema,
  resolveDisputeArgumentsSchema, resolveDisputeParametersSchema, resolveDisputeAfterSchema, resolveDisputeResultSchema,
  resolveDisputeParametersFromArgs, resolveDisputeAfter, resolveDisputeResultMatches, DISPUTE_RESOLVE_SUMMARY,
  raiseDisputeTargetSchema, raiseDisputeDataSchema, raiseDisputeContextSchema,
  raiseDisputeArgumentsSchema, raiseDisputeParametersSchema, raiseDisputeAfterSchema, raiseDisputeResultSchema,
  raiseDisputeParametersFromArgs, raiseDisputeAfter, raiseDisputeResultMatches,
  DISPUTE_RAISE_SUMMARY, SECONDARY_CONFIRMATION, secondaryConfirmationSchema, secondaryApprovalReplySchema,
  PROPOSAL_LIMITS,
  notificationSnapshotSchema,
  notificationRowSchema,
  notificationReadResultSchema,
  notificationIdsSchema,
  notificationBulkSelectionSchema,
  notificationBulkReadResultSchema,
  PROFILE_UPDATE_FIELDS,
  profileFieldSchema,
  profileUpdateParametersSchema,
  profileBeforeSchema,
  profileUpdateResultSchema,
  contactSnapshotSchema,
  contactDeletionResultSchema,
  taskTargetSchema,
  taskSnapshotSchema,
  taskProgressSnapshotSchema,
  taskProgressParametersSchema,
  taskProgressResultSchema,
  taskProposalSummary,
  taskConfirmationContextSchema,
  taskConfirmationArgumentsSchema,
  taskConfirmationAfterSchema,
  taskConfirmationResultSchema,
  taskConfirmationAfter,
  taskConfirmationResultMatches,
  TASK_CONFIRMATION_SUMMARY,
  taskCreationTargetSchema,
  taskCreationDataSchema,
  taskCreationContextSchema,
  taskCreationArgumentsSchema,
  taskCreationAfterSchema,
  taskCreationResultSchema,
  taskCreationParametersFromArgs,
  taskCreationAfter,
  taskCreationResultMatches,
  TASK_CREATION_SUMMARY,
  participantAdditionTargetSchema,
  participantAdditionDataSchema,
  participantAdditionContextSchema,
  participantAdditionArgumentsSchema,
  participantAdditionRowSchema,
  participantAdditionParametersFromArgs,
  participantAdditionAfter,
  participantAdditionResultMatches,
  PARTICIPANT_ADDITION_SUMMARY,
  selfLedgerContextSchema,
  selfLedgerArgumentsSchema,
  selfLedgerParametersSchema,
  selfLedgerResultSchema,
  selfLedgerParametersFromArgs,
  selfLedgerAfter,
  SELF_LEDGER_SUMMARY,
  SELF_LEDGER_RECURRING_SUMMARY,
  selfLedgerRecurringParametersSchema,
  selfLedgerAnyContextSchema,
  entryConfirmationContextSchema,
  ledgerConfirmationTargetSchema,
  ledgerConfirmationArgumentsSchema,
  ledgerConfirmationAfterSchema,
  ledgerConfirmationResultSchema,
  ledgerConfirmationLegacyResultSchema,
  ledgerConfirmationExtendedResultSchema,
  entryConfirmationAnyContextSchema,
  LEDGER_CONFIRMATION_EXTENDED_SUMMARY,
  ledgerConfirmationAfter,
  ledgerConfirmationResultMatches,
  LEDGER_CONFIRMATION_SUMMARY,
  containerCreationContextSchema,
  containerCreationArgumentsSchema,
  containerCreationBeforeSchema,
  containerCreationAfterSchema,
  containerCreationResultSchema,
  containerCreationParametersFromArgs,
  containerCreationAfter,
  containerCreationResultMatches,
  CONTAINER_CREATION_SUMMARY,
  RECURRING_CONTAINER_CREATION_SUMMARY,
  containerCreationSummary,
  memberCreationContextSchema,
  memberCreationArgumentsSchema,
  memberCreationBeforeSchema,
  memberCreationAfterSchema,
  memberCreationResultSchema,
  memberCreationParametersFromArgs,
  memberCreationAfter,
  memberCreationResultMatches,
  MEMBER_CREATION_SUMMARY,
  profileProposalSummary,
  proposalSchema,
  proposalRecordSchema,
  emptyApprovalSchema,
  proposalIdSchema,
  proposalStatusSchema,
  actionReceiptsSchema,
  proposalReferencesSchema,
  proposedToolResultSchema,
};
