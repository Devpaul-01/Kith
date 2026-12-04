import { describe, it, expect } from 'vitest';
import { parseAmountInput } from './amountInput';

describe('parseAmountInput', () => {
  it('parses ordinary amounts, including ones that start with 0', () => {
    expect(parseAmountInput('50')).toBe(50);
    expect(parseAmountInput('0.5')).toBe(0.5);
    expect(parseAmountInput('0.05')).toBe(0.05);
    expect(parseAmountInput('0')).toBe(0);
    expect(parseAmountInput('12.50')).toBe(12.5);
  });

  it('accepts text that is mid-typing', () => {
    expect(parseAmountInput('0.')).toBe(0);
    expect(parseAmountInput('12.')).toBe(12);
    expect(parseAmountInput('.5')).toBe(0.5);
  });

  it('is undefined (never NaN) for empty or invalid text', () => {
    for (const bad of ['', '   ', '.', '-', '-5', 'abc', '1e3', '1,000', '1.2.3', '5 0']) {
      expect(parseAmountInput(bad)).toBeUndefined();
    }
  });
});
