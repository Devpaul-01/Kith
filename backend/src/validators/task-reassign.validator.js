const { z } = require('zod');
const { taskCreationAssigneeSchema } = require('./task-creation.validator');

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const lowered = uuid.transform((id) => id.toLowerCase());

// The new assignee is part of the explicit selection (a member the user chose);
// the model never supplies it. Unassigning is not supported by the agent.
const taskReassignTargetSchema = z.object({ container_id: lowered, task_id: lowered, assignee_id: lowered }).strict();
const taskReassignCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, taskId: uuid, assigneeId: uuid, callerId: uuid, userId: uuid,
}).strict();

// Only an unstarted, unconfirmed task can be reassigned, matching the ordinary route
// (in_progress and completed are refused) plus the admin confirmation lifecycle.
const reassignableTaskSchema = z.object({
  task_id: uuid, title: z.string().min(1).max(200), status: z.enum(['pending', 'overdue']),
  assigned_to: uuid.nullable(), updated_at: timestamp,
}).strict();
const taskReassignContainerSchema = z.object({
  container_id: uuid, name: z.string().min(1).max(200), status: z.literal('active'),
  enable_tasks: z.literal(true), updated_at: timestamp,
}).strict();
// A proxy member (an admin-managed person without an account) may receive a task when they are an active
// participant with tasks enabled. This is local to reassignment; create_task keeps its own assignee rule.
const taskReassignAssigneeSchema = taskCreationAssigneeSchema.extend({ is_proxy: z.boolean() });
const taskReassignContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: taskReassignContainerSchema, task: reassignableTaskSchema, assignee: taskReassignAssigneeSchema,
}).strict().refine((value) => value.task.assigned_to !== value.assignee.member_id,
  'The task is already assigned to this member');
const taskReassignReadRowSchema = z.object({
  id: uuid, container_id: uuid, title: z.string().min(1).max(200),
  status: z.enum(['pending', 'in_progress', 'completed', 'overdue', 'cancelled']),
  assigned_to: uuid.nullable(), admin_confirmed_at: z.string().nullable(), deleted_at: z.null(), updated_at: timestamp,
}).strip();
const taskReassignResultSchema = z.object({ task_id: uuid, assigned_to: uuid, updated_at: timestamp }).strict();
const taskReassignRowSchema = z.object({ id: uuid, assigned_to: uuid, updated_at: timestamp }).passthrough();

module.exports = {
  taskReassignTargetSchema, taskReassignCallerSchema, reassignableTaskSchema, taskReassignAssigneeSchema, taskReassignContextSchema,
  taskReassignReadRowSchema, taskReassignResultSchema, taskReassignRowSchema,
};
