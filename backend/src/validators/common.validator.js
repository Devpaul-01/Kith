// src/validators/common.validator.js
// Shared field rules that match what the database can actually store, so bad input is a
// readable 400 instead of a Postgres error surfacing as HTTP 500 (audit EP-21).
const { z } = require('zod');

// numeric(15,2): 13 integer digits + 2 decimals.
const MAX_AMOUNT = 999999999999.99;

// Money: at least one cent, fits the column, at most two decimals. Rejects values the
// column would silently round (0.001 -> 0.00) or overflow (1e15 -> 500).
const moneyAmount = z
  .number({ invalid_type_error: 'Enter an amount as a number' })
  .min(0.01, 'Amount must be at least 0.01')
  .max(MAX_AMOUNT, 'Amount is too large')
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Amount can have at most 2 decimal places');

// PostgreSQL text cannot contain NUL (0x00); the driver reports it as a 500.
const noNul = (v) => !v.includes('\u0000');
const NUL_MESSAGE = 'Text contains an unsupported character';

// A required name: trimmed, so "     " is empty rather than a valid 5-character name.
const requiredName = (min, max, label = 'Name') =>
  z.string()
    .trim()
    .min(min, min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`)
    .refine(noNul, NUL_MESSAGE);

// Optional free text: no NUL byte.
const freeText = (max) => z.string().max(max).refine(noNul, NUL_MESSAGE);

// A calendar date a person could plausibly mean. Wide enough for history and long-range
// planning, narrow enough that Postgres never sees year 0000 or 275760.
const MIN_YEAR = 1900;
const MAX_YEAR = 2200;
const calendarDate = z
  .string()
  .date()
  .refine((d) => {
    const y = Number(d.slice(0, 4));
    return y >= MIN_YEAR && y <= MAX_YEAR;
  }, `Date must be between ${MIN_YEAR} and ${MAX_YEAR}`);

// Date of birth: optional, and '' means "not known" because that is what an empty
// date input sends (audit F-04, S-3). Otherwise a real date from 1900 to today (F-20).
// "Today" is the latest one anywhere (UTC+14), so nobody's birth date is refused
// for being entered ahead of the server's clock.
const latestToday = () => new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
const dateOfBirth = z.preprocess(
  (v) => (v === '' ? null : v),
  z.string()
    .date()
    .refine((d) => d >= `${MIN_YEAR}-01-01`, `Date of birth cannot be before ${MIN_YEAR}`)
    .refine((d) => d <= latestToday(), 'Date of birth cannot be in the future')
    .nullable()
    .optional()
);

module.exports = { MAX_AMOUNT, moneyAmount, requiredName, freeText, calendarDate, dateOfBirth, noNul };
