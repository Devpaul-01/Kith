import { describe, it, expect } from 'vitest';
import { localDayEndIso, localDayStartIso } from './date';

// These hold in every time zone, including days that are 23 or 25 hours long.
// Run with TZ=America/New_York (DST) or TZ=Pacific/Auckland to exercise others.
describe('local day bounds', () => {
  const DAYS = ['2026-01-01', '2026-03-08', '2026-03-10', '2026-04-05', '2026-09-27', '2026-11-01', '2026-12-31', '2028-02-29'];
  const localDate = (iso: string) => {
    const d = new Date(iso);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  };

  it.each(DAYS)('%s: starts and ends inside that local day', (day) => {
    const start = localDayStartIso(day)!;
    const end = localDayEndIso(day)!;

    expect(localDate(start)).toBe(day);
    expect(localDate(end)).toBe(day);
    expect(localDate(new Date(Date.parse(start) - 1).toISOString())).not.toBe(day);
    expect(localDate(new Date(Date.parse(end) + 1).toISOString())).not.toBe(day);
  });

  it('the end is the last microsecond the database can store', () => {
    expect(localDayEndIso('2026-03-10')).toMatch(/\.999999Z$/);
  });

  it('returns null for an empty or malformed value', () => {
    for (const bad of ['', 'abc', '2026-3-1']) {
      expect(localDayStartIso(bad)).toBeNull();
      expect(localDayEndIso(bad)).toBeNull();
    }
  });

  it('does not read a half-typed year as 19xx', () => {
    expect(new Date(localDayStartIso('0002-03-10')!).getFullYear()).toBeLessThan(100);
  });
});
