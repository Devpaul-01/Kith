const { isValidTimeZone, todayInZone, addDays, daysBetween, addMonths, addYears } = require('../../../src/utils/workspace-time');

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

  it('daysBetween counts whole calendar days, across month ends and DST changes', () => {
    expect(daysBetween('2026-07-21', '2026-07-21')).toBe(0);
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1);
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
    expect(daysBetween('2026-07-21', '2026-07-18')).toBe(-3);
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

  it('addMonthsAnchored clamps to month end and returns to the anchor day (EP-23)', () => {
    const { addMonthsAnchored } = require('../../../src/utils/workspace-time');
    expect(addMonthsAnchored('2026-01-31', 1, 31)).toBe('2026-02-28');
    expect(addMonthsAnchored('2028-01-31', 1, 31)).toBe('2028-02-29');
    expect(addMonthsAnchored('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonthsAnchored('2026-11-30', 3, 30)).toBe('2027-02-28');
    expect(addMonthsAnchored('2026-12-15', 1, 15)).toBe('2027-01-15');
    expect(addMonthsAnchored('2028-02-29', 12, 29)).toBe('2029-02-28');
    // January -> previous-year arithmetic
    expect(addMonthsAnchored('2026-01-10', -1, 10)).toBe('2025-12-10');
  });
});
