const { csvSafe } = require('../../../src/utils/csv-safe');

describe('utils/csv-safe', () => {
  it.each(['=HYPERLINK("http://evil","x")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd'])(
    'prefixes a formula-looking string: %j', (v) => {
      expect(csvSafe(v)).toBe(`'${v}`);
    });

  it('leaves ordinary text, empty values and numbers untouched', () => {
    expect(csvSafe('Paid via bank transfer')).toBe('Paid via bank transfer');
    expect(csvSafe('a=b')).toBe('a=b');
    expect(csvSafe('')).toBe('');
    expect(csvSafe(-50)).toBe(-50);
    expect(csvSafe(null)).toBeNull();
    expect(csvSafe(undefined)).toBeUndefined();
  });
});
