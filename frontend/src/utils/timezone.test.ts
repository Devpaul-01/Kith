import { describe, it, expect } from 'vitest';
import { isValidTimeZone, detectTimeZone, listTimeZones } from './timezone';

describe('timezone helpers', () => {
  it('validates IANA names', () => {
    expect(isValidTimeZone('Africa/Lagos')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
  it('detects a valid zone', () => {
    expect(isValidTimeZone(detectTimeZone())).toBe(true);
  });
  it('lists UTC first and keeps the workspace zone even if unusual', () => {
    const zones = listTimeZones('Africa/Lagos');
    expect(zones[0]).toBe('UTC');
    expect(zones).toContain('Africa/Lagos');
    expect(new Set(zones).size).toBe(zones.length);
  });
  it('ignores an invalid extra zone', () => {
    expect(listTimeZones('Nope/Nope')).not.toContain('Nope/Nope');
  });
});
