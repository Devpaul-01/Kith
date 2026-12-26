// Small argument pieces shared by the reviewed actions.
const { z } = require('zod');
const { ValidationError } = require('../../utils/errors');

const uuid = z.string().uuid().transform((value) => value.toLowerCase());
const text = (max, min = 1) => z.string().trim().min(min).max(max).refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value), 'Unsupported characters');
const date = z.string().date();

/** Keep only the fields that differ from what is stored. A change that changes nothing is refused. */
function changesOnly(view, args) {
  const changes = Object.fromEntries(Object.entries(args).filter(([key, value]) => value !== undefined && value !== view[key]));
  if (Object.keys(changes).length === 0) throw new ValidationError('Nothing would change. Ask what should be different.');
  return changes;
}

module.exports = { z, uuid, text, date, changesOnly };
