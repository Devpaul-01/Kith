import { describe, it, expect } from 'vitest';
import { editedBaseAmount } from './ledger';

// The API sends numeric columns as strings, so the stored entry does too.
const entry = (original: string, currency: string, base: string) =>
  ({ original_amount: original, original_currency: currency, base_amount: base }) as never;

describe('editedBaseAmount', () => {
  it('moves the base amount with a new amount in the workspace currency', () => {
    expect(editedBaseAmount(entry('2500.00', 'NGN', '2500.00'), { original_amount: 3000, original_currency: 'NGN' }, 'NGN')).toBe(3000);
  });

  it('repairs a base amount that had drifted once the amount changes', () => {
    expect(editedBaseAmount(entry('3000.00', 'NGN', '2500.00'), { original_amount: 3200, original_currency: 'NGN' }, 'NGN')).toBe(3200);
  });

  it('leaves the base amount alone when neither amount nor currency changed', () => {
    expect(editedBaseAmount(entry('10.00', 'USD', '15000.00'), { original_amount: 10, original_currency: 'USD' }, 'NGN')).toBe(15000);
  });

  it('keeps the existing rate of a foreign-currency entry', () => {
    expect(editedBaseAmount(entry('10.00', 'USD', '15000.00'), { original_amount: 12, original_currency: 'USD' }, 'NGN')).toBe(18000);
  });

  it('takes the amount one-to-one when the currency changes, as on creation', () => {
    expect(editedBaseAmount(entry('10.00', 'USD', '15000.00'), { original_amount: 9000, original_currency: 'NGN' }, 'NGN')).toBe(9000);
  });
});
