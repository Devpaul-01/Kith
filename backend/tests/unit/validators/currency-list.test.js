// The API and the web app each keep a currency list. A code offered by only one of
// them is a dropdown choice that fails, or a currency nobody can pick.
const fs = require('fs');
const path = require('path');
const { SUPPORTED_CURRENCIES } = require('../../../src/validators/auth.validator');

const source = fs.readFileSync(
  path.join(__dirname, '../../../../frontend/src/constants/currencies.ts'),
  'utf8'
);
const block = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const keys = (name) => [...block(`const ${name}`, '\n};').matchAll(/^\s+([A-Z]{3}):/gm)].map((m) => m[1]);

describe('supported currencies', () => {
  const frontend = [...block('const SUPPORTED_CURRENCIES', ']').matchAll(/'([A-Z]{3})'/g)].map((m) => m[1]);

  it('are the same in the API and the web app, with no duplicates', () => {
    expect([...frontend].sort()).toEqual([...SUPPORTED_CURRENCIES].sort());
    expect(new Set(SUPPORTED_CURRENCIES).size).toBe(SUPPORTED_CURRENCIES.length);
  });

  it('each have a symbol and a name', () => {
    expect(keys('CURRENCY_SYMBOLS').sort()).toEqual([...frontend].sort());
    expect(keys('CURRENCY_LABELS').sort()).toEqual([...frontend].sort());
  });
});
