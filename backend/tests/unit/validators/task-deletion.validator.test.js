const v = require('../../../src/validators/task-deletion.validator');
const h = require('../../helpers/agent-task-deletion');

const OTHER = '44444444-4444-4444-8444-444444444444';

describe('taskDeletionTargetSchema and taskDeletionArgumentsSchema', () => {
  it('lowercases the ids and rejects omissions, malformed ids and extras', () => {
    expect(v.taskDeletionTargetSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase(), task_id: h.TASK_ID.toUpperCase() }))
      .toEqual({ container_id: h.CONTAINER_ID, task_id: h.TASK_ID });
    for (const bad of [{}, { task_id: h.TASK_ID }, { container_id: h.CONTAINER_ID }, { container_id: 'x', task_id: h.TASK_ID },
      { container_id: h.CONTAINER_ID, task_id: 'x' }, { container_id: h.CONTAINER_ID, task_id: h.TASK_ID, force: true },
      { container_id: h.CONTAINER_ID, task_id: h.TASK_ID, workspace_id: h.WORKSPACE_ID }, null, []]) {
      expect(v.taskDeletionTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('accepts only an empty object as model arguments, never a force or hard-delete option', () => {
    expect(v.taskDeletionArgumentsSchema.parse({})).toEqual({});
    for (const bad of [null, [], { force: true }, { hard_delete: true }, { task_id: h.TASK_ID }, { container_id: h.CONTAINER_ID },
      { delete_files: true }, { notify: false }, { reason: 'duplicate' }, { deleted_at: h.REVIEWED_TIME }]) {
      expect(v.taskDeletionArgumentsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('taskDeletionContextSchema', () => {
  it.each([
    ['an in-progress task', {}, {}, {}], ['an unassigned task', {}, { assigned_to: null }, {}],
    ['a task without a due date', {}, { due_date: null }, {}],
    ['a completed and confirmed task', {}, { status: 'completed', completed_at: '2026-12-01T10:00:00.000Z', admin_confirmed_at: '2026-12-02T10:00:00.000Z' }, {}],
    ['a cancelled task', {}, { status: 'cancelled' }, {}], ['a task with no attachments', {}, {}, { attachment_count: 0 }],
    ['a task in a completed container', { status: 'completed' }, {}, {}], ['a task in an archived container', { status: 'archived' }, {}, {}],
  ])('accepts %s', (_label, container, task, effects) => {
    expect(v.taskDeletionContextSchema.safeParse(h.deletionContext(container, task, effects)).success).toBe(true);
  });
  it.each([['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a malformed actor', { actor_member_id: 'x' }],
    ['a missing workspace', { workspace_id: undefined }]])('rejects %s', (_label, changes) => {
    expect(v.taskDeletionContextSchema.safeParse(h.deletionContext({}, {}, {}, changes)).success).toBe(false);
  });
  it.each([[{ container_id: 'x' }], [{ name: '' }], [{ name: 'x'.repeat(501) }], [{ status: 'deleted' }], [{ enable_tasks: true }], [{ updated_at: h.REVIEWED_TIME }]])(
    'rejects a malformed container %j', (container) => {
      expect(v.taskDeletionContextSchema.safeParse(h.deletionContext(container)).success).toBe(false);
    });
  it.each([[{ task_id: 'x' }], [{ title: '' }], [{ title: 'x'.repeat(201) }], [{ assigned_to: 'x' }], [{ status: 'done' }], [{ due_date: '20/12/2026' }],
    [{ due_date: '2026-12-20T00:00:00Z' }], [{ completed_at: 'x' }], [{ admin_confirmed_at: 'x' }], [{ updated_at: 'x' }], [{ description: 'PRIVATE' }],
    [{ proofs: [] }], [{ completion_note: 'PRIVATE' }], [{ extra: 1 }]])('rejects a malformed task (private fields are never part of the snapshot) %j', (task) => {
    expect(v.taskDeletionContextSchema.safeParse(h.deletionContext({}, task)).success).toBe(false);
  });
  it.each([[{ attachment_count: -1 }], [{ attachment_count: 1.5 }], [{ attachment_count: 1000001 }], [{ attachment_count: '1' }], [{ attachment_count: null }],
    [{ attachment_count: undefined }], [{ extra: 1 }], [{ files: ['PRIVATE'] }], [{ proofs: [] }], [{ proofs: h.proofs(2) }], [{ file_names: ['PRIVATE'] }]])('rejects malformed effects %j', (effects) => {
    expect(v.taskDeletionContextSchema.safeParse(h.deletionContext({}, {}, effects)).success).toBe(false);
  });
});

describe('row schemas', () => {
  it('keep the needed columns, reduce proofs to their array and strip unknown ones', () => {
    const read = v.taskDeletionReadRowSchema.parse({ ...h.taskRow(), description: 'PRIVATE', completion_note: 'PRIVATE', admin_note: 'PRIVATE' });
    expect(read).toEqual(h.taskRow());
    expect(read).not.toHaveProperty('description');
    expect(v.taskDeletionUpdatedRowSchema.parse({ ...h.updatedRow(), title: 'x', proofs: [] })).toEqual(h.updatedRow());
  });
  it.each([[{ id: 'x' }], [{ container_id: 'x' }], [{ title: '' }], [{ status: 'x' }], [{ updated_at: 'x' }], [{ proofs: 'x' }], [{ proofs: null }],
    [{ due_date: 'x' }], [{ deleted_at: h.REVIEWED_TIME }]])('rejects a malformed or already deleted read row %j', (changes) => {
    expect(v.taskDeletionReadRowSchema.safeParse(h.taskRow(changes)).success).toBe(false);
  });
  it('rejects a read row with too many proofs', () => {
    expect(v.taskDeletionReadRowSchema.safeParse(h.taskRow({ proofs: h.proofs(1001) })).success).toBe(false);
    expect(v.taskDeletionReadRowSchema.safeParse(h.taskRow({ proofs: h.proofs(1000) })).success).toBe(true);
  });
  it.each([[{ deleted_at: null }], [{ deleted_at: 'x' }], [{ updated_at: undefined }], [{ id: 'x' }], [{ container_id: 'x' }]])(
    'rejects an updated row that is not a certified soft delete %j', (changes) => {
      expect(v.taskDeletionUpdatedRowSchema.safeParse(h.updatedRow(changes)).success).toBe(false);
    });
});

describe('taskDeletionParametersFromArgs', () => {
  it('resolves the task and container from the selection and accepts only empty arguments', () => {
    expect(v.taskDeletionParametersFromArgs(h.deletionContext(), {})).toEqual(h.parameters());
    expect(() => v.taskDeletionParametersFromArgs(h.deletionContext(), { force: true })).toThrow();
    expect(() => v.taskDeletionParametersFromArgs({ ...h.deletionContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('taskDeletionAfter', () => {
  it('states the soft delete, the real attachment count, the retained files and never a hard delete', () => {
    expect(v.taskDeletionAfter(h.deletionContext(), h.parameters())).toEqual(v.taskDeletionAfterSchema.parse(h.after()));
    const planned = v.taskDeletionAfter(h.deletionContext({ name: 'Trip' }, { title: 'Book hotel', status: 'completed' }, { attachment_count: 9 }), h.parameters());
    expect(planned.effects).toMatchObject({ deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_task_views',
      attachments: { attachment_count: 9, files: 'retained_in_storage' }, status_and_completion: 'unchanged', notification: 'none',
      ledger_entries: 'unchanged', audit_history: 'preserved' });
    expect(planned.task).toMatchObject({ container_name: 'Trip', title: 'Book hotel', status: 'completed', task_record: 'deleted',
      deleted_at: 'on_approval', updated_at: 'on_approval' });
  });
  it('rejects a different task, a different container or unreviewed parameters', () => {
    expect(() => v.taskDeletionAfter(h.deletionContext(), h.parameters({ task_id: OTHER }))).toThrow(/selected task/);
    expect(() => v.taskDeletionAfter(h.deletionContext(), h.parameters({ container_id: OTHER }))).toThrow(/selected task/);
    expect(() => v.taskDeletionAfter(h.deletionContext(), { ...h.parameters(), force: true })).toThrow();
    expect(() => v.taskDeletionAfter(h.deletionContext(), { task_id: 'x', container_id: 'y' })).toThrow();
  });
});

describe('after and result schemas', () => {
  it('rejects any claim that hides or changes an effect', () => {
    expect(v.taskDeletionAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const task of [{ task_record: 'kept' }, { deleted_at: '2026-12-10T12:00:00.000Z' }, { updated_at: h.REVIEWED_TIME }, { task_id: 'x' },
      { container_id: 'x' }, { title: '' }, { status: 'x' }, { extra: 1 }]) {
      expect(v.taskDeletionAfterSchema.safeParse(h.after(task)).success).toBe(false);
    }
    const effects = h.after().effects;
    for (const changes of [{ deletion: 'hard_delete' }, { hard_delete: 'performed' }, { visibility: 'visible' }, { status_and_completion: 'changed' },
      { notification: 'sent' }, { ledger_entries: 'removed' }, { audit_history: 'cleared' },
      { attachments: { ...effects.attachments, files: 'deleted' } }, { attachments: { ...effects.attachments, files: 'deleted_from_storage' } },
      { attachments: { ...effects.attachments, attachment_count: -1 } }, { attachments: { ...effects.attachments, extra: 1 } }, { extra: 1 }]) {
      expect(v.taskDeletionAfterSchema.safeParse({ task: h.after().task, effects: { ...effects, ...changes } }).success).toBe(false);
    }
    expect(v.taskDeletionAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it.each([[{ task_id: 'x' }], [{ container_id: 'x' }], [{ deleted_at: null }], [{ updated_at: 'x' }], [{ title: 'x' }], [{ extra: 1 }]])(
    'rejects a malformed result %j', (changes) => {
      expect(v.taskDeletionResultSchema.safeParse(h.result(changes)).success).toBe(false);
    });
});

describe('taskDeletionResultMatches', () => {
  const proposal = () => ({ after: v.taskDeletionAfterSchema.parse(h.after()), parameters: h.parameters() });
  it('matches the reviewed task and container', () => {
    expect(v.taskDeletionResultMatches(proposal(), h.result())).toBe(true);
  });
  it('rejects another task, another container, non-objects and extra keys', () => {
    expect(v.taskDeletionResultMatches(proposal(), h.result({ task_id: OTHER }))).toBe(false);
    expect(v.taskDeletionResultMatches(proposal(), h.result({ container_id: OTHER }))).toBe(false);
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) expect(v.taskDeletionResultMatches(proposal(), bad)).toBe(false);
  });
  it('rejects a result that matches the card but not the parameters, and the reverse', () => {
    const base = proposal();
    expect(v.taskDeletionResultMatches({ ...base, parameters: h.parameters({ task_id: OTHER }) }, h.result())).toBe(false);
    expect(v.taskDeletionResultMatches({ ...base, parameters: h.parameters({ container_id: OTHER }) }, h.result())).toBe(false);
  });
});

describe('reviewedTaskDeletionSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.deletionContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedTaskDeletionSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedTaskDeletionSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
