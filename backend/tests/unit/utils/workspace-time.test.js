const { isValidTimeZone, todayInZone, addDays, addMonths, addYears } = require('../../../src/utils/workspace-time');

describe('utils/workspace-time', () => {
  it('validates IANA timezones', () => {
    expect(isValidTimeZone('Africa/Lagos')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(undefined)).toBe(false);
  });

  it('todayInZone gives the local calendar date at the same instant', () => {
    const now = new Date('2026-01-31T23:30:00Z');
    expect(todayInZone('UTC', now)).toBe('2026-01-31');
    expect(todayInZone('Africa/Lagos', now)).toBe('2026-02-01');
    expect(todayInZone('America/Los_Angeles', now)).toBe('2026-01-31');
    expect(todayInZone('Pacific/Auckland', now)).toBe('2026-02-01');
  });

  it('todayInZone falls back to UTC for a bad timezone', () => {
    expect(todayInZone('nope', new Date('2026-03-01T01:00:00Z'))).toBe('2026-03-01');
  });

  it('calendar arithmetic is independent of the process timezone and DST', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');   // US DST change day
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');   // EU DST change day
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-01-01', 1)).toBe('2026-02-01');
    expect(addYears('2026-01-01', 1)).toBe('2027-01-01');
  });
});
