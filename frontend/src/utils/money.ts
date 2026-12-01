// utils/money.ts
//
// Exact decimal money summation for display code.
//
// Money amounts are two-decimal values, but summing JS numbers with `+`
// drifts (0.7 + 0.1 === 0.7999999999999999). Convert to integer cents,
// add, and convert back once. This mirrors backend/src/utils/money.js;
// unlike the backend it never throws: a missing or non-numeric value
// counts as 0 so a bad row can't crash a render.

const CENTS = 100;

export type MoneyInput = number | string | null | undefined;

export function toCents(value: MoneyInput): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  const cents = Math.sign(n) * Math.round(Math.abs(n) * CENTS);
  return cents === 0 ? 0 : cents;
}

export function fromCents(cents: number): number {
  const n = cents / CENTS;
  return n === 0 ? 0 : n;
}

/** Exact sum of money values. */
export function sumMoney(values: Iterable<MoneyInput>): number {
  let total = 0;
  for (const v of values) total += toCents(v);
  return fromCents(total);
}
