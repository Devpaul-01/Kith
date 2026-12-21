jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const {
  purgeExpiredConversations, retentionDays, DEFAULT_RETENTION_DAYS,
} = require('../../../src/agent/services/retention.service');
const logger = require('../../../src/utils/logger');
const mock = require('../../../src/config/supabase').__mockInstance;

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const DAY = 86400000;
const ids = (count, prefix = 'c') => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}` }));
const calls = (method) => mock.getCalls().filter((call) => call.method === method);

describe('agent retention', () => {
  beforeEach(() => { mock.reset(); jest.clearAllMocks(); });

  describe('retentionDays', () => {
    it.each([
      [undefined, DEFAULT_RETENTION_DAYS], ['', DEFAULT_RETENTION_DAYS], ['  ', DEFAULT_RETENTION_DAYS],
      ['30', 30], [' 45 ', 45], ['3650', 3650],
      ['0', 0],
      ['-1', DEFAULT_RETENTION_DAYS], ['1.5', DEFAULT_RETENTION_DAYS], ['abc', DEFAULT_RETENTION_DAYS],
      ['3651', DEFAULT_RETENTION_DAYS], ['1e3', DEFAULT_RETENTION_DAYS], ['0x10', DEFAULT_RETENTION_DAYS],
    ])('reads %p as %p', (raw, expected) => {
      expect(retentionDays(raw)).toBe(expected);
    });

    it('defaults to 90 days', () => {
      expect(DEFAULT_RETENTION_DAYS).toBe(90);
    });
  });

  it('does nothing and touches no table when retention is 0', async () => {
    const result = await purgeExpiredConversations({ now: NOW, days: 0 });
    expect(result).toEqual({ deleted: 0, skipped: true });
    expect(mock.getCalls()).toHaveLength(0);
  });

  it('selects only conversations idle past the cutoff and not under a live lease', async () => {
    mock.mockNextResponse({ data: [], error: null });
    await purgeExpiredConversations({ now: NOW, days: 90 });

    expect(mock.getCalls().find((call) => call.method === 'from').args[0]).toBe('agent_conversations');
    expect(calls('lt')[0].args).toEqual(['last_message_at', new Date(NOW - 90 * DAY).toISOString()]);
    expect(calls('or')[0].args[0]).toBe(`lease_expires_at.is.null,lease_expires_at.lt.${new Date(NOW).toISOString()}`);
    expect(calls('delete')).toHaveLength(0);
  });

  it('deletes by id and re-checks the age so a resumed conversation survives', async () => {
    mock.mockNextResponse({ data: ids(2), error: null });
    mock.mockNextResponse({ data: ids(2), error: null });
    const result = await purgeExpiredConversations({ now: NOW, days: 30 });

    expect(result).toEqual({ deleted: 2, skipped: false });
    expect(calls('in')[0].args).toEqual(['id', ['c0', 'c1']]);
    const cutoff = new Date(NOW - 30 * DAY).toISOString();
    expect(calls('lt').filter((call) => call.args[1] === cutoff)).toHaveLength(2);
    expect(logger.info).toHaveBeenCalledWith('Agent retention purge complete', { deleted: 2, retention_days: 30 });
  });

  it('counts only rows the delete actually removed', async () => {
    mock.mockNextResponse({ data: ids(3), error: null });
    mock.mockNextResponse({ data: [{ id: 'c0' }], error: null });
    const result = await purgeExpiredConversations({ now: NOW, days: 90 });
    expect(result.deleted).toBe(1);
  });

  it('works through several batches and stops when a batch comes back short', async () => {
    mock.mockNextResponse({ data: ids(200, 'a'), error: null });
    mock.mockNextResponse({ data: ids(200, 'a'), error: null });
    mock.mockNextResponse({ data: ids(5, 'b'), error: null });
    mock.mockNextResponse({ data: ids(5, 'b'), error: null });
    const result = await purgeExpiredConversations({ now: NOW, days: 90 });
    expect(result.deleted).toBe(205);
    expect(calls('delete')).toHaveLength(2);
  });

  it('is bounded: never loops forever on a full backlog', async () => {
    for (let batch = 0; batch < 60; batch += 1) {
      mock.mockNextResponse({ data: ids(200, `r${batch}-`), error: null });
      mock.mockNextResponse({ data: ids(200, `r${batch}-`), error: null });
    }
    const result = await purgeExpiredConversations({ now: NOW, days: 90 });
    expect(calls('delete').length).toBe(50);
    expect(result.deleted).toBe(50 * 200);
  });

  it('throws on a read error and deletes nothing', async () => {
    mock.mockNextResponse({ data: null, error: { message: 'read failed' } });
    await expect(purgeExpiredConversations({ now: NOW, days: 90 })).rejects.toThrow('read failed');
    expect(calls('delete')).toHaveLength(0);
  });

  it('throws on a delete error so the job is retried', async () => {
    mock.mockNextResponse({ data: ids(1), error: null });
    mock.mockNextResponse({ data: null, error: { message: 'delete failed' } });
    await expect(purgeExpiredConversations({ now: NOW, days: 90 })).rejects.toThrow('delete failed');
  });

  it('never filters by workspace or member: it is a global backstop on age alone', async () => {
    mock.mockNextResponse({ data: [], error: null });
    await purgeExpiredConversations({ now: NOW, days: 90 });
    expect(calls('eq')).toHaveLength(0);
  });
});
