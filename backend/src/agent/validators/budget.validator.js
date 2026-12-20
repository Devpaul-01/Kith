const { z } = require('zod');

const budgetPeriodSchema = z.enum(['day', 'month']);
const budgetLimitSchema = z.coerce.number().int().min(1).max(1000000000);
const budgetConfigSchema = z.object({
  limit: budgetLimitSchema,
  period: budgetPeriodSchema,
  timeoutMs: z.coerce.number().int().min(1).max(10000),
  // One member's share of the allowance (1 means no member cap).
  memberShare: z.coerce.number().min(0.05).max(1).default(1),
  // Process-wide ceilings; 0 turns a ceiling off.
  globalDayLimit: z.coerce.number().int().min(0).max(1000000000000).default(0),
  globalMinuteLimit: z.coerce.number().int().min(0).max(1000000000000).default(0),
  // The first reservation of a turn also needs this much left (0 turns the check off).
  admissionTokens: z.coerce.number().int().min(0).max(1000000000).default(0),
}).strict();

const count = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.coerce.number().int().nonnegative().max(8640000000000000);
const reservationSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  period: budgetPeriodSchema,
  windowStartMs: timestamp,
  resetAtMs: timestamp,
  reservedTokens: z.number().int().min(0).max(1000000000),
}).strict();

const reserveReplySchema = z.union([
  z.tuple([z.literal('reserved'), count, budgetLimitSchema]),
  z.tuple([z.literal('stale'), timestamp]),
  z.tuple([z.enum(['exhausted', 'member_exhausted', 'too_large', 'invalid', 'settled', 'blocked'])]),
]);
const settleReplySchema = z.union([
  // The last element is '1' when this call moved the reservation from pending to settled.
  z.tuple([z.enum(['settled', 'held']), count, count, z.enum(['0', '1'])]),
  z.tuple([z.enum(['settled', 'held']), count, count]),
  z.tuple([z.enum(['missing', 'invalid', 'blocked'])]),
]);

const globalReplySchema = z.tuple([z.enum(['ok', 'day_capacity', 'minute_capacity'])]);

module.exports = { budgetConfigSchema, reservationSchema, reserveReplySchema, settleReplySchema, globalReplySchema };
