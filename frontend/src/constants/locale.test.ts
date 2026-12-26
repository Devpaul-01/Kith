import { describe, it, expect } from 'vitest';
import { countryFormValue, countryName, countryOptions, timezoneOptions, toCountryCode } from './locale';

describe('country contract (PROF-12)', () => {
  it.each([['NG', 'NG'], ['ng', 'NG'], ['Nigeria', 'NG'], ['United States', 'US'], ['United Kingdom', 'GB'], ["Côte d'Ivoire", 'CI'], ['USA', 'US']])(
    '%s → %s', (input, code) => expect(toCountryCode(input)).toBe(code));

  // These names differ from Intl's display names. The list must match backend/src/utils/locale.js.
  it.each([['Scotland', 'GB'], ['Wales', 'GB'], ['Myanmar', 'MM'], ['Hong Kong', 'HK'], ['Macau', 'MO'], ['Palestine', 'PS'],
    ['Democratic Republic of the Congo', 'CD'], ['Republic of the Congo', 'CG'], ['Trinidad and Tobago', 'TT']])(
    '%s → %s, as the API maps it', (input, code) => expect(toCountryCode(input)).toBe(code));

  it.each(['Other', '', 'Narnia', null, undefined])('%s is not a country', (input) => expect(toCountryCode(input)).toBeNull());

  it('shows a legacy name as the canonical country and keeps unknown text as it was', () => {
    expect(countryFormValue('Nigeria')).toBe('NG');
    expect(countryFormValue('NG')).toBe('NG');
    expect(countryFormValue('Other')).toBe('Other');
    expect(countryFormValue(null)).toBe('');
    expect(countryName('Ghana')).toBe('Ghana');
    expect(countryName('KE')).toBe('Kenya');
  });

  it('offers every country and never blanks a stored legacy value', () => {
    const plain = countryOptions('Nigeria');
    expect(plain.length).toBeGreaterThan(240);
    expect(plain.find((o) => o.value === 'NG')?.label).toBe('Nigeria');
    expect(plain.some((o) => o.value === 'Nigeria')).toBe(false); // mapped, not duplicated
    const legacy = countryOptions('Other');
    expect(legacy[0]).toEqual({ value: 'Other', label: 'Other (current)' });
  });
});

describe('timezone contract (PROF-12)', () => {
  it('always includes UTC and a broad set of IANA zones', () => {
    const values = timezoneOptions().map((o) => o.value);
    expect(values).toContain('UTC');
    expect(values).toContain('Africa/Lagos');
    expect(values).toContain('Asia/Tokyo');
    expect(values.length).toBeGreaterThan(100);
  });

  it('includes a stored zone even if the browser does not list it, without rewriting it', () => {
    const opts = timezoneOptions('Asia/Calcutta');
    expect(opts.find((o) => o.value === 'Asia/Calcutta')).toBeTruthy();
  });

  it('labels carry the current UTC offset', () => {
    expect(timezoneOptions().find((o) => o.value === 'Africa/Lagos')?.label).toBe('Africa/Lagos (UTC+1)');
  });
});
