const { creditBase, spendBase, sumCredits, sumSpend } = require('../../../src/utils/ledger-math');

describe('utils/ledger-math', () => {
  const rows = [
    { entry_type: 'contribution', base_amount: 100 },
    { entry_type: 'expense',      base_amount: 30 },
    { entry_type: 'correction',   base_amount: -20 },   // signed delta
    { entry_type: 'carry_forward', base_amount: 5.1 },
    { base_amount: 0.2 },                                // legacy row without a type = contribution
  ];

  it('expenses do not count as money paid in', () => {
    expect(creditBase(rows[1])).toBe(0);
    expect(sumCredits(rows)).toBe(85.3);
  });

  it('only expenses count as spend', () => {
    expect(spendBase(rows[0])).toBe(0);
    expect(sumSpend(rows)).toBe(30);
  });

  it('signed corrections reduce credit', () => {
    expect(sumCredits([rows[0], rows[2]])).toBe(80);
  });

  it('handles empty/undefined input', () => {
    expect(sumCredits()).toBe(0);
    expect(sumSpend([])).toBe(0);
  });
});
