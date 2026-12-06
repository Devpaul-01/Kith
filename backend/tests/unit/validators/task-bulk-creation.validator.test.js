const {
  TASK_BULK_MAX, taskBulkTargetSchema, taskBulkArgumentsSchema, taskBulkParametersSchema, taskBulkContextSchema,
  taskBulkAfterSchema, taskBulkResultSchema, taskBulkId, taskBulkParametersFromArgs, taskBulkAfter,
  taskBulkResultMatches, taskBulkState,
} = require('../../../src/validators/task-bulk-creation.validator');
const h = require('../../helpers/agent-task-bulk');

const upper = (id) => id.toUpperCase();

describe('selection target', () => {
  it('lowercases ids, defaults to no assignees and is strict', () => {
    expect(taskBulkTargetSchema.parse({ container_id: upper(h.CONTAINER_ID) })).toEqual({ container_id: h.CONTAINER_ID, assignee_ids: [] });
    expect(taskBulkTargetSchema.parse({ container_id: h.CONTAINER_ID, assignee_ids: [upper(h.MEMBER_A)] }).assignee_ids).toEqual([h.MEMBER_A]);
    expect(taskBulkTargetSchema.safeParse({ container_id: h.CONTAINER_ID, extra: true }).success).toBe(false);
  });
  it.each([
    [{ container_id: 'invalid' }], [{ container_id: h.CONTAINER_ID, assignee_ids: ['invalid'] }],
    [{ container_id: h.CONTAINER_ID, assignee_ids: [h.MEMBER_A, h.MEMBER_A] }],
    [{ container_id: h.CONTAINER_ID, assignee_ids: Array.from({ length: 11 }, (_, i) => taskBulkId(h.PROPOSAL_ID, i)) }],
  ])('rejects %j', (value) => expect(taskBulkTargetSchema.safeParse(value).success).toBe(false));
});

describe('model arguments', () => {
  it('trims titles, defaults optional fields and keeps list order', () => {
    expect(taskBulkArgumentsSchema.parse({ tasks: [{ title: '  A  ', description: '  ' }, { title: 'B', due_date: '2099-01-02' }] })).toEqual({
      tasks: [{ title: 'A', description: null, due_date: null, assignee_id: null },
        { title: 'B', description: null, due_date: '2099-01-02', assignee_id: null }],
    });
  });
  it(`accepts exactly ${TASK_BULK_MAX} rows and rejects more or none`, () => {
    const rows = (count) => ({ tasks: Array.from({ length: count }, (_, i) => ({ title: `T${i}` })) });
    expect(taskBulkArgumentsSchema.safeParse(rows(TASK_BULK_MAX)).success).toBe(true);
    expect(taskBulkArgumentsSchema.safeParse(rows(TASK_BULK_MAX + 1)).success).toBe(false);
    expect(taskBulkArgumentsSchema.safeParse(rows(0)).success).toBe(false);
  });
  it.each([
    [{ title: '   ' }], [{ title: 'x'.repeat(201) }], [{ title: 'A', description: 'x'.repeat(2001) }],
    [{ title: 'A', due_date: '2026-02-29' }], [{ title: 'A', due_date: 'tomorrow' }], [{ title: 'A', assignee_id: 'invalid' }],
    [{ title: 'A\u0000' }], [{ title: 'A\uD800' }], [{ title: 'A', assigned_to: h.MEMBER_A }], [{ title: 'A', id: h.PROPOSAL_ID }],
    [{ title: 'A', status: 'completed' }], [{ title: 'A', sort_order: 1 }], [{ title: 'A', created_by: h.MEMBER_A }],
    [{ title: 'A', proofs: [] }], [{ title: 'A', completion_note: 'x' }], [{ title: 'A', container_id: h.CONTAINER_ID }],
  ])('rejects unsupported entry %j', (entry) => expect(taskBulkArgumentsSchema.safeParse({ tasks: [entry] }).success).toBe(false));
  it('rejects extra top-level keys', () => {
    expect(taskBulkArgumentsSchema.safeParse({ tasks: [{ title: 'A' }], container_id: h.CONTAINER_ID }).success).toBe(false);
  });
});

describe('deterministic ids', () => {
  it('are valid UUIDs, stable, distinct per index and per proposal', () => {
    const ids = Array.from({ length: TASK_BULK_MAX }, (_, i) => taskBulkId(h.PROPOSAL_ID, i));
    expect(new Set(ids).size).toBe(TASK_BULK_MAX);
    expect(ids[3]).toBe(taskBulkId(h.PROPOSAL_ID, 3));
    expect(taskBulkId(h.PROPOSAL_ID, 0)).not.toBe(taskBulkId(h.CONTAINER_ID, 0));
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('context', () => {
  it('is strict, bounded and rejects duplicate, proxy or task-disabled assignees', () => {
    expect(taskBulkContextSchema.safeParse(h.bulkContext()).success).toBe(true);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ assignees: [] })).success).toBe(true);
    expect(taskBulkContextSchema.safeParse({ ...h.bulkContext(), task: null }).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ assignees: [h.assignee(h.MEMBER_A), h.assignee(h.MEMBER_A)] })).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ assignees: [h.assignee(h.MEMBER_A, { is_proxy: true })] })).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ assignees: [h.assignee(h.MEMBER_A, { tasks_enabled: false })] })).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ container_status: 'archived' })).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ enable_tasks: false })).success).toBe(false);
    expect(taskBulkContextSchema.safeParse(h.bulkContext({ member_role: 'member' })).success).toBe(false);
  });
});

describe('parameters and planned state', () => {
  const selection = h.bulkContext({ assignees: [h.assignee(h.MEMBER_A), h.assignee(h.MEMBER_B)] });
  it('maps assignee_id to assigned_to per row in order and fixes the container', () => {
    expect(taskBulkParametersFromArgs(selection, h.bulkArgs([
      h.bulkArgsRow({ title: 'A', assignee_id: h.MEMBER_B, due_date: '2099-03-01' }), h.bulkArgsRow({ title: 'B' }),
    ]))).toEqual(h.bulkParameters([
      h.bulkData({ title: 'A', assigned_to: h.MEMBER_B, due_date: '2099-03-01' }), h.bulkData({ title: 'B' })]));
  });
  it.each([h.PROPOSAL_ID, 'ffffffff-ffff-4fff-8fff-fffffffffff0'])('rejects an assignee outside the selection %s', (id) => {
    expect(() => taskBulkParametersFromArgs(h.bulkContext(), h.bulkArgs([h.bulkArgsRow({ assignee_id: id })]))).toThrow('explicitly selected');
    expect(() => taskBulkParametersFromArgs(h.bulkContext({ assignees: [] }), h.bulkArgs([h.bulkArgsRow({ assignee_id: id })]))).toThrow();
  });
  it('plans exact pending defaults with list position as sort_order and the real creator', () => {
    const rows = [h.bulkData({ title: 'A', assigned_to: h.MEMBER_A }), h.bulkData({ title: 'B', description: 'd', due_date: '2099-05-05' })];
    expect(taskBulkAfter(selection, h.bulkParameters(rows), h.PROPOSAL_ID)).toEqual(h.bulkAfter(h.PROPOSAL_ID, rows));
  });
  it('rejects container or assignee drift when planning', () => {
    expect(() => taskBulkAfter(selection, h.bulkParameters([h.bulkData()], { container_id: h.PROPOSAL_ID }), h.PROPOSAL_ID)).toThrow();
    expect(() => taskBulkAfter(selection, h.bulkParameters([h.bulkData({ assigned_to: h.PROPOSAL_ID })]), h.PROPOSAL_ID)).toThrow();
  });
  it('stores parameters strictly', () => {
    expect(taskBulkParametersSchema.safeParse({ ...h.bulkParameters(), extra: 1 }).success).toBe(false);
    expect(taskBulkParametersSchema.safeParse(h.bulkParameters([])).success).toBe(false);
    expect(taskBulkParametersSchema.safeParse(h.bulkParameters(Array.from({ length: 51 }, () => h.bulkData()))).success).toBe(false);
  });
});

describe('after, result and matching', () => {
  const rows = [h.bulkData({ title: 'A' }), h.bulkData({ title: 'B', assigned_to: h.MEMBER_A })];
  // Stored proposals are schema-parsed, so compare against the schema-ordered value.
  const proposal = { id: h.PROPOSAL_ID, after: taskBulkAfterSchema.parse(h.bulkAfter(h.PROPOSAL_ID, rows)) };
  it('validates the stored after shape strictly', () => {
    expect(taskBulkAfterSchema.safeParse(proposal.after).success).toBe(true);
    expect(taskBulkAfterSchema.safeParse({ ...proposal.after, extra: 1 }).success).toBe(false);
    expect(taskBulkAfterSchema.safeParse({ tasks: [{ ...proposal.after.tasks[0], created_at: h.EXECUTION_TIME }] }).success).toBe(false);
    expect(taskBulkAfterSchema.safeParse({ tasks: [{ ...proposal.after.tasks[0], sort_order: 50 }] }).success).toBe(false);
    expect(taskBulkAfterSchema.safeParse({ tasks: [{ ...proposal.after.tasks[0], proofs: [{}] }] }).success).toBe(false);
  });
  it('matches a result that equals the reviewed plan with real timestamps', () => {
    expect(taskBulkResultMatches(proposal, h.bulkResult(h.PROPOSAL_ID, rows))).toBe(true);
  });
  it.each([
    ['title', 'Changed'], ['assigned_to', h.MEMBER_B], ['due_date', '2099-01-01'], ['status', 'completed'],
    ['sort_order', 5], ['created_by', h.MEMBER_B], ['task_id', h.PROPOSAL_ID], ['container_id', h.PROPOSAL_ID],
  ])('does not match when a row differs in %s', (field, value) => {
    const result = h.bulkResult(h.PROPOSAL_ID, rows);
    result.tasks[1] = { ...result.tasks[1], [field]: value };
    expect(taskBulkResultMatches(proposal, result)).toBe(false);
  });
  it('does not match missing, extra or reordered rows', () => {
    const result = h.bulkResult(h.PROPOSAL_ID, rows);
    expect(taskBulkResultMatches(proposal, { tasks: result.tasks.slice(0, 1) })).toBe(false);
    expect(taskBulkResultMatches(proposal, { tasks: [...result.tasks].reverse() })).toBe(false);
    expect(taskBulkResultMatches(proposal, { tasks: [...result.tasks, result.tasks[0]] })).toBe(false);
    expect(taskBulkResultMatches(proposal, { ...result, extra: 1 })).toBe(false);
  });
  it('requires one shared timestamp, matching created and updated times', () => {
    const result = h.bulkResult(h.PROPOSAL_ID, rows);
    result.tasks[1] = { ...result.tasks[1], created_at: '2026-11-15T12:03:01.000Z', updated_at: '2026-11-15T12:03:01.000Z' };
    expect(taskBulkResultSchema.safeParse(result).success).toBe(false);
    const split = h.bulkResult(h.PROPOSAL_ID, rows);
    split.tasks[0] = { ...split.tasks[0], updated_at: '2026-11-15T12:03:01.000Z' };
    expect(taskBulkResultSchema.safeParse(split).success).toBe(false);
  });
  it('maps stored rows to receipt shape and rejects extra columns', () => {
    const [stored] = h.storedRows(h.PROPOSAL_ID, rows);
    expect(taskBulkState({ ...stored, private_column: 'x' })).toEqual(h.bulkResult(h.PROPOSAL_ID, rows).tasks[0]);
  });
});
