// src/validators/workspace.validator.js
const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { ALLOWED_TYPES, MAX_SIZES } = require('../constants/file-types');
const { moneyAmount, requiredName, freeText, calendarDate, dateOfBirth } = require('./common.validator');

// ── Workspace ──────────────────────────────────────────────────────

const FAMILY_TYPES = ['nuclear','extended','blended','community','association','other'];

const RECURRENCE_CADENCES = ['monthly', 'weekly', 'quarterly', 'yearly', 'custom'];

// A custom cadence repeats every N days; a year is the longest period that makes sense.
const RECURRENCE_DAYS = z.number().int('Days must be a whole number').min(1).max(366, 'Days must be 366 or fewer');

const { isValidTimeZone } = require('../utils/workspace-time');

// IANA name, e.g. 'Africa/Lagos'. Decides which calendar day it is for the
// workspace's recurring cycles.
const timezoneSchema = z.string().max(64).refine(isValidTimeZone, 'Choose a valid timezone, for example Africa/Lagos');

const createWorkspaceSchema = z.object({
  timezone:      timezoneSchema.optional(),
  name:          requiredName(2, 80),
  base_currency: z.enum(SUPPORTED_CURRENCIES),
  family_type:   z.enum(FAMILY_TYPES).optional().default('extended'),
  description:   z.string().max(500).optional(),
});

const updateWorkspaceSchema = z.object({
  timezone:      timezoneSchema.optional(),
  name:          requiredName(2, 80).optional(),
  base_currency: z.enum(SUPPORTED_CURRENCIES).optional(),
  family_type:   z.enum(FAMILY_TYPES).optional(),
  description:   z.string().max(500).optional().nullable(),
  // A storage path from the avatar upload-url endpoint; checked in workspace.service.
  avatar_url:    z.string().max(300).optional().nullable(),
  visibility:    z.enum(['private', 'public']).optional(),
});

const updateSettingsSchema = z.object({
  reminder_templates: z
    .object({
      due_soon: z.string().max(500).optional(),
      overdue:  z.string().max(500).optional(),
    })
    .optional(),
  notification_prefs: z
    .object({
      reminder_days_before:       z.array(z.number().int().min(0)).optional(),
      overdue_notify_after_days:  z.array(z.number().int().min(0)).optional(),
      weekly_digest_enabled:      z.boolean().optional(),
    })
    .optional(),
  invite_message: z
    .object({ template: z.string().max(500).optional() })
    .optional(),
});

// ── Announce ──────────────────────────────────────────────────────

const announceSchema = z.object({
  title:       z.string().min(1, 'title is required').max(200).trim(),
  body:        z.string().min(1, 'body is required').max(2000).trim(),
  target_role: z.enum(['admin', 'member']).optional(),
});

// ── Member ─────────────────────────────────────────────────────────

const createMemberSchema = z.object({
  display_name:          requiredName(2, 80, 'Name'),
  // Anyone added here has no login, so they are always a proxy; the flag is accepted
  // from older clients and ignored.
  is_proxy:              z.boolean().optional(),
  proxy_managed_by:      z.string().uuid().optional().nullable(),
  role:                  z.enum(['admin', 'member']).optional().default('member'),
  relationship_to_head:  z.string().max(100).optional(),
  relationship_category: z
    .enum(['blood', 'marriage', 'in_law', 'friend', 'other'])
    .optional()
    .default('other'),
  date_of_birth: dateOfBirth,
  admin_notes:   z.string().max(1000).optional(),
}).refine((d) => d.role !== 'admin', {
  message: 'Someone added without an account cannot be an admin. Send them an invite link instead.',
  path: ['role'],
});

const updateMemberSchema = z.object({
  display_name:          requiredName(2, 80, 'Name').optional(),
  relationship_to_head:  z.string().max(100).optional().nullable(),
  relationship_category: z
    .enum(['blood', 'marriage', 'in_law', 'friend', 'other'])
    .optional(),
  date_of_birth:    dateOfBirth,
  role:             z.enum(['admin', 'member']).optional(),
  is_proxy:         z.boolean().optional(),
  proxy_managed_by: z.string().uuid().optional().nullable(),
  is_active:        z.boolean().optional(),
  admin_notes:      z.string().max(1000).optional().nullable(),
  // optimistic lock
  version:          z.string().optional(), // updated_at timestamp
});

// ── Group ──────────────────────────────────────────────────────────

// Largest member list one request may carry. The UI picks members one tick at a
// time, so this is well above real use.
const MAX_GROUP_MEMBER_IDS = 500;
const groupMemberIds = z
  .array(z.string().uuid())
  .max(MAX_GROUP_MEMBER_IDS, `Send at most ${MAX_GROUP_MEMBER_IDS} members at a time`);

const createGroupSchema = z.object({
  name:        requiredName(1, 80),
  description: freeText(300).optional().nullable(),
  member_ids:  groupMemberIds.optional().default([]),
});

const updateGroupSchema = z.object({
  name:        requiredName(1, 80).optional(),
  description: freeText(300).optional().nullable(),
});

const addGroupMembersSchema = z.object({
  member_ids: groupMemberIds.min(1),
});

// ── Container ─────────────────────────────────────────────────────

const createContainerSchema = z
  .object({
    name:                requiredName(2, 100),
    // The client serializes unused optional fields as null, so these accept null too.
    subtitle:            freeText(200).optional().nullable(),
    description:         freeText(2000).optional().nullable(),
    container_type:      z.enum(['event', 'recurring']),
    enable_money:        z.boolean().default(false),
    enable_tasks:        z.boolean().default(false),
    // Event
    event_date:          calendarDate.optional().nullable(),
    event_type: freeText(80).optional().nullable(),
    // A recurring pool has no category: the client sends null, which falls back to 'other'.
    event_type_category: z
      .enum(['celebration', 'memorial', 'financial', 'logistical', 'other'])
      .nullish()
      .transform((v) => v ?? 'other'),
    // Recurring — accepts null, matching how the frontend serializes "unused"
    recurrence_cadence:  z.enum(RECURRENCE_CADENCES).optional().nullable(),
    recurrence_days:     RECURRENCE_DAYS.optional().nullable(),
    recurrence_start:    calendarDate.optional().nullable(),
    recurrence_end:      calendarDate.optional().nullable(),
    carry_forward_unpaid: z.boolean().optional().default(false),
    // Money
    budget_target:       moneyAmount.optional().nullable(),
    budget_currency:     z.string().min(3).max(5).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.container_type === 'recurring') {
      if (!data.recurrence_cadence) {
        ctx.addIssue({ path: ['recurrence_cadence'], message: 'Required for recurring containers', code: 'custom' });
      }
      if (!data.recurrence_start) {
        ctx.addIssue({ path: ['recurrence_start'], message: 'Required for recurring containers', code: 'custom' });
      }
    }
    if (data.recurrence_start && data.recurrence_end && data.recurrence_end < data.recurrence_start) {
      ctx.addIssue({ path: ['recurrence_end'], message: 'End date must be on or after the start date', code: 'custom' });
    }
    if (data.enable_money === false && data.budget_target != null) {
      ctx.addIssue({ path: ['budget_target'], message: 'budget_target requires enable_money=true', code: 'custom' });
    }
  });

const updateContainerSchema = z.object({
  name:                requiredName(2, 100).optional(),
  subtitle:            freeText(200).optional().nullable(),
  description:         freeText(2000).optional().nullable(),
  event_date:          calendarDate.optional().nullable(),
  event_type:          freeText(80).optional().nullable(),
  event_type_category: z
    .enum(['celebration', 'memorial', 'financial', 'logistical', 'other'])
    .optional(),
  budget_target:        moneyAmount.optional().nullable(),
  budget_currency:      z.string().min(3).max(5).optional().nullable(),
  public_show_names:    z.boolean().optional(),
  carry_forward_unpaid: z.boolean().optional(),
  recurrence_end:       calendarDate.optional().nullable(),
  enable_tasks:         z.boolean().optional(),
  enable_money:         z.boolean().optional(),
  // Only the storage PATH is trusted; the service re-derives the URL from it and rejects
  // paths outside this container's own folder (see storage.service#resolveStoredFile).
  cover_photos:         z.array(z.object({
    url:         z.string().url().max(2048),
    path:        z.string().min(1).max(512),
    uploaded_at: z.string().datetime().optional(),
  })).max(10).optional(),
});

// `path` is the storage object path returned by the upload-url endpoint. `url` is still
// accepted so older clients keep working, but it is never stored as given: the service
// resolves a trusted URL from the path (or from a url on this project's own storage).
const outcomeFileSchema = z
  .object({
    url:       z.string().max(2048).optional(),
    path:      z.string().max(512).optional(),
    name:      z.string().trim().min(1).max(255),
    size:      z.number().int().min(0).max(MAX_SIZES.outcome_file),
    mime_type: z.enum(ALLOWED_TYPES.outcome_file),
  })
  .refine((f) => f.url !== undefined || f.path !== undefined, { message: 'A file path or url is required', path: ['path'] });

const completeContainerSchema = z.object({
  outcome_details: freeText(5000).optional(),
  outcome_files: z
    .array(outcomeFileSchema)
    .max(10)
    .optional()
    .default([]),
});

const convertToRecurringSchema = z
  .object({
    recurrence_cadence:   z.enum(RECURRENCE_CADENCES),
    recurrence_days:      RECURRENCE_DAYS.optional().nullable(),
    recurrence_start:     calendarDate,
    recurrence_end:       calendarDate.optional().nullable(),
    carry_forward_unpaid: z.boolean().optional().default(false),
    new_name:             requiredName(2, 100).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.recurrence_end && data.recurrence_end < data.recurrence_start) {
      ctx.addIssue({ path: ['recurrence_end'], message: 'End date must be on or after the start date', code: 'custom' });
    }
  });

// ── Audit log (Activities page) ────────────────────────────────────

const { AUDIT_EXPORT_MAX_ROWS } = require('../constants/audit-limits');

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

// A bound for the audit-log date filters: either a calendar day (YYYY-MM-DD, read as
// a UTC day) or a full instant with an offset / Z (what the Activities page sends so
// that "today" means the admin's own day). Anything else is a 400, not a database
// error (ACT-03).
const auditDateBound = z
  .string()
  .trim()
  .refine(
    (v) => (DATE_ONLY_RE.test(v) ? calendarDate.safeParse(v).success : z.string().datetime({ offset: true }).safeParse(v).success),
    'Enter a valid date (YYYY-MM-DD) or timestamp'
  );

// An empty query-string value ("?action=") means "not set", same as leaving it out.
const emptyToUndefined = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const auditFilterShape = {
  action:          z.preprocess(emptyToUndefined, z.string().max(100).refine((v) => !v.includes('\u0000'), 'Text contains an unsupported character').optional()),
  actor_member_id: z.preprocess(emptyToUndefined, z.string().uuid('actor_member_id must be a valid id').optional()),
  from:            z.preprocess(emptyToUndefined, auditDateBound.optional()),
  to:              z.preprocess(emptyToUndefined, auditDateBound.optional()),
};

// page / per_page are deliberately NOT validated here: utils/pagination.js already
// falls back to safe defaults for junk and clamps per_page to 100.
const auditLogQuerySchema = z.object(auditFilterShape).passthrough();

const auditLogExportQuerySchema = z
  .object({
    ...auditFilterShape,
    // Optional cap on rows. Must be a whole number from 1 to the ceiling: "abc",
    // 0 and -5 used to produce an empty CSV or skip the cap entirely (ACT-03).
    limit: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ invalid_type_error: 'limit must be a whole number' })
        .int('limit must be a whole number')
        .min(1, 'limit must be at least 1')
        .max(AUDIT_EXPORT_MAX_ROWS, `limit must be ${AUDIT_EXPORT_MAX_ROWS} or fewer`)
        .optional()
    ),
  })
  .passthrough();

module.exports = {
  createWorkspaceSchema,
  updateWorkspaceSchema,
  updateSettingsSchema,
  announceSchema,
  createMemberSchema,
  updateMemberSchema,
  createGroupSchema,
  updateGroupSchema,
  addGroupMembersSchema,
  createContainerSchema,
  updateContainerSchema,
  completeContainerSchema,
  convertToRecurringSchema,
  FAMILY_TYPES,
  RECURRENCE_CADENCES,
  AUDIT_EXPORT_MAX_ROWS,
  auditLogQuerySchema,
  auditLogExportQuerySchema,
};
