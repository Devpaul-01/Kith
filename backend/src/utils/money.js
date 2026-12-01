// src/utils/money.js
//
// Exact decimal money arithmetic.
//
// Every money column in the schema (ledger_entries.base_amount,
// contributor_targets.target_amount, containers.budget_target, ...) is
// numeric(15,2): a fixed-point decimal with two fractional digits.
// PostgREST hands those values to Node as JS numbers (IEEE-754 doubles),
// and summing doubles with `+` is NOT exact for decimal fractions:
//
//   0.70 + 0.10  ->  0.7999999999999999   (not 0.80)
//
// That drift is invisible in a single value but leaks into decisions
// ("has this member paid their target?", "is anything outstanding?") and
// into API responses (e.g. 4500.599999999999). Instead of summing
// doubles, we convert each value to an integer count of minor units
// (cents), add the integers (exact up to Number.MAX_SAFE_INTEGER), and
// convert back once at the end. `minor / 100` is a single correctly
// rounded IEEE division, so the result is the double nearest the true
// two-decimal value and serialises to JSON as e.g. 0.8, not
// 0.7999999999999999.
//
// Scope: this assumes the schema's fixed scale of 2 decimal places for
// every currency. If a currency with a different minor-unit exponent is
// ever stored, MINOR_UNITS_PER_UNIT must become per-currency.

const MINOR_UNITS_PER_UNIT = 100;

// Optional sign, digits, optional fractional digits. No exponent.
const PLAIN_DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

function invalid(value) {
  return new TypeError(`Invalid money value: ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`);
}

function assertSafe(minor, value) {
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError(`Money value out of range: ${String(value)}`);
  }
  return minor;
}

// Exact parse of a plain decimal string, rounding half away from zero at
// the 2nd fractional digit. Returns null if the string is not a plain
// decimal (e.g. exponent notation), so the caller can fall back.
function stringToMinor(str) {
  const m = PLAIN_DECIMAL.exec(str);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) return null;

  const negative = m[1] === '-';
  const whole    = m[2] || '0';
  const frac     = m[3] || '';
  const cents    = Number(whole) * MINOR_UNITS_PER_UNIT + Number((frac + '00').slice(0, 2));
  const roundUp  = frac.length > 2 && frac.charCodeAt(2) >= 53; // third digit >= '5'
  const minor    = cents + (roundUp ? 1 : 0);
  return assertSafe(negative && minor !== 0 ? -minor : minor, str); // never -0
}

/**
 * Convert a money value (number | numeric string | null/undefined) to an
 * integer number of minor units. null, undefined and '' are 0, matching
 * the `parseFloat(x || 0)` this replaces. Anything else that is not a
 * finite number throws rather than silently turning into NaN.
 */
function toMinor(value) {
  if (value === null || value === undefined || value === '') return 0;

  if (typeof value === 'string') {
    const exact = stringToMinor(value.trim());
    if (exact !== null) return exact;
    const n = Number(value);
    if (!Number.isFinite(n)) throw invalid(value);
    value = n;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(value);

  // Sign-aware rounding so -x and x round symmetrically.
  const minor = Math.sign(value) * Math.round(Math.abs(value) * MINOR_UNITS_PER_UNIT);
  return assertSafe(minor === 0 ? 0 : minor, value); // normalises -0 to 0
}

/** Convert integer minor units back to a JS number (nearest double to the exact 2dp value). */
function fromMinor(minor) {
  assertSafe(minor, minor);
  const n = minor / MINOR_UNITS_PER_UNIT;
  return n === 0 ? 0 : n; // normalises -0 to 0
}

/** Normalise a money value to the nearest exact 2dp number. */
function toMoney(value) {
  return fromMinor(toMinor(value));
}

/** Exact sum of an iterable of money values. */
function sumMoney(values) {
  let total = 0;
  for (const v of values) total = assertSafe(total + toMinor(v), v);
  return fromMinor(total);
}

/** Exact a + b. */
function addMoney(a, b) {
  return fromMinor(toMinor(a) + toMinor(b));
}

/** Exact a - b. */
function subtractMoney(a, b) {
  return fromMinor(toMinor(a) - toMinor(b));
}

/** -1 | 0 | 1, comparing at minor-unit precision. */
function compareMoney(a, b) {
  const diff = toMinor(a) - toMinor(b);
  return diff < 0 ? -1 : diff > 0 ? 1 : 0;
}

module.exports = {
  MINOR_UNITS_PER_UNIT,
  toMinor,
  fromMinor,
  toMoney,
  sumMoney,
  addMoney,
  subtractMoney,
  compareMoney,
};
