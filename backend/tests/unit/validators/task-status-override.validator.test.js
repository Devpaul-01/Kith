const v = require('../../../src/validators/task-status-override.validator');
const h = require('../../helpers/agent-task-status-override');

const OTHER = '44444444-4444-4444-8444-444444444444';
const params = (selection, args) => v.taskStatusOverrideParametersFromArgs(selection, args);

describe('taskStatusOverrideSelectionSchema', () => {
  it('lowercases ids and rejects omissions, malformed ids and extras', () => {
    expect(v.taskStatusOverrideSelectionSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase(), task_id: h.TASK_ID.toUpperCase() }))
      .toEqual({ container_id: h.CONTAINER_ID, task_id: h.TASK_ID });
    for (const bad of [{ container_id: h.CONTAINER_ID }, { task_id: h.TASK_ID }, { container_id: 'x', task_id: h.TASK_ID },
      { container_id: h.CONTAINER_ID, task_id: 'x' }, { container_id: h.CONTAINER_ID, task_id: h.TASK_ID, status: 'completed' }, null, []]) {
      expect(v.taskStatusOverrideSelectionSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('taskStatusOverrideArgumentsSchema', () => {
  it.each(['pending', 'in_progress', 'completed', 'cancelled'])('accepts %s and trims the note', (status) => {
    expect(v.taskStatusOverrideArgumentsSchema.parse({ status })).toEqual({ status });
    expect(v.taskStatusOverrideArgumentsSchema.parse({ status, note: '  done  ' })).toEqual({ status, note: 'done' });
    expect(v.taskStatusOverrideArgumentsSchema.parse({ status, note: null })).toEqual({ status, note: null });
  });
  it.each([
    [{}], [null], [[]], [{ note: 'x' }], [{ status: 'overdue' }], [{ status: 'deleted' }], [{ status: 'COMPLETED' }], [{ status: 5 }],
    [{ status: 'completed', note: '' }], [{ status: 'completed', note: '   ' }], [{ status: 'completed', note: 'x'.repeat(501) }],
    [{ status: 'completed', note: 5 }], [{ status: 'completed', note: 'bad\u0000text' }], [{ status: 'completed', note: 'lone\uD800surrogate' }],
    [{ status: 'completed', completed_at: '2026-12-01T00:00:00.000Z' }], [{ status: 'completed', completed_by: h.ACTOR_ID }],
    [{ status: 'completed', updated_at: '2026-12-01T00:00:00.000Z' }], [{ status: 'completed', task_id: h.TASK_ID }],
    [{ status: 'completed', admin_confirmed_at: '2026-12-01T00:00:00.000Z' }], [{ status: 'completed', proofs: [] }],
    [{ status: 'completed', completion_note: 'x' }], [{ status: 'completed', verified: true }],
  ])('rejects invalid or model-controlled input %j', (args) => {
    expect(v.taskStatusOverrideArgumentsSchema.safeParse(args).success).toBe(false);
  });
  it('accepts a 500-character note', () => {
    expect(v.taskStatusOverrideArgumentsSchema.safeParse({ status: 'completed', note: 'x'.repeat(500) }).success).toBe(true);
  });
});

describe('taskStatusOverrideContextSchema', () => {
  it('accepts exact snapshots, including a completed confirmed task and an overdue source', () => {
    expect(v.taskStatusOverrideContextSchema.parse(h.overrideContext())).toEqual(h.overrideContext());
    expect(v.taskStatusOverrideContextSchema.parse(h.completedContext())).toEqual(h.completedContext());
    expect(v.taskStatusOverrideContextSchema.safeParse(h.overrideContext({ status: 'overdue' })).success).toBe(true);
    expect(v.taskStatusOverrideContextSchema.safeParse(h.overrideContext({ assigned_to: null })).success).toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a missing workspace', { workspace_id: undefined }],
  ])('rejects %s', (_label, changes) => {
    expect(v.taskStatusOverrideContextSchema.safeParse(h.overrideContext({}, changes)).success).toBe(false);
  });
  it.each([
    [{ status: 'archived' }], [{ status: 'deleted' }], [{ proof_count: -1 }], [{ proof_count: 1.5 }], [{ proof_count: 1001 }], [{ title: '' }],
    [{ title: 'x'.repeat(201) }], [{ completed_at: 'x' }], [{ updated_at: 'x' }], [{ assigned_to: 'x' }], [{ completion_note: 'x'.repeat(2001) }],
    [{ admin_note: 'bad\u0000' }], [{ extra: 1 }], [{ task_id: 'x' }],
  ])('rejects an invalid task %j', (task) => {
    expect(v.taskStatusOverrideContextSchema.safeParse(h.overrideContext(task)).success).toBe(false);
  });
  it.each([
    [{ status: 'archived' }], [{ enable_tasks: false }], [{ name: '' }], [{ extra: 1 }], [{ updated_at: 'x' }],
  ])('rejects an inactive, task-disabled or malformed container %j', (container) => {
    const selection = h.overrideContext();
    selection.container = { ...selection.container, ...container };
    expect(v.taskStatusOverrideContextSchema.safeParse(selection).success).toBe(false);
  });
});

describe('taskStatusOverrideReadRowSchema', () => {
  it('reduces proofs to a count input and strips unknown columns', () => {
    const row = v.taskStatusOverrideReadRowSchema.parse({ ...h.completedStoredRow(), secret: 'x' });
    expect(row.proofs).toHaveLength(2);
    expect(row).not.toHaveProperty('secret');
  });
  it.each([[{ deleted_at: h.REVIEWED_TIME }], [{ proofs: null }], [{ proofs: 'x' }], [{ status: 'archived' }], [{ id: 'x' }], [{ updated_at: null }]])(
    'rejects a malformed row %j', (changes) => {
      expect(v.taskStatusOverrideReadRowSchema.safeParse(h.storedRow(changes)).success).toBe(false);
    });
});

describe('taskStatusOverrideParametersFromArgs', () => {
  it('resolves the status and the completion note: omitted keeps, null clears, text replaces', () => {
    expect(params(h.overrideContext(), { status: 'completed' })).toEqual(h.parameters());
    expect(params(h.completedContext(), { status: 'in_progress' })).toEqual(h.reopenParameters());
    expect(params(h.completedContext(), { status: 'in_progress', note: null })).toEqual(h.reopenParameters({ completion_note: null }));
    expect(params(h.completedContext(), { status: 'cancelled', note: ' Wrong task ' }))
      .toEqual(h.reopenParameters({ status: 'cancelled', completion_note: 'Wrong task' }));
  });
  it('rejects the status the task already has, including a note-only change', () => {
    expect(() => params(h.overrideContext(), { status: 'in_progress' })).toThrow(/already has that status/);
    expect(() => params(h.completedContext(), { status: 'completed', note: 'new' })).toThrow(/already has that status/);
    try { params(h.overrideContext(), { status: 'in_progress' }); } catch (err) { expect(err.code).toBe('BUSINESS_RULE_VIOLATION'); }
  });
  it('allows leaving overdue', () => {
    expect(params(h.overrideContext({ status: 'overdue' }), { status: 'pending' })).toEqual(h.parameters({ status: 'pending' }));
  });
  it('rejects invalid arguments and an invalid selection', () => {
    expect(() => params(h.overrideContext(), { status: 'overdue' })).toThrow();
    expect(() => params(h.overrideContext(), {})).toThrow();
    expect(() => params({ ...h.overrideContext(), member_role: 'member' }, { status: 'completed' })).toThrow();
  });
});

describe('taskStatusOverrideAfter', () => {
  it('states completion as set at approval time with the acting admin and no stale confirmation', () => {
    expect(v.taskStatusOverrideAfter(h.overrideContext(), h.parameters())).toEqual(h.after());
  });
  it('clears completion and confirmation when leaving completed, keeping the proof count and the stored note', () => {
    expect(v.taskStatusOverrideAfter(h.completedContext(), h.reopenParameters())).toEqual(h.reopenAfter());
  });
  it('reports completion as unchanged when nothing was stored and confirmation as unchanged when absent', () => {
    expect(v.taskStatusOverrideAfter(h.overrideContext(), h.parameters({ status: 'cancelled' })).effect)
      .toEqual({ completion: 'unchanged', admin_confirmation: 'unchanged', proof_count: 0, proofs: 'unchanged_unverified' });
  });
  it.each([
    [{ completed_at: h.COMPLETED_AT }], [{ completed_by: h.ASSIGNEE_ID }],
  ])('reports stale completion data %j on a not-completed task as cleared', (task) => {
    expect(v.taskStatusOverrideAfter(h.overrideContext(task), h.parameters({ status: 'pending' })).effect.completion).toBe('cleared');
  });
  it.each([
    [{ admin_confirmed_at: h.CONFIRMED_AT }], [{ admin_confirmed_by: h.ACTOR_ID }], [{ admin_note: 'note' }],
  ])('reports a stale confirmation %j as cleared even on a not-completed task', (task) => {
    expect(v.taskStatusOverrideAfter(h.overrideContext(task), h.parameters({ status: 'pending' })).effect.admin_confirmation).toBe('cleared');
  });
  it('never touches the proofs and never claims they are verified', () => {
    const effect = v.taskStatusOverrideAfter(h.completedContext({ proof_count: 7 }), h.reopenParameters()).effect;
    expect(effect).toMatchObject({ proof_count: 7, proofs: 'unchanged_unverified' });
  });
  it('rejects a different task or container, the current status, or unreviewed parameters', () => {
    expect(() => v.taskStatusOverrideAfter(h.overrideContext(), h.parameters({ task_id: OTHER }))).toThrow(/selected task/);
    expect(() => v.taskStatusOverrideAfter(h.overrideContext(), h.parameters({ container_id: OTHER }))).toThrow(/selected task/);
    expect(() => v.taskStatusOverrideAfter(h.overrideContext(), h.parameters({ status: 'in_progress' }))).toThrow(/already has that status/);
    expect(() => v.taskStatusOverrideAfter(h.overrideContext(), { ...h.parameters(), extra: 1 })).toThrow();
    expect(() => v.taskStatusOverrideAfter(h.overrideContext(), h.parameters({ status: 'overdue' }))).toThrow();
  });
});

describe('after and result schemas', () => {
  it('requires completion fields that match the status', () => {
    for (const task of [{ completed_at: null }, { completed_by: null }, { status: 'pending' }, { status: 'cancelled', completed_by: h.ACTOR_ID }]) {
      expect(v.taskStatusOverrideAfterSchema.safeParse(h.after(task)).success).toBe(false);
    }
    expect(v.taskStatusOverrideAfterSchema.safeParse(h.reopenAfter()).success).toBe(true);
  });
  it('allows no stored confirmation, no real timestamp in the card and no verified proof claim', () => {
    for (const task of [{ admin_confirmed_at: h.CONFIRMED_AT }, { admin_confirmed_by: h.ACTOR_ID }, { admin_note: 'x' },
      { completed_at: h.EXECUTION_TIME }, { updated_at: h.EXECUTION_TIME }]) {
      expect(v.taskStatusOverrideAfterSchema.safeParse(h.after(task)).success).toBe(false);
    }
    expect(v.taskStatusOverrideAfterSchema.safeParse(h.after({}, { proofs: 'verified' })).success).toBe(false);
    expect(v.taskStatusOverrideAfterSchema.safeParse(h.after({}, { extra: 1 })).success).toBe(false);
    expect(v.taskStatusOverrideAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it('requires completion fields matching the status and allows a database update time that differs from the completion time', () => {
    expect(v.taskStatusOverrideResultSchema.safeParse(h.result()).success).toBe(true);
    expect(v.taskStatusOverrideResultSchema.safeParse(h.reopenResult()).success).toBe(true);
    // The tasks_updated_at trigger sets updated_at from the database clock, so it legitimately differs.
    expect(v.taskStatusOverrideResultSchema.safeParse(h.result({ updated_at: '2026-12-07T10:00:00.250Z' })).success).toBe(true);
    expect(v.taskStatusOverrideResultSchema.safeParse(h.result({ completed_at: null })).success).toBe(false);
    expect(v.taskStatusOverrideResultSchema.safeParse(h.reopenResult({ completed_at: h.EXECUTION_TIME })).success).toBe(false);
    expect(v.taskStatusOverrideResultSchema.safeParse(h.result({ completed_at: '2026-12-07T11:00:00+01:00' })).success).toBe(true);
    expect(v.taskStatusOverrideResultSchema.safeParse({ ...h.result(), extra: 1 }).success).toBe(false);
    expect(v.taskStatusOverrideResultSchema.safeParse(h.result({ admin_note: 'kept' })).success).toBe(false);
  });
});

describe('taskStatusOverrideResultMatches', () => {
  // Stored proposals are schema-parsed, so the planned state is compared in schema key order.
  const proposal = (after) => ({ after: v.taskStatusOverrideAfterSchema.parse(after) });
  it('matches only the planned state, ignoring the real execution timestamps', () => {
    expect(v.taskStatusOverrideResultMatches(proposal(h.after()), h.result())).toBe(true);
    expect(v.taskStatusOverrideResultMatches(proposal(h.reopenAfter()), h.reopenResult())).toBe(true);
    expect(v.taskStatusOverrideResultMatches(proposal(h.after()), h.result({ updated_at: '2026-12-08T00:00:00.000Z', completed_at: '2026-12-08T00:00:00.000Z' }))).toBe(true);
  });
  it.each([
    [{ status: 'cancelled' }], [{ completed_by: OTHER }], [{ completion_note: 'x' }], [{ title: 'x' }], [{ assigned_to: null }], [{ task_id: OTHER }],
    [{ container_id: OTHER }], [{ admin_note: 'x' }], [{ completed_at: null }],
  ])('rejects a result that differs from the plan: %j', (changes) => {
    expect(v.taskStatusOverrideResultMatches(proposal(h.after()), h.result(changes))).toBe(false);
  });
  it('rejects non-objects and results with extra keys', () => {
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) {
      expect(v.taskStatusOverrideResultMatches(proposal(h.after()), bad)).toBe(false);
    }
  });
});

describe('reviewedTaskStatusOverrideSchema and taskStatusOverrideState', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: OTHER, expected: h.overrideContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedTaskStatusOverrideSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedTaskStatusOverrideSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
  it('maps a stored row to the receipt shape using the row id', () => {
    expect(v.taskStatusOverrideState(h.updatedRow())).toEqual(h.result().task);
    expect(v.taskStatusOverrideResultSchema.safeParse({ task: v.taskStatusOverrideState(undefined) }).success).toBe(false);
  });
});
