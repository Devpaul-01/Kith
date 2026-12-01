// tests/unit/utils/money.test.js
const {
  toMinor, fromMinor, toMoney, sumMoney, addMoney, subtractMoney, compareMoney,
} = require('../../../src/utils/money');

describe('utils/money', () => {
  describe('toMinor', () => {
    it('converts numbers to integer cents', () => {
      expect(toMinor(0.8)).toBe(80);
      expect(toMinor(1234.56)).toBe(123456);
      expect(toMinor(1.15)).toBe(115); // 1.15 * 100 === 114.99999999999999
      expect(toMinor(100)).toBe(10000);
    });

    it('treats null, undefined and empty string as 0 (as parseFloat(x || 0) did)', () => {
      expect(toMinor(null)).toBe(0);
      expect(toMinor(undefined)).toBe(0);
      expect(toMinor('')).toBe(0);
    });

    it('parses numeric strings exactly', () => {
      expect(toMinor('0.80')).toBe(80);
      expect(toMinor('4500.60')).toBe(450060);
      expect(toMinor('  12  ')).toBe(1200);
      expect(toMinor('.5')).toBe(50);
      expect(toMinor('-3.25')).toBe(-325);
      expect(toMinor('9999999999999.99')).toBe(999999999999999);
    });

    it('rounds values with more than 2 decimals half away from zero', () => {
      expect(toMinor('1.005')).toBe(101);
      expect(toMinor('1.004')).toBe(100);
      expect(toMinor('-1.005')).toBe(-101);
      expect(toMinor(2.675)).toBe(268);
      expect(toMinor(-2.675)).toBe(-268);
    });

    it('handles exponent-notation strings and numbers', () => {
      expect(toMinor('1e3')).toBe(100000);
      expect(toMinor(1e-7)).toBe(0);
    });

    it('never returns -0', () => {
      expect(Object.is(toMinor(-0), 0)).toBe(true);
      expect(Object.is(toMinor(-0.001), 0)).toBe(true);
      expect(Object.is(toMinor('-0.00'), 0)).toBe(true);
    });

    it.each([['abc'], ['12abc'], ['1,000'], [NaN], [Infinity], [{}], [[]], [true]])(
      'throws TypeError for non-money input %p', (bad) => {
        expect(() => toMinor(bad)).toThrow(TypeError);
      },
    );

    it('throws RangeError outside the safe integer range', () => {
      expect(() => toMinor(1e14)).toThrow(RangeError);
      expect(() => toMinor('99999999999999999999')).toThrow(RangeError);
    });
  });

  describe('fromMinor', () => {
    it('divides by 100 and serialises without drift', () => {
      expect(fromMinor(80)).toBe(0.8);
      expect(JSON.stringify(fromMinor(450060))).toBe('4500.6');
    });

    it('never returns -0 and rejects non-integers', () => {
      expect(Object.is(fromMinor(-0), 0)).toBe(true);
      expect(() => fromMinor(1.5)).toThrow(RangeError);
    });
  });

  describe('sumMoney — the bug this module fixes', () => {
    it('0.70 + 0.10 is exactly 0.80 (plain float addition gives 0.7999999999999999)', () => {
      expect(0.7 + 0.1).not.toBe(0.8); // documents the underlying problem
      expect(sumMoney([0.7, 0.1])).toBe(0.8);
    });

    it('1500.10 + 2300.20 + 700.30 is exactly 4500.60', () => {
      const naive = [1500.1, 2300.2, 700.3].reduce((s, x) => s + parseFloat(x), 0);
      expect(naive).not.toBe(4500.6);
      expect(sumMoney([1500.1, 2300.2, 700.3])).toBe(4500.6);
    });

    it('sums 0.1 ten times to exactly 1', () => {
      expect(sumMoney(Array(10).fill(0.1))).toBe(1);
    });

    it('accepts strings, nulls and an empty list', () => {
      expect(sumMoney(['0.10', 0.2, null, undefined])).toBe(0.3);
      expect(sumMoney([])).toBe(0);
    });

    it('supports negative entries (e.g. corrections)', () => {
      expect(sumMoney([100.1, -0.1])).toBe(100);
    });

    it('accepts any iterable', () => {
      expect(sumMoney(new Set([0.1, 0.2]))).toBe(0.3);
    });

    it('matches exact integer-cent arithmetic for randomised 2-decimal inputs', () => {
      let seed = 12345;
      const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      for (let i = 0; i < 5000; i++) {
        const cents = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => Math.floor(rnd() * 99999999));
        const expectedCents = cents.reduce((a, b) => a + b, 0);
        expect(sumMoney(cents.map((c) => c / 100))).toBe(expectedCents / 100);
      }
    });

    it('throws RangeError rather than silently losing precision on overflow', () => {
      const big = 9999999999999.99;
      expect(() => sumMoney(Array(10).fill(big))).toThrow(RangeError);
    });

    it('throws on a corrupt value instead of returning NaN', () => {
      expect(() => sumMoney([1, 'oops'])).toThrow(TypeError);
    });
  });

  describe('addMoney / subtractMoney / toMoney / compareMoney', () => {
    it('subtractMoney yields exactly 0 when the target is met in installments', () => {
      const paid = sumMoney([0.7, 0.1]);
      expect(subtractMoney(0.8, paid)).toBe(0);
      expect(0.8 - (0.7 + 0.1)).toBeGreaterThan(0); // the old "phantom outstanding"
    });

    it('subtractMoney reports a genuine one-cent shortfall', () => {
      expect(subtractMoney(100, 99.99)).toBe(0.01);
    });

    it('addMoney is exact', () => {
      expect(addMoney(0.1, 0.2)).toBe(0.3);
    });

    it('toMoney normalises raw doubles and strings', () => {
      expect(toMoney('10.10')).toBe(10.1);
      expect(toMoney(null)).toBe(0);
      expect(toMoney(0.7999999999999999)).toBe(0.8);
    });

    it('compareMoney compares at cent precision', () => {
      expect(compareMoney(0.7 + 0.1, 0.8)).toBe(0);
      expect(compareMoney(0.81, 0.8)).toBe(1);
      expect(compareMoney(0.79, 0.8)).toBe(-1);
    });
  });
});
