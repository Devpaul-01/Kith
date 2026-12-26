// tests/unit/utils/locale.test.js
const { ISO_CODES, toCountryCode, isValidTimezone } = require('../../../src/utils/locale');

describe('utils/locale — toCountryCode', () => {
  it.each([
    ['NG', 'NG'], ['ng', 'NG'], [' ng ', 'NG'],
    ['Nigeria', 'NG'], ['nigeria', 'NG'], ['United States', 'US'], ['United Kingdom', 'GB'],
    ["Côte d'Ivoire", 'CI'], ['Cote d’Ivoire', 'CI'], ['Ivory Coast', 'CI'],
    ['Trinidad and Tobago', 'TT'], ['South Africa', 'ZA'], ['USA', 'US'], ['UK', 'GB'], ['Türkiye', 'TR'],
  ])('%j → %s', (input, expected) => {
    expect(toCountryCode(input)).toBe(expected);
  });

  it.each([['Other'], [''], ['   '], ['Narnia'], ['ZZ'], ['N'], [null], [undefined], [42]])('%j is not a country', (input) => {
    expect(toCountryCode(input)).toBeNull();
  });

  it('every ISO code has an English name that maps back to itself', () => {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    for (const code of ISO_CODES) {
      expect(toCountryCode(names.of(code))).toBe(code);
    }
  });

  it('has no duplicate codes', () => {
    expect(new Set(ISO_CODES).size).toBe(ISO_CODES.length);
  });
});

describe('utils/locale — isValidTimezone', () => {
  it.each(['UTC', 'Africa/Lagos', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Europe/London'])('accepts %s', (tz) => {
    expect(isValidTimezone(tz)).toBe(true);
  });

  it.each(['', 'Mars/Olympus', 'Not a zone', '+01:00', '-05:00', 'Africa/', '../etc/passwd', null, undefined, 5])('rejects %j', (tz) => {
    expect(isValidTimezone(tz)).toBe(false);
  });
});
