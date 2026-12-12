// src/validators/ledger.validator.js
const { z } = require('zod');

// ── Participants ──────────────────────────────────────────────────

const targetSchema = z.object({
  amount: z.number().positive(),
  // Optional and never trusted: targets are always in the workspace currency.
  currency: z.string().min(3).max(5).nullish(),
  due_date: z.string().date().optional().nullable(),
});

const addParticipantsSchema = z.object({
  participants: z
    .array(
      z.object({
        workspace_member_id: z.string().uuid(),
        money_enabled: z.boolean().optional().default(false),
        tasks_enabled: z.boolean().optional().default(false),
        role: z.string().max(80).optional(),
        notes: z.string().max(500).optional(),
        target: targetSchema.optional(),
      })
    )
    .min(1),
});

const addParticipantsFromGroupSchema = z.object({
  group_id: z.string().uuid(),
  money_enabled: z.boolean().optional().default(false),
  tasks_enabled: z.boolean().optional().default(false),
});

const updateParticipantSchema = z.object({
  money_enabled: z.boolean().optional(),
  tasks_enabled: z.boolean().optional(),
  role: z.string().max(80).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  exclude_from_public: z.boolean().optional(),
});

const setTargetSchema = z.object({
  amount: z.number().positive(),
  // Optional and never trusted: targets are always in the workspace currency.
  currency: z.string().min(3).max(5).nullish(),
  due_date: z.string().date().optional().nullable(),
});

// ── Ledger ────────────────────────────────────────────────────────

// Money amounts are stored as numeric(15,2). Reject anything the column would
// silently round (0.001 -> 0.00, 10.555 -> 10.56) or overflow (1e13 -> 500),
// with a message the user can act on.
const MAX_AMOUNT = 999999999999.99;
const moneyAmount = z
  .number({ invalid_type_error: 'Enter an amount as a number' })
  .min(0.01, 'Amount must be at least 0.01')
  .max(MAX_AMOUNT, 'Amount is too large')
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Amount can have at most 2 decimal places');

const createLedgerEntrySchema = z.object({
  entry_type: z.enum(['contribution', 'expense']),
  contributor_id: z.string().uuid().optional(),
  original_amount: moneyAmount,
  // Accepted for backwards compatibility but never trusted: the server
  // always records the workspace currency and sets base_amount itself.
  original_currency: z.string().min(3).max(5).nullish(),
  base_amount: z.number().nullish(),
  payment_method: z
    .string()
    .transform((val, ctx) => {
      const cleaned = val.trim().toLowerCase();
      const known = {
        cash: 'cash',
        bank: 'bank_transfer', 'bank transfer': 'bank_transfer', bank_transfer: 'bank_transfer',
        'mobile money': 'mobile_money', mobile_money: 'mobile_money',
        crypto: 'crypto',
        other: 'other',
      };
      if (known[cleaned]) return known[cleaned];
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `payment_method must be one of: cash, bank_transfer, mobile_money, crypto, other (received "${val}")`,
      });
      return z.NEVER;
    })
    .nullable()
    .optional(),
  // The form sends null when the optional note is left blank.
  note: z.string().max(500).nullish().transform((v) => (v === null || v === '' ? undefined : v)),
  cycle_id: z.string().uuid().optional().nullable(),
  is_crypto: z.boolean().optional().default(false),
});

const updateLedgerEntrySchema = z.object({
  original_amount: moneyAmount.optional(),
  original_currency: z.string().min(3).max(5).nullish(),
  base_amount: z.number().nullish(),
  payment_method: z
    .enum(['cash', 'bank_transfer', 'mobile_money', 'crypto', 'other'])
    .optional()
    .nullable(),
  note: z.string().max(500).optional().nullable(),
  contributor_id: z.string().uuid().optional(), // admin only
});

const uploadFileSchema = z.object({
  filename: z.string().min(1).max(255),
  content_type: z.string().min(1),
  file_size: z.number().int().positive(),
});

const confirmProofSchema = z.object({
  file_path: z.string().min(1),
  name: z.string().min(1).max(255),
  size: z.number().int().positive(),
  mime_type: z.string().min(1),
});

// A correction states what the entry SHOULD have been ("it was 5,000 but
// should be 4,500"), not a free-floating amount. The server works out the
// signed difference against the entry's current effective value, so a
// correction can lower a payment as well as raise it, and 0 is allowed
// ("this payment should not count").
const addCorrectionSchema = z.object({
  corrected_amount: z
    .number({ invalid_type_error: 'Enter the corrected amount as a number' })
    .min(0, 'Corrected amount cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Amount can have at most 2 decimal places'),
  original_currency: z.string().min(3).max(5).nullish(),
  note: z.string().min(10, 'Correction note must be at least 10 characters'),
});

const rejectEntrySchema = z.object({
  reason: z.string().max(300).nullish().transform((v) => (v ? v.trim() : undefined)),
});

// ── Disputes ──────────────────────────────────────────────────────

const createDisputeSchema = z.object({
  reason: z.string().min(5).max(1000),
});

const addDisputeNoteSchema = z.object({
  note: z.string().min(1).max(1000),
});

// The admin must say what the dispute concluded: a resolved dispute with no
// outcome used to leave the disputed money counted as paid either way.
const DISPUTE_OUTCOMES = ['payment_valid', 'payment_invalid'];
const resolveDisputeSchema = z.object({
  outcome: z.enum(DISPUTE_OUTCOMES, {
    errorMap: () => ({ message: 'Say whether the payment was valid (payment_valid) or not received (payment_invalid)' }),
  }),
  resolution_note: z.string().min(10, 'Resolution note must be at least 10 characters').max(1000),
});

// ── Tasks ─────────────────────────────────────────────────────────

const createTaskSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  assigned_to: z.string().uuid().optional().nullable(),
  due_date: z.string().date().optional().nullable(),
});

const bulkCreateTasksSchema = z.object({
  tasks: z.array(createTaskSchema).min(1).max(50),
});

const updateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  assigned_to: z.string().uuid().optional().nullable(),
  due_date: z.string().date().optional().nullable(),
  status: z
    .enum(['pending', 'in_progress', 'completed', 'overdue', 'cancelled'])
    .optional(),
  sort_order: z.number().int().optional(),
  completion_note: z.string().max(1000).optional().nullable(),
});

const reassignTaskSchema = z.object({
  assigned_to: z.string().uuid().nullable(),
});

const overrideTaskStatusSchema = z.object({
  status: z.enum(['pending', 'in_progress', 'completed', 'overdue', 'cancelled']),
  note: z.string().max(500).optional(),
});

// ── Cycles ────────────────────────────────────────────────────────

const cycleOverrideSchema = z.object({
  override_type: z.enum(['pause_pool', 'skip_member', 'adjust_target']),
  member_id: z.string().uuid().optional(),
  new_target: z.number().positive().optional(),
  new_currency: z.string().min(3).max(5).nullish(),
  reason: z.string().max(500).optional(),
});

// ── Milestones ────────────────────────────────────────────────────

const createMilestoneSchema = z.object({
  title: z.string().min(1).max(200),
  milestone_date: z.string().date(),
  description: z.string().max(2000).optional(),
  milestone_type: z
    .enum(['birth', 'graduation', 'wedding', 'death', 'migration', 'achievement', 'custom'])
    .default('custom'),
});

const updateMilestoneSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  milestone_date: z.string().date().optional(),
  milestone_type: z
    .enum(['birth', 'graduation', 'wedding', 'death', 'migration', 'achievement', 'custom'])
    .optional(),
});

module.exports = {
  addParticipantsSchema,
  addParticipantsFromGroupSchema,
  updateParticipantSchema,
  setTargetSchema,
  createLedgerEntrySchema,
  updateLedgerEntrySchema,
  uploadFileSchema,
  confirmProofSchema,
  addCorrectionSchema,
  rejectEntrySchema,
  createDisputeSchema,
  addDisputeNoteSchema,
  resolveDisputeSchema,
  createTaskSchema,
  bulkCreateTasksSchema,
  updateTaskSchema,
  reassignTaskSchema,
  overrideTaskStatusSchema,
  cycleOverrideSchema,
  createMilestoneSchema,
  updateMilestoneSchema,
};
