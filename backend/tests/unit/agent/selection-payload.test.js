const { selectionPayloadSchema, selectionRequestSchema } = require('../../../src/agent/validators/target-resolution.validator');

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('selection payloads', () => {
  it.each([
    ['an id', id(1)],
    ['a record of ids', { container_id: id(1), task_id: id(2) }],
    ['a record with null', { container_id: id(1), assignee_id: null }],
    ['a record with an index', { container_id: id(1), entry_id: id(2), proof_index: 2 }],
    ['a record with an id list', { group_id: id(1), member_ids: [id(2), id(3)] }],
    ['an empty list', { member_ids: [] }],
    ['an empty record', {}],
  ])('accepts %s', (_label, payload) => {
    expect(selectionPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it.each([
    ['a plain string', 'hello'],
    ['a non-id in a list', { member_ids: ['x'] }],
    ['a fractional index', { proof_index: 1.5 }],
    ['a negative index', { proof_index: -1 }],
    ['an oversized list', { member_ids: Array.from({ length: 26 }, (_, n) => id(n + 1)) }],
    ['a nested record', { a: { b: id(1) } }],
    ['free text in a record', { name: 'Ada' }],
  ])('rejects %s', (_label, payload) => {
    expect(selectionPayloadSchema.safeParse(payload).success).toBe(false);
  });

  it('lets a picker offer a list payload', () => {
    const request = { purpose: 'delete_group', selected_field: 'selected_group_members', status: 'single_match', query: 'cousins',
      candidates: [{ selection: { group_id: id(1), member_ids: [id(2)] }, title: 'Add Ada', subtitle: null }], has_more: false };
    expect(selectionRequestSchema.safeParse(request).success).toBe(true);
  });
});
