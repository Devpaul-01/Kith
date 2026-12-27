const mockQuery = {};
jest.mock('../../../src/config/supabase', () => ({ supabaseAdmin: { from: () => mockQuery } }));

const service = require('../../../src/services/audit_log.service');
const { MEMBER_VISIBLE_ACTIONS } = require('../../../src/constants/audit-actions');

const row = { id: '1', action: 'ledger.confirmed', created_at: 'x', metadata: { container_name: 'Dues', contributor_name: 'Ada', amount: 500 } };

beforeEach(() => {
  for (const m of ['select', 'eq', 'in', 'order']) mockQuery[m] = jest.fn(() => mockQuery);
  mockQuery.range = jest.fn(async () => ({ data: [row], error: null, count: 1 }));
});

const get = (memberView) => service.getAuditLog({
  workspaceId: 'ws', filters: { actor_member_id: 'someone' }, page: 1, perPage: 20, offset: 0, memberView,
});

test('members get only allowed actions, names only, and no person filter', async () => {
  const { entries } = await get(true);
  expect(mockQuery.in).toHaveBeenCalledWith('action', MEMBER_VISIBLE_ACTIONS);
  expect(mockQuery.eq).not.toHaveBeenCalledWith('actor_member_id', 'someone');
  expect(entries[0].details).toEqual([{ label: 'Container', value: 'Dues' }]);
});

test('admins still see everything', async () => {
  const { entries } = await get(false);
  expect(mockQuery.in).not.toHaveBeenCalled();
  expect(entries[0].details).toHaveLength(3);
});

test('the action list is limited for members', () => {
  expect(service.getAuditActions({ memberView: true }).map((a) => a.value).sort()).toEqual([...MEMBER_VISIBLE_ACTIONS].sort());
});
