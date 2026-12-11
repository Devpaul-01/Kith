const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// delete_milestone removes ONE milestone exactly like the ordinary admin route's soft delete:
//  - only deleted_at is set; the row, its stored photos and the files in storage stay as they are (nothing is
//    hard-deleted and no file is removed), and the milestone is simply hidden from the timeline and dashboard;
//  - containers (including a completed container whose completion created this milestone), notifications and
//    everything else are untouched and nobody is notified.
// The reviewed snapshot comes from the existing milestone detail read (metadata only: title, description, date,
// type and timestamps), so no photo or file information is available, or claimed, here. milestones has a
// BEFORE UPDATE trigger that sets updated_at from the database clock, so updated_at is only required to move
// forward; deleted_at is ours and must match the execution time exactly.
const MILESTONE_DELETION_SUMMARY = 'Delete the selected milestone.';
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const milestoneType = z.enum(['birth', 'graduation', 'wedding', 'death', 'migration', 'achievement', 'custom']);
const milestoneDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const title = z.string().min(1).max(500);

// The milestone is the explicit client selection; the model supplies nothing.
const milestoneDeletionTargetSchema = z.object({ milestone_id: lowered }).strict();
const milestoneDeletionArgumentsSchema = z.object({}).strict();
const milestoneDeletionCallerSchema = z.object({ workspaceId: uuid, milestoneId: uuid, callerId: uuid, userId: uuid }).strict();

// The description is deliberately not part of the card (it is user text of up to 2000 characters); any edit to it
// moves updated_at, so a changed milestone still makes the card stale.
const milestoneDeletionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  milestone: z.object({
    milestone_id: uuid, title, milestone_date: milestoneDate, milestone_type: milestoneType, created_at: timestamp, updated_at: timestamp,
  }).strict(),
}).strict();
// What the existing metadata-only detail read returns; unknown columns are stripped.
const milestoneDeletionReadRowSchema = z.object({
  id: uuid, title, description: z.string().nullable().optional(), milestone_date: milestoneDate, milestone_type: milestoneType,
  created_at: timestamp, updated_at: timestamp,
}).strip();
// What the conditional update returns.
const milestoneDeletionUpdatedRowSchema = z.object({
  id: uuid, workspace_id: uuid, deleted_at: timestamp, updated_at: timestamp,
}).strip();

const milestoneDeletionParametersSchema = z.object({ milestone_id: uuid }).strict();

const afterMilestoneSchema = z.object({
  milestone_id: uuid, title, milestone_date: milestoneDate, milestone_type: milestoneType,
  milestone_record: z.literal('deleted'), deleted_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
}).strict();
const afterEffectsSchema = z.object({
  deletion: z.literal('soft_delete'), hard_delete: z.literal('not_performed'),
  visibility: z.literal('hidden_from_timeline_and_dashboard'), photos: z.literal('left_in_place'),
  containers: z.literal('unchanged'), notification: z.literal('none'), audit_history: z.literal('preserved'),
}).strict();
const milestoneDeletionAfterSchema = z.object({ milestone: afterMilestoneSchema, effects: afterEffectsSchema }).strict();

const milestoneDeletionResultSchema = z.object({ milestone_id: uuid, deleted_at: timestamp, updated_at: timestamp }).strict();
const reviewedMilestoneDeletionSchema = z.object({
  userId: uuid, proposalId: uuid, expected: milestoneDeletionContextSchema, parameters: milestoneDeletionParametersSchema,
}).strict();

function milestoneDeletionParametersFromArgs(contextInput, argsInput) {
  const context = milestoneDeletionContextSchema.parse(contextInput);
  milestoneDeletionArgumentsSchema.parse(argsInput);
  return milestoneDeletionParametersSchema.parse({ milestone_id: context.milestone.milestone_id });
}

/** The exact card: the soft delete and everything deliberately left as it is. */
function milestoneDeletionAfter(contextInput, parametersInput) {
  const context = milestoneDeletionContextSchema.parse(contextInput);
  const parameters = milestoneDeletionParametersSchema.parse(parametersInput);
  if (parameters.milestone_id !== context.milestone.milestone_id) {
    throw new ValidationError('The parameters do not match the selected milestone');
  }
  const { milestone } = context;
  return milestoneDeletionAfterSchema.parse({
    milestone: { milestone_id: milestone.milestone_id, title: milestone.title, milestone_date: milestone.milestone_date,
      milestone_type: milestone.milestone_type, milestone_record: 'deleted', deleted_at: 'on_approval', updated_at: 'on_approval' },
    effects: { deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_timeline_and_dashboard',
      photos: 'left_in_place', containers: 'unchanged', notification: 'none', audit_history: 'preserved' },
  });
}

/** A result is certified only when it names the reviewed milestone. */
function milestoneDeletionResultMatches(proposal, resultInput) {
  const result = milestoneDeletionResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  return result.data.milestone_id === proposal.after.milestone.milestone_id && result.data.milestone_id === proposal.parameters.milestone_id;
}

module.exports = {
  MILESTONE_DELETION_SUMMARY, milestoneDeletionTargetSchema, milestoneDeletionArgumentsSchema, milestoneDeletionCallerSchema,
  milestoneDeletionContextSchema, milestoneDeletionReadRowSchema, milestoneDeletionUpdatedRowSchema, milestoneDeletionParametersSchema,
  milestoneDeletionAfterSchema, milestoneDeletionResultSchema, reviewedMilestoneDeletionSchema, milestoneDeletionParametersFromArgs,
  milestoneDeletionAfter, milestoneDeletionResultMatches,
};
