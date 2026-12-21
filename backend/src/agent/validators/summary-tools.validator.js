const { z } = require('zod');

const containerSummaryArgsSchema = z.object({
  container_id: z.string().uuid(),
}).strict();

const memberSummaryArgsSchema = z.object({
  member_id: z.string().uuid(),
}).strict();

const memberEngagementArgsSchema = z.object({}).strict();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
}, 'Must be a real calendar date');

const contributionReportArgsSchema = z.object({
  scope: z.enum(['workspace', 'container', 'member']),
  container_id: z.string().uuid().optional(),
  member_id: z.string().uuid().optional(),
  period: z.enum(['this_month', 'last_month', 'this_year', 'all_time']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
}).strict().superRefine((value, ctx) => {
  const fail = (path, message) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (value.scope === 'container' && !value.container_id) fail('container_id', 'A container report needs container_id');
  if (value.scope !== 'container' && value.container_id) fail('container_id', 'container_id is only for a container report');
  if (value.scope !== 'member' && value.member_id) fail('member_id', 'member_id is only for a member report');
  if (value.period && (value.from || value.to)) fail('period', 'Use either period or from/to, not both');
  if (value.from && value.to && value.from > value.to) fail('from', 'from must not be after to');
});

module.exports = { contributionReportArgsSchema, containerSummaryArgsSchema, memberSummaryArgsSchema, memberEngagementArgsSchema };
