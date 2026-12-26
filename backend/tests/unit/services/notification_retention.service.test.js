// F-07 retention rules (unit): configuration gating and the exclusion filters. The real
// delete + cascade behaviour is proven against Postgres in
// tests/integration/workers/notification_retention.test.js.
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/queues');
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { runNotificationRetention, getRetentionDays, MIN_RETENTION_DAYS } = require('../../../src/services/notification_retention.service');
const logger = require('../../../src/utils/logger');
const db = require('../../../src/config/supabase').__mockInstance;

describe('notification retention', () => {
  beforeEach(() => { db.reset(); jest.clearAllMocks(); });

  describe('getRetentionDays — off unless explicitly and sanely configured', () => {
    it.each([[undefined], [''], ['abc'], ['0'], ['-5'], ['29'], ['30.5'], ['1e2']])('%j -> disabled', (v) => {
      expect(getRetentionDays({ NOTIFICATION_RETENTION_DAYS: v })).toBeNull();
    });
    it('accepts an integer at or above the floor', () => {
      expect(getRetentionDays({ NOTIFICATION_RETENTION_DAYS: String(MIN_RETENTION_DAYS) })).toBe(30);
      expect(getRetentionDays({ NOTIFICATION_RETENTION_DAYS: '365' })).toBe(365);
    });
    it('warns about a malformed value (so a typo is visible, not silent)', () => {
      getRetentionDays({ NOTIFICATION_RETENTION_DAYS: '3' });
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  it('disabled -> no database access at all', async () => {
    const r = await runNotificationRetention({ retentionDays: null });
    expect(r).toEqual({ skipped: 'disabled', deleted: 0 });
    expect(db.getCalls()).toHaveLength(0);
  });

  it('only looks at notifications older than the cutoff, oldest first, in bounded batches', async () => {
    db.mockNextResponse({ data: [], error: null });
    const now = Date.parse('2026-12-22T00:00:00Z');

    await runNotificationRetention({ retentionDays: 90, now });

    const calls = db.getCalls();
    expect(calls.find((c) => c.method === 'lt' && c.args[0] === 'created_at').args[1]).toBe(new Date(now - 90 * 86400000).toISOString());
    expect(calls.find((c) => c.method === 'range').args).toEqual([0, 99]);
    expect(calls.find((c) => c.method === 'order').args).toEqual(['created_at', { ascending: true }]);
  });

  it('never deletes a notification that still has a retriable delivery', async () => {
    db.mockNextResponse({ data: [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }], error: null });
    db.mockNextResponse({ data: [{ notification_id: 'n2' }], error: null });
    db.mockNextResponse({ data: null, error: null });

    const r = await runNotificationRetention({ retentionDays: 90 });

    const del = db.getCalls().filter((c) => c.method === 'in' && c.args[0] === 'id').pop();
    expect(del.args[1]).toEqual(['n1', 'n3']);
    expect(r).toMatchObject({ deleted: 2, retained: 1 });
    const calls = db.getCalls();
    expect(calls.find((c) => c.method === 'in' && c.args[0] === 'status').args[1]).toEqual(['pending', 'failed']);
    expect(calls.find((c) => c.method === 'neq').args).toEqual(['channel', 'in_app']);
    expect(calls.find((c) => c.method === 'lt' && c.args[0] === 'retry_count').args[1]).toBe(9);
  });

  it('a page where everything is protected deletes nothing and stops (no infinite loop)', async () => {
    db.mockNextResponse({ data: [{ id: 'n1' }], error: null });
    db.mockNextResponse({ data: [{ notification_id: 'n1' }], error: null });

    const r = await runNotificationRetention({ retentionDays: 90 });

    expect(r.deleted).toBe(0);
    expect(db.getCalls().some((c) => c.method === 'delete')).toBe(false);
  });

  it('database errors surface (the job fails visibly rather than half-deleting silently)', async () => {
    db.mockNextResponse({ data: null, error: { message: 'boom' } });
    await expect(runNotificationRetention({ retentionDays: 90 })).rejects.toThrow('boom');
  });
});
