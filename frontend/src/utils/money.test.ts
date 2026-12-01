import { describe, it, expect } from 'vitest';
import { toCents, fromCents, sumMoney } from './money';

describe('utils/money', () => {
  it('toCents converts to integer cents without float error', () => {
    expect(toCents(0.8)).toBe(80);
    expect(toCents(1.15)).toBe(115);
    expect(toCents('4500.60')).toBe(450060);
  });

  it('treats null, undefined, empty and non-numeric input as 0 (never NaN)', () => {
    expect(toCents(null)).toBe(0);
    expect(toCents(undefined)).toBe(0);
    expect(toCents('')).toBe(0);
    expect(toCents('abc')).toBe(0);
    expect(toCents(NaN)).toBe(0);
    expect(toCents(Infinity)).toBe(0);
  });

  it('never returns -0', () => {
    expect(Object.is(toCents(-0.001), 0)).toBe(true);
    expect(Object.is(fromCents(-0), 0)).toBe(true);
  });

  it('sumMoney: 0.70 + 0.10 is exactly 0.80 (plain addition gives 0.7999999999999999)', () => {
    expect(0.7 + 0.1).not.toBe(0.8);
    expect(sumMoney([0.7, 0.1])).toBe(0.8);
  });

  it('sumMoney: 1500.10 + 2300.20 + 700.30 is exactly 4500.60', () => {
    expect(sumMoney([1500.1, 2300.2, 700.3])).toBe(4500.6);
  });

  it('sumMoney handles empty input, nulls and negatives', () => {
    expect(sumMoney([])).toBe(0);
    expect(sumMoney([0.1, null, undefined, 0.2])).toBe(0.3);
    expect(sumMoney([100.1, -0.1])).toBe(100);
  });
});
