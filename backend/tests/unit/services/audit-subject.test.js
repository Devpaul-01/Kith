// tests/unit/services/audit-subject.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const subject = require('../../../src/services/audit-subject');
const logger = require('../../../src/utils/logger');
const mock = require('../../../src/config/supabase').__mockInstance;

describe('services/audit-subject (best-effort names for audit metadata)', () => {
  beforeEach(() => { mock.reset(); jest.clearAllMocks(); });

  it.each([
    ['containerName', 'containers', 'name', 'Aunt Ada 60th Fund'],
    ['memberName', 'workspace_members', 'display_name', 'Chidi'],
    ['groupName', 'groups', 'name', 'Elders'],
  ])('%s reads %s.%s by id', async (fn, table, column, value) => {
    mock.mockNextResponse({ data: { [column]: value }, error: null });

    await expect(subject[fn]('id-1')).resolves.toBe(value);

    const calls = mock.getCalls();
    expect(calls.find((c) => c.method === 'from').args[0]).toBe(table);
    expect(calls.find((c) => c.method === 'select').args[0]).toBe(column);
    expect(calls.find((c) => c.method === 'eq')).toMatchObject({ args: ['id', 'id-1'] });
  });

  it('returns null without querying when there is no id', async () => {
    await expect(subject.memberName(null)).resolves.toBeNull();
    await expect(subject.containerName(undefined)).resolves.toBeNull();
    expect(mock.getCalls()).toHaveLength(0);
  });

  it('returns null when the row is gone', async () => {
    mock.mockNextResponse({ data: null, error: null });
    await expect(subject.containerName('id-1')).resolves.toBeNull();
  });

  it('a query error returns null (the audited request must not fail) and is logged, not swallowed silently', async () => {
    mock.mockNextResponse({ data: null, error: { message: 'db down' } });

    await expect(subject.memberName('id-1')).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith('Audit subject name lookup failed', expect.objectContaining({ table: 'workspace_members', error: 'db down' }));
  });
});
