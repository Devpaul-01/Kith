const v = require('../../../src/validators/container-deletion.validator');
const h = require('../../helpers/agent-container-deletion');

const OTHER = '44444444-4444-4444-8444-444444444444';
const STATUSES = ['active', 'completed', 'archived', 'cancelled'];

describe('containerDeletionTargetSchema', () => {
  it('lowercases the id and rejects omissions, malformed ids and extras', () => {
    expect(v.containerDeletionTargetSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase() })).toEqual({ container_id: h.CONTAINER_ID });
    for (const bad of [{}, { container_id: 'x' }, { container_id: h.CONTAINER_ID, status: 'active' }, null, []]) {
      expect(v.containerDeletionTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('containerDeletionArgumentsSchema', () => {
  it('accepts only an empty object', () => {
    expect(v.containerDeletionArgumentsSchema.parse({})).toEqual({});
  });
  it.each([[null], [[]], [{ container_id: h.CONTAINER_ID }], [{ force: true }], [{ hard_delete: true }], [{ deleted_at: '2026-12-01T00:00:00.000Z' }],
    [{ reason: 'cleanup' }], [{ notify: true }], [{ status: 'active' }]])('rejects model-supplied input %j', (args) => {
    expect(v.containerDeletionArgumentsSchema.safeParse(args).success).toBe(false);
  });
});

describe('containerDeletionContextSchema', () => {
  it.each(STATUSES)('accepts an exact %s container snapshot, with zero counts too', (status) => {
    expect(v.containerDeletionContextSchema.parse(h.deletionContext({ status }))).toEqual(h.deletionContext({ status }));
    expect(v.containerDeletionContextSchema.safeParse(h.deletionContext({ container_type: 'recurring' },
      { participant_count: 0, task_count: 0, ledger_entry_count: 0, unsettled_entry_count: 0 })).success).toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a malformed actor', { actor_member_id: 'x' }],
    ['a missing workspace', { workspace_id: undefined }],
  ])('rejects %s', (_label, changes) => {
    expect(v.containerDeletionContextSchema.safeParse(h.deletionContext({}, {}, changes)).success).toBe(false);
  });
  it.each([[{ status: 'deleted' }], [{ container_type: 'other' }], [{ name: '' }], [{ name: 'x'.repeat(201) }], [{ updated_at: 'x' }],
    [{ enable_money: 'yes' }], [{ extra: 1 }], [{ container_id: 'x' }]])('rejects a malformed container %j', (container) => {
    expect(v.containerDeletionContextSchema.safeParse(h.deletionContext(container)).success).toBe(false);
  });
  it.each([[{ participant_count: -1 }], [{ task_count: 1.5 }], [{ ledger_entry_count: 1000001 }], [{ unsettled_entry_count: '1' }], [{ extra: 1 }],
    [{ paid_entry_count: 1 }], [{ paid_entry_count: '0' }]])('rejects malformed counts and any paid entry %j', (effects) => {
    expect(v.containerDeletionContextSchema.safeParse(h.deletionContext({}, effects)).success).toBe(false);
  });
});

describe('containerDeletionReadRowSchema', () => {
  it('keeps the needed columns and strips unknown columns', () => {
    const row = v.containerDeletionReadRowSchema.parse({ ...h.containerRow(), secret: 'x' });
    expect(row).not.toHaveProperty('secret');
  });
  it.each([[{ deleted_at: h.REVIEWED_TIME }], [{ status: 'deleted' }], [{ id: 'x' }], [{ updated_at: null }], [{ container_type: 'x' }]])(
    'rejects a malformed or already-deleted row %j', (changes) => {
      expect(v.containerDeletionReadRowSchema.safeParse(h.containerRow(changes)).success).toBe(false);
    });
});

describe('containerDeletionParametersFromArgs', () => {
  it('resolves the container from the selection and accepts only empty arguments', () => {
    expect(v.containerDeletionParametersFromArgs(h.deletionContext(), {})).toEqual(h.parameters());
    expect(() => v.containerDeletionParametersFromArgs(h.deletionContext(), { force: true })).toThrow();
    expect(() => v.containerDeletionParametersFromArgs({ ...h.deletionContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('containerDeletionAfter', () => {
  it.each(STATUSES)('states a soft delete that leaves the %s status and everything else preserved', (status) => {
    expect(v.containerDeletionAfter(h.deletionContext({ status }), h.parameters()))
      .toEqual(v.containerDeletionAfterSchema.parse(h.after({ status })));
  });
  it('reports the real counts and never claims anything is removed, cancelled, resolved or notified', () => {
    const planned = v.containerDeletionAfter(h.deletionContext({}, { participant_count: 9, task_count: 8, ledger_entry_count: 7, unsettled_entry_count: 1 }), h.parameters());
    expect(planned.effects.preserved).toEqual({ participant_count: 9, task_count: 8, ledger_entry_count: 7, unsettled_entry_count: 1,
      participants: 'preserved', tasks: 'preserved', ledger_entries: 'preserved', proofs: 'preserved', audit_history: 'preserved' });
    expect(planned.effects).toMatchObject({ deletion: 'soft_delete', restore: 'existing_admin_restore', paid_entry_count: 0, notification: 'none' });
    expect(planned.container).toMatchObject({ deleted_at: 'on_approval', updated_at: 'on_approval' });
  });
  it('rejects a different container or unreviewed parameters', () => {
    expect(() => v.containerDeletionAfter(h.deletionContext(), h.parameters({ container_id: OTHER }))).toThrow(/selected container/);
    expect(() => v.containerDeletionAfter(h.deletionContext(), { ...h.parameters(), extra: 1 })).toThrow();
    expect(() => v.containerDeletionAfter(h.deletionContext(), { container_id: 'x' })).toThrow();
  });
});

describe('after and result schemas', () => {
  it('allows no real timestamp and no claim of permanent removal or other effects in the card', () => {
    expect(v.containerDeletionAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const container of [{ deleted_at: h.EXECUTION_TIME }, { deleted_at: null }, { updated_at: h.EXECUTION_TIME }, { status: 'deleted' }, { container_type: 'x' }]) {
      expect(v.containerDeletionAfterSchema.safeParse(h.after(container)).success).toBe(false);
    }
    const effects = h.after().effects;
    for (const changes of [{ deletion: 'hard_delete' }, { visibility: 'permanently_removed' }, { restore: 'none' }, { paid_entry_count: 1 },
      { notification: 'sent' }, { preserved: { ...effects.preserved, tasks: 'deleted' } }, { preserved: { ...effects.preserved, ledger_entries: 'removed' } },
      { preserved: { ...effects.preserved, proofs: 'removed' } }, { preserved: { ...effects.preserved, participants: 'removed' } },
      { preserved: { ...effects.preserved, audit_history: 'cleared' } }, { extra: 1 }]) {
      expect(v.containerDeletionAfterSchema.safeParse({ container: h.after().container, effects: { ...effects, ...changes } }).success).toBe(false);
    }
    expect(v.containerDeletionAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it('accepts a database update time that differs from the deletion time (trigger-set updated_at)', () => {
    expect(v.containerDeletionResultSchema.safeParse(h.result()).success).toBe(true);
    expect(v.containerDeletionResultSchema.safeParse(h.result({ updated_at: '2026-12-07T10:00:00.731Z' })).success).toBe(true);
  });
  it.each([[{ status: 'deleted' }], [{ deleted_at: null }], [{ updated_at: 'x' }], [{ extra: 1 }], [{ container_id: 'x' }]])(
    'rejects a malformed result %j', (changes) => {
      expect(v.containerDeletionResultSchema.safeParse(h.result(changes)).success).toBe(false);
    });
});

describe('containerDeletionResultMatches', () => {
  const proposal = (container = {}) => ({ after: v.containerDeletionAfterSchema.parse(h.after(container)), parameters: h.parameters() });
  it('matches the reviewed container and status, ignoring the real execution timestamps', () => {
    expect(v.containerDeletionResultMatches(proposal(), h.result())).toBe(true);
    expect(v.containerDeletionResultMatches(proposal(), h.result({ deleted_at: '2026-12-08T00:00:00.000Z', updated_at: h.DB_CLOCK_TIME }))).toBe(true);
    expect(v.containerDeletionResultMatches(proposal({ status: 'archived' }), h.result({ status: 'archived' }))).toBe(true);
  });
  it.each([[{ container_id: OTHER }], [{ status: 'completed' }], [{ status: 'cancelled' }]])('rejects a result that differs from the plan: %j', (changes) => {
    expect(v.containerDeletionResultMatches(proposal(), h.result(changes))).toBe(false);
  });
  it('rejects non-objects and results with extra keys', () => {
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) expect(v.containerDeletionResultMatches(proposal(), bad)).toBe(false);
  });
});

describe('reviewedContainerDeletionSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.deletionContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedContainerDeletionSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedContainerDeletionSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
