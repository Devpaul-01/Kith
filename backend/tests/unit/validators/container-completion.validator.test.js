const v = require('../../../src/validators/container-completion.validator');
const h = require('../../helpers/agent-container-completion');

const OTHER = '44444444-4444-4444-8444-444444444444';
const params = (selection, args) => v.containerCompletionParametersFromArgs(selection, args);

describe('containerCompletionTargetSchema', () => {
  it('lowercases the id and rejects omissions, malformed ids and extras', () => {
    expect(v.containerCompletionTargetSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase() })).toEqual({ container_id: h.CONTAINER_ID });
    for (const bad of [{}, { container_id: 'x' }, { container_id: h.CONTAINER_ID, status: 'completed' }, null, []]) {
      expect(v.containerCompletionTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('containerCompletionArgumentsSchema', () => {
  it('accepts no input, null or trimmed outcome details', () => {
    expect(v.containerCompletionArgumentsSchema.parse({})).toEqual({});
    expect(v.containerCompletionArgumentsSchema.parse({ outcome_details: null })).toEqual({ outcome_details: null });
    expect(v.containerCompletionArgumentsSchema.parse({ outcome_details: '  Raised 4,000  ' })).toEqual({ outcome_details: 'Raised 4,000' });
    expect(v.containerCompletionArgumentsSchema.safeParse({ outcome_details: 'x'.repeat(v.OUTCOME_DETAILS_MAX) }).success).toBe(true);
  });
  it.each([
    [null], [[]], [{ outcome_details: '' }], [{ outcome_details: '   ' }], [{ outcome_details: 'x'.repeat(2001) }], [{ outcome_details: 5 }],
    [{ outcome_details: 'bad\u0000text' }], [{ outcome_details: 'lone\uD800surrogate' }],
    [{ outcome_files: [] }], [{ outcome_files: ['https://example.test/a.pdf'] }], [{ container_id: h.CONTAINER_ID }],
    [{ completed_at: '2026-12-01T00:00:00.000Z' }], [{ status: 'completed' }], [{ milestone: true }], [{ notify: false }],
    [{ created_by: h.ACTOR_ID }], [{ updated_at: '2026-12-01T00:00:00.000Z' }],
  ])('rejects invalid or model-controlled input %j', (args) => {
    expect(v.containerCompletionArgumentsSchema.safeParse(args).success).toBe(false);
  });
});

describe('containerCompletionContextSchema', () => {
  it('accepts exact snapshots, including a recurring container with nothing to notify', () => {
    expect(v.containerCompletionContextSchema.parse(h.completionContext())).toEqual(h.completionContext());
    expect(v.containerCompletionContextSchema.safeParse(h.completionContext({ container_type: 'recurring' },
      { participant_count: 0, open_task_count: 0, unsettled_entry_count: 0 })).success).toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a missing workspace', { workspace_id: undefined }],
    ['a malformed actor', { actor_member_id: 'x' }],
  ])('rejects %s', (_label, changes) => {
    expect(v.containerCompletionContextSchema.safeParse(h.completionContext({}, {}, changes)).success).toBe(false);
  });
  it.each([
    [{ status: 'completed' }], [{ status: 'archived' }], [{ container_type: 'other' }], [{ name: '' }], [{ name: 'x'.repeat(201) }],
    [{ updated_at: 'x' }], [{ enable_money: 'yes' }], [{ extra: 1 }], [{ container_id: 'x' }],
  ])('rejects an ineligible or malformed container %j', (container) => {
    expect(v.containerCompletionContextSchema.safeParse(h.completionContext(container)).success).toBe(false);
  });
  it.each([
    [{ participant_count: -1 }], [{ open_task_count: 1.5 }], [{ unsettled_entry_count: 1000001 }], [{ participant_count: '3' }], [{ extra: 1 }],
  ])('rejects malformed counts %j', (effects) => {
    expect(v.containerCompletionContextSchema.safeParse(h.completionContext({}, effects)).success).toBe(false);
  });
});

describe('containerCompletionReadRowSchema', () => {
  it('keeps the completion columns and strips unknown columns', () => {
    const row = v.containerCompletionReadRowSchema.parse({ ...h.containerRow(), secret: 'x' });
    expect(row).not.toHaveProperty('secret');
    expect(row.outcome_files).toEqual([]);
  });
  it.each([
    [{ deleted_at: h.REVIEWED_TIME }], [{ outcome_files: null }], [{ outcome_files: 'x' }], [{ status: 'deleted' }], [{ id: 'x' }],
    [{ updated_at: null }], [{ completed_at: 'x' }], [{ container_type: 'x' }],
  ])('rejects a malformed row %j', (changes) => {
    expect(v.containerCompletionReadRowSchema.safeParse(h.containerRow(changes)).success).toBe(false);
  });
  it('can represent already-completed rows so the service can reject them', () => {
    expect(v.containerCompletionReadRowSchema.safeParse(h.containerRow({ status: 'completed', completed_at: h.EXECUTION_TIME,
      outcome_details: 'x'.repeat(5000), outcome_files: [{ url: 'u' }] })).success).toBe(true);
  });
});

describe('containerCompletionParametersFromArgs', () => {
  it('resolves the container from the selection and null for omitted details', () => {
    expect(params(h.completionContext(), {})).toEqual(h.parameters());
    expect(params(h.completionContext(), { outcome_details: null })).toEqual(h.parameters());
    expect(params(h.completionContext(), { outcome_details: ' Raised 4,000 ' })).toEqual(h.parameters({ outcome_details: 'Raised 4,000' }));
  });
  it('rejects invalid arguments and an invalid selection', () => {
    expect(() => params(h.completionContext(), { outcome_details: '' })).toThrow();
    expect(() => params(h.completionContext(), { outcome_files: [] })).toThrow();
    expect(() => params({ ...h.completionContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('containerCompletionMilestoneId', () => {
  it('is a deterministic version-4 shaped UUID per proposal', () => {
    const id = v.containerCompletionMilestoneId(h.PROPOSAL_ID);
    expect(id).toBe(v.containerCompletionMilestoneId(h.PROPOSAL_ID));
    expect(id).not.toBe(v.containerCompletionMilestoneId(OTHER));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('containerCompletionAfter', () => {
  it('states the status change, the milestone and the notification, and leaves everything else unchanged', () => {
    expect(v.containerCompletionAfter(h.completionContext(), h.parameters(), h.PROPOSAL_ID))
      .toEqual(v.containerCompletionAfterSchema.parse(h.after()));
  });
  it('reports the real counts and never claims anything is closed, cancelled, confirmed or resolved', () => {
    const planned = v.containerCompletionAfter(h.completionContext({}, { participant_count: 9, open_task_count: 4, unsettled_entry_count: 6 }),
      h.parameters(), h.PROPOSAL_ID);
    expect(planned.effects.notification.recipient_count).toBe(9);
    expect(planned.effects.left_unchanged).toEqual({ open_task_count: 4, unsettled_entry_count: 6, tasks: 'unchanged',
      ledger_entries: 'unchanged', participants: 'unchanged' });
    expect(planned.container.outcome_files).toBe('unchanged');
  });
  it('uses the outcome details and flags the milestone description', () => {
    const planned = v.containerCompletionAfter(h.completionContext(), h.parameters({ outcome_details: 'Raised 4,000' }), h.PROPOSAL_ID);
    expect(planned.container.outcome_details).toBe('Raised 4,000');
    expect(planned.effects.milestone.description_from_outcome_details).toBe(true);
  });
  it('titles the milestone after the container and fixes its id from the proposal id', () => {
    const planned = v.containerCompletionAfter(h.completionContext({ name: 'Summer trip' }), h.parameters(), OTHER);
    expect(planned.effects.milestone).toMatchObject({ title: 'Summer trip completed', milestone_id: v.containerCompletionMilestoneId(OTHER),
      created_by: h.ACTOR_ID });
  });
  it('rejects a different container, unreviewed parameters or a missing proposal id', () => {
    expect(() => v.containerCompletionAfter(h.completionContext(), h.parameters({ container_id: OTHER }), h.PROPOSAL_ID)).toThrow(/selected container/);
    expect(() => v.containerCompletionAfter(h.completionContext(), { ...h.parameters(), extra: 1 }, h.PROPOSAL_ID)).toThrow();
    expect(() => v.containerCompletionAfter(h.completionContext(), h.parameters({ outcome_details: '' }), h.PROPOSAL_ID)).toThrow();
    expect(() => v.containerCompletionAfter(h.completionContext(), h.parameters(), 'x')).toThrow();
    expect(() => v.containerCompletionAfter(h.completionContext(), h.parameters())).toThrow();
  });
});

describe('after and result schemas', () => {
  it('allows no real timestamp, no file claim and no other status in the card', () => {
    expect(v.containerCompletionAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const container of [{ completed_at: h.EXECUTION_TIME }, { updated_at: h.EXECUTION_TIME }, { status: 'active' }, { status: 'archived' },
      { outcome_files: [] }, { outcome_files: 'cleared' }, { container_type: 'x' }, { outcome_details: '' }]) {
      expect(v.containerCompletionAfterSchema.safeParse(h.after(container)).success).toBe(false);
    }
    expect(v.containerCompletionAfterSchema.safeParse(h.after({}, { left_unchanged: { tasks: 'closed' } })).success).toBe(false);
    expect(v.containerCompletionAfterSchema.safeParse(h.after({}, { left_unchanged: { ledger_entries: 'resolved' } })).success).toBe(false);
    expect(v.containerCompletionAfterSchema.safeParse(h.after({}, { left_unchanged: { participants: 'removed' } })).success).toBe(false);
    expect(v.containerCompletionAfterSchema.safeParse(h.after({}, { milestone: { mode: 'required' } })).success).toBe(false);
    expect(v.containerCompletionAfterSchema.safeParse(h.after({}, { notification: { type: 'delivered' } })).success).toBe(false);
    expect(v.containerCompletionAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it('accepts a created or unconfirmed milestone and a database update time that differs from the completion time', () => {
    expect(v.containerCompletionResultSchema.safeParse(h.result()).success).toBe(true);
    expect(v.containerCompletionResultSchema.safeParse(h.result({}, { outcome: 'unconfirmed' })).success).toBe(true);
    // The containers_updated_at trigger sets updated_at from the database clock, so it legitimately differs.
    expect(v.containerCompletionResultSchema.safeParse(h.result({ updated_at: h.DB_CLOCK_TIME })).success).toBe(true);
    expect(v.containerCompletionResultSchema.safeParse(h.result({ outcome_details: 'Raised 4,000' })).success).toBe(true);
  });
  it.each([
    [{ status: 'active' }], [{ completed_at: null }], [{ updated_at: 'x' }], [{ extra: 1 }], [{ outcome_files: [] }], [{ milestone: undefined }],
    [{ milestone: { milestone_id: h.MILESTONE_ID, outcome: 'failed' } }], [{ milestone: { milestone_id: h.MILESTONE_ID, outcome: 'created', extra: 1 } }],
    [{ milestone: { milestone_id: 'x', outcome: 'created' } }],
  ])('rejects a malformed result %j', (changes) => {
    expect(v.containerCompletionResultSchema.safeParse(h.result(changes)).success).toBe(false);
  });
});

describe('containerCompletionResultMatches', () => {
  // Stored proposals are schema-parsed, so the planned state is compared in schema key order.
  const proposal = (afterValue = h.after(), parameterValue = h.parameters()) => ({
    after: v.containerCompletionAfterSchema.parse(afterValue), parameters: parameterValue,
  });
  it('matches the reviewed container, details and milestone, ignoring the real execution timestamps', () => {
    expect(v.containerCompletionResultMatches(proposal(), h.result())).toBe(true);
    expect(v.containerCompletionResultMatches(proposal(), h.result({}, { outcome: 'unconfirmed' }))).toBe(true);
    expect(v.containerCompletionResultMatches(proposal(), h.result({ completed_at: '2026-12-08T00:00:00.000Z', updated_at: h.DB_CLOCK_TIME }))).toBe(true);
    expect(v.containerCompletionResultMatches(proposal(h.after({ outcome_details: 'Raised' }), h.parameters({ outcome_details: 'Raised' })),
      h.result({ outcome_details: 'Raised' }))).toBe(true);
  });
  it.each([
    [{ container_id: OTHER }], [{ outcome_details: 'x' }], [{ status: 'cancelled' }], [{ milestone: { milestone_id: OTHER, outcome: 'created' } }],
  ])('rejects a result that differs from the plan: %j', (changes) => {
    expect(v.containerCompletionResultMatches(proposal(), h.result(changes))).toBe(false);
  });
  it('rejects a result for another container than the stored parameters', () => {
    expect(v.containerCompletionResultMatches(proposal(h.after(), h.parameters({ container_id: OTHER })), h.result())).toBe(false);
  });
  it('rejects non-objects and results with extra keys', () => {
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) {
      expect(v.containerCompletionResultMatches(proposal(), bad)).toBe(false);
    }
  });
});

describe('reviewedContainerCompletionSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.completionContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedContainerCompletionSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedContainerCompletionSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
